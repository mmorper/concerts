/**
 * Which record is on, when it isn't one of the owner's: the best guess from Discogs, the next two
 * likely ones, and one question that tells versions apart.
 *
 * Searches only find candidates. The guess is settled by track list, the record that holds the most
 * of the songs just played, with some weight for how many people own it: where a famous album and a
 * rare one come close, Shazam's spelling of a title is a likelier reason than the rare one. Songs
 * played in the record's own order count for it too. Which
 * version of it matters little to the owner, so each choice starts as the vinyl version most people
 * own, and the question is asked only if he wants it.
 *
 * Only GETs, through the caller's `get`. suggest.ts decides when to ask, and keeps the answer.
 */

import { cleanName } from "./match.js";
import { actKeys, followsOrder, placeOn, songKeys, type ListedTrack } from "./shelf.js";
import { arr, names, obj, text, trackList } from "./discogs-json.js";

/** Reads one path of Discogs' API. Throws if it can't. */
export type Get = (path: string) => Promise<Record<string, unknown>>;

export interface Song {
  title: string;
  /** Both spellings' `songKeys`. */
  keys: string[];
  /** It's also on a record of his, though that one doesn't seem to be on. */
  stray?: boolean;
}

/** One record the owner may be offered. */
export interface Choice {
  /** The version that is added. */
  release: number;
  master: number | null;
  /** Without a master: every release that is taken for this record. */
  versions?: number[];
  title: string;
  /** For the screen. */
  artist: string;
  /** As Discogs has them, for the shelf. */
  artists: string[];
  year: number | null;
  /** "Album, 1985", under a cover. */
  note: string;
  cover: string | null;
  /** `songKeys` of everything on it. */
  keys: string[];
}

export interface Question {
  text: string;
  options: { label: string; note: string; /** What was settled: "an original from the 1980s". */ result: string; release: number }[];
}

export interface Guess {
  /** The guess first, then others he might pick instead. */
  choices: Choice[];
  question: Question | null;
}

const SEARCHES = 3;
/** Candidates read: those most of the searches found, and the act's most owned. */
const LOOK_FOUND = 4;
const LOOK_OWNED = 4;
/** The guess must hold at least this many of the songs, and at least half of them. */
const MIN_HELD = 3;
/** Where some are strays, a record earns them only by holding nearly everything. */
const STRAYS_HELD = 0.75;
/** Releases read for their colour, when age doesn't tell the versions apart. */
const COLOR_LOOK = 6;
const MAX_VERSION_PAGES = 3;
/** Songs all in a record's order are worth this much more: as much as some thirty times the owners. */
const ORDER_WEIGHT = 0.15;

interface Candidate {
  /** Null for a release Discogs hasn't grouped with others; it stands for itself. */
  master: number | null;
  /** The vinyl releases the searches found, with how many people have each. */
  releases: Map<number, number>;
  /** Which of the searches found it. */
  found: Set<number>;
  kind: string;
}

interface Album extends Candidate {
  title: string;
  artists: string[];
  year: number | null;
  tracks: ListedTrack[];
  cover: string | null;
  /** Which of the songs it holds. */
  held: Song[];
  /** How well they follow its order, from 0 to 1. */
  order: number;
}

const haveOf = (c: Candidate) => [...c.releases.values()].reduce((n, h) => n + h, 0);

/** Is it among these masters, or releases without one as negative ids? */
const isIn = (c: Candidate, ids: number[]) => (c.master ? ids.includes(c.master) : [...c.releases.keys()].some((id) => ids.includes(-id)));

/** Its songs, in its own spelling and, for those just played, in Shazam's. */
const keysOf = (a: Album) => [...new Set([...a.tracks.flatMap((t) => songKeys(t.title)), ...a.held.flatMap((s) => s.keys)])];

/**
 * Are two releases without a master the same record? By name, as Discogs writes it: its "(2)" tells
 * two acts of one name apart. "Various" tells nothing, so those are never taken for each other.
 */
const sameRecord = (a: Album, b: Album) => a === b || (!b.master && a.title === b.title && a.artists.some((n) => n !== "Various" && b.artists.includes(n)));

interface Version {
  id: number;
  year: number | null;
  have: number;
}

/** The first, the last and the middle: songs apart on the record are the least likely to share a single. */
function spread<T>(list: T[], n: number): T[] {
  if (list.length <= n) return list;
  return Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]);
}

const plain = (title: string) => title.replace(/\s*[([][^)\]]*[)\]]/g, " ").replace(/\s+[-–—]\s.*$/, "").trim() || title;

/** Discogs' own cover, 600 px at most. */
export function coverOf(item: unknown): string | null {
  const images = arr(obj(item).images);
  const url = text((images.find((i) => i.type === "primary") ?? images[0])?.uri);
  return url.startsWith("https://") ? url : null;
}

/** "Album", "Compilation", "Live": from the format words of a search result. */
function kindOf(formats: string[]): string {
  const has = (w: string) => formats.some((f) => f.toLowerCase() === w);
  if (has("compilation")) return "Compilation";
  if (has("ep")) return "EP";
  if (has("single") || has("maxi-single")) return "Single";
  return has("album") || has("lp") ? "Album" : "Record";
}

/** Is "Act - Title", as a search result has it, by this act? "Act = Other Script, Second Act" is several names. */
const isBy = (title: string, acts: string[]) =>
  title
    .split(" - ")[0]
    .split(/ = |, | \/ | & /)
    .some((name) => actKeys(name).some((k) => acts.includes(k)));

/**
 * Vinyl releases, grouped by album. Discogs can search albums directly, but then leaves out those
 * whose first release was a CD. A hit is on more singles and bootlegs than a search returns, so the
 * most owned come first (Discogs takes the sort, though its API documentation doesn't mention it).
 */
async function candidates(get: Get, artist: string, songs: Song[]): Promise<Candidate[]> {
  const acts = actKeys(artist);
  const all = new Map<number, Candidate>();
  /** `n`: which song it's by; without one, by name alone. */
  const search = async (by: Record<string, string>, n?: number) => {
    let found = false;
    for (const r of arr((await get(`/database/search?${new URLSearchParams({ type: "release", format: "Vinyl", per_page: "100", sort: "have", sort_order: "desc", ...by })}`)).results)) {
      const id = Number(r.id);
      const formats = Array.isArray(r.format) ? r.format.map(String) : [];
      if (!Number.isInteger(id) || id <= 0 || formats.includes("Unofficial Release")) continue;
      if (n === undefined && !isBy(text(r.title), acts)) continue;
      found = true;
      const master = Number(r.master_id) || null;
      const c = all.get(master ?? -id) ?? { master, releases: new Map(), found: new Set(), kind: kindOf(formats) };
      c.releases.set(id, Number(obj(r.community).have) || 0);
      if (n !== undefined) c.found.add(n);
      all.set(master ?? -id, c);
    }
    return found;
  };
  for (const [n, s] of spread(songs, SEARCHES).entries()) await search({ artist, track: plain(s.title) }, n);
  // By name alone: an album whose songs Discogs spells differently, or an act known by two names.
  if (!(await search({ artist }))) await search({ q: artist });
  const byFound = [...all.values()].filter((c) => c.found.size).sort((a, b) => b.found.size - a.found.size || haveOf(b) - haveOf(a)).slice(0, LOOK_FOUND);
  const byOwned = [...all.values()].filter((c) => c.kind !== "Single" && !byFound.includes(c)).sort((a, b) => haveOf(b) - haveOf(a)).slice(0, LOOK_OWNED);
  return [...byFound, ...byOwned];
}

async function read(get: Get, c: Candidate, songs: Song[]): Promise<Album> {
  const body = await get(c.master ? `/masters/${c.master}` : `/releases/${[...c.releases.keys()][0]}`);
  const tracks = trackList(body);
  const placeOf = placeOn(tracks.map((t) => t.title));
  const placed = songs.map((song) => ({ song, at: placeOf(song) })).filter((p) => p.at >= 0);
  return {
    ...c,
    title: text(body.title).split(" = ")[0],
    artists: names(body.artists),
    year: Number(body.year) || null,
    tracks,
    cover: coverOf(body),
    held: placed.map((p) => p.song),
    order: followsOrder(placed.map((p) => p.at)) ?? 0,
  };
}

/** Every vinyl version of a master (the first few hundred), most owned first. */
async function versions(get: Get, master: number, pagesAtMost: number): Promise<Version[]> {
  const out: Version[] = [];
  for (let page = 1, pages = 1; page <= Math.min(pages, pagesAtMost); page++) {
    const body = await get(`/masters/${master}/versions?format=Vinyl&per_page=100&page=${page}`);
    pages = Number(obj(body.pagination).pages) || 1;
    for (const v of arr(body.versions)) {
      const id = Number(v.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      out.push({ id, year: Number(text(v.released).slice(0, 4)) || null, have: Number(obj(obj(v.stats).community).in_collection) || 0 });
    }
  }
  return out.sort((a, b) => b.have - a.have);
}

/** The sleeve's name for the act, or the one just played if the sleeve's is in another script. */
const shownArtist = (artists: string[], played: string) =>
  artists.some((a) => /[a-z]/i.test(a)) || !artists.length ? artists.map(cleanName).join(", ") || played : played;

const total = (vs: Version[]) => vs.reduce((n, v) => n + v.have, 0);

const COLOR = /\b(red|blue|green|yellow|orange|purple|violet|pink|white|gold|golden|silver|grey|gray|brown|cream|bone|turquoise|teal|magenta|lilac|clear|transparent|translucent|crystal|smoke|smokey|marbled?|splatter(ed)?|swirl|coloured|colored|colou?r|picture disc)\b/i;

/** Is this release pressed on anything but plain black? Discogs notes a colour in the format's own text. */
export function isColored(release: unknown): boolean {
  return arr(obj(release).formats).some((f) => COLOR.test(`${text(f.text)} ${Array.isArray(f.descriptions) ? f.descriptions.join(" ") : ""}`));
}

/** The one question that splits this record's versions, or null if nothing does. */
async function ask(get: Get, album: Album, vs: Version[]): Promise<Question | null> {
  const most = vs[0];
  if (!most || vs.length < 2) return null;
  const notSure = { label: "Not sure", note: "We’ll pick the one most people own", result: "the version most people own", release: most.id };

  const first = album.year ?? Math.min(...vs.map((v) => v.year ?? Infinity));
  if (Number.isFinite(first)) {
    const old = vs.filter((v) => v.year !== null && v.year <= first + 2);
    const late = vs.filter((v) => v.year !== null && v.year >= first + 10);
    const enough = total(vs) * 0.05;
    if (old.length && late.length && total(old) >= enough && total(late) >= enough) {
      const when = `the ${Math.floor(first / 10) * 10}s`;
      return {
        text: "How old is your copy?",
        options: [
          { label: `From ${when}`, note: "It looks its age", result: `an original from ${when}`, release: old[0].id },
          { label: "A newer reissue", note: "Made years later", result: "a later reissue", release: late[0].id },
          notSure,
        ],
      };
    }
  }

  let black: number | null = null;
  let colored: number | null = null;
  for (const v of vs.slice(0, COLOR_LOOK)) {
    if (isColored(await get(`/releases/${v.id}`))) colored ??= v.id;
    else black ??= v.id;
    if (black && colored) break;
  }
  if (!black || !colored) return null;
  return {
    text: "What color is the record?",
    options: [
      { label: "Black", note: "", result: "the black vinyl", release: black },
      { label: "Colored or clear", note: "", result: "the colored vinyl", release: colored },
      notSure,
    ],
  };
}

/**
 * The guess for these songs by this act, or null when no record holds enough of them. `skip` holds
 * the records he has already said it isn't, `owned` those on his shelf (masters, and releases without
 * one as negative ids): if the best guess is one of his own, there is nothing to add.
 */
export async function guess(get: Get, artist: string, songs: Song[], owned: number[] = [], skip: number[] = []): Promise<Guess | null> {
  const acts = actKeys(artist);
  const half = (all: Song[], held: Song[]) => held.length >= Math.max(MIN_HELD, all.length / 2);
  const fresh = (ss: Song[]) => ss.filter((s) => !s.stray);
  const fits = (a: Album) =>
    isIn(a, owned) || !songs.some((s) => s.stray)
      ? half(songs, a.held)
      : half(fresh(songs), fresh(a.held)) || (half(songs, a.held) && a.held.length >= STRAYS_HELD * songs.length);
  const albums: Album[] = [];
  for (const c of await candidates(get, artist, songs)) {
    if (isIn(c, skip)) continue;
    const a = await read(get, c, songs);
    if (a.held.length) albums.push(a);
  }
  const own = (a: Album) => Number(a.artists.flatMap(actKeys).some((k) => acts.includes(k)));
  const score = (a: Album) => a.held.length * (1 + Math.log10(haveOf(a) + 1) / 10 + ORDER_WEIGHT * a.order) - a.tracks.length / 50;
  // The searches also find other acts' compilations; those go last.
  albums.sort((a, b) => own(b) - own(a) || score(b) - score(a));
  const best = albums.find(fits);
  if (!best) return null;
  if (isIn(best, owned)) return null;

  const choices: Choice[] = [];
  let question: Question | null = null;
  for (const a of [best, ...albums]) {
    if (choices.length === 3) break;
    if (a !== best && (isIn(a, owned) || a.kind === "Single")) continue;
    if (choices.some((c) => c.title === a.title)) continue;
    // Without a master, its versions are the act's others of that name the search found.
    const vs = a.master
      ? await versions(get, a.master, a === best ? MAX_VERSION_PAGES : 1)
      : albums
          .filter((b) => sameRecord(a, b))
          .flatMap((b) => [...b.releases].map(([id, have]) => ({ id, year: b.year, have })))
          .sort((x, y) => y.have - x.have);
    if (!vs.length) {
      if (a === best) return null;
      continue;
    }
    if (a === best) question = await ask(get, a, vs);
    choices.push({ release: vs[0].id, master: a.master, ...(a.master ? {} : { versions: vs.map((v) => v.id) }), title: a.title, artist: shownArtist(a.artists, artist), artists: a.artists, year: a.year, note: [a.kind, a.year].filter(Boolean).join(", "), cover: a.cover, keys: keysOf(a) });
  }
  return { choices, question };
}
