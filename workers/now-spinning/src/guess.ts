/**
 * Which record is on, when it isn't one of the owner's: the best guess from Discogs, the next two
 * likely ones, and one question that tells versions apart.
 *
 * Searches only find candidates. The guess is settled by track list, the record that holds the most
 * of the songs just played, with some weight for how many people own it: where a famous album and a
 * rare one come close, Shazam's spelling of a title is a likelier reason than the rare one. Which
 * version of it matters little to the owner, so each choice starts as the vinyl version most people
 * own, and the question is asked only if he wants it.
 *
 * Only GETs, through the caller's `get`. suggest.ts decides when to ask, and keeps the answer.
 */

import { actKeys, songKeys, type ListedTrack } from "./shelf.js";
import { arr, names, obj, text, trackList } from "./discogs-json.js";

/** Reads one path of Discogs' API. Throws if it can't. */
export type Get = (path: string) => Promise<Record<string, unknown>>;

export interface Song {
  title: string;
  /** Both spellings' `songKeys`. */
  keys: string[];
}

/** One record the owner may be offered. */
export interface Choice {
  /** The version that is added. */
  release: number;
  master: number | null;
  title: string;
  artists: string[];
  year: number | null;
  /** "Album, 1985", under a cover. */
  note: string;
  cover: string | null;
}

export interface Question {
  text: string;
  options: { label: string; note: string; /** What was settled: "an original from the 1980s". */ result: string; release: number }[];
}

export interface Guess {
  /** The guess first, then others he might pick instead. */
  choices: Choice[];
  question: Question | null;
  /** `songKeys` of everything on the guess. */
  keys: string[];
}

const SEARCHES = 3;
/** Candidates read: those most of the searches found, and the act's most owned. */
const LOOK_FOUND = 4;
const LOOK_OWNED = 4;
/** The guess must hold at least this many of the songs, and at least half of them. */
const MIN_HELD = 3;
/** A record holding fewer of the songs than this may be missing one Discogs has not filed under a master. */
const SURE = 0.8;
/** Releases read for their colour, when age doesn't tell the versions apart. */
const COLOR_LOOK = 6;
const MAX_VERSION_PAGES = 3;

interface Candidate {
  /** One of the two: a release without a master stands for itself. */
  master: number | null;
  release: number | null;
  /** How many of the searches found it. */
  found: number;
  /** How many people have it. */
  have: number;
  kind: string;
}

interface Album extends Candidate {
  title: string;
  artists: string[];
  year: number | null;
  tracks: ListedTrack[];
  cover: string | null;
  /** How many of the songs it holds. */
  held: number;
}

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

async function candidates(get: Get, type: "master" | "release", artist: string, songs: Song[]): Promise<Candidate[]> {
  const found = new Map<number, Candidate>();
  const search = async (by: Record<string, string>, hit: number) => {
    for (const r of arr((await get(`/database/search?${new URLSearchParams({ type, format: "Vinyl", per_page: "50", ...by })}`)).results)) {
      const id = Number(r.id);
      const formats = Array.isArray(r.format) ? r.format.map(String) : [];
      if (!Number.isInteger(id) || id <= 0 || formats.includes("Unofficial Release")) continue;
      // A release that has a master is found by it.
      if (type === "release" && Number(r.master_id)) continue;
      const c = found.get(id);
      if (c) c.found += hit;
      else found.set(id, { master: type === "master" ? id : null, release: type === "release" ? id : null, found: hit, have: Number(obj(r.community).have) || 0, kind: kindOf(formats) });
    }
  };
  for (const s of spread(songs, SEARCHES)) await search({ artist, track: plain(s.title) }, 1);
  // By name alone: an album whose songs Discogs spells differently, or in another script.
  if (type === "master") await search({ q: artist }, 0);
  const all = [...found.values()];
  const byFound = all.filter((c) => c.found).sort((a, b) => b.found - a.found || b.have - a.have).slice(0, LOOK_FOUND);
  const byOwned = all.filter((c) => c.kind !== "Single" && !byFound.includes(c)).sort((a, b) => b.have - a.have).slice(0, LOOK_OWNED);
  return [...byFound, ...byOwned];
}

async function read(get: Get, c: Candidate, songs: Song[]): Promise<Album> {
  const body = await get(c.master ? `/masters/${c.master}` : `/releases/${c.release}`);
  const tracks = trackList(body);
  const keys = new Set(tracks.flatMap((t) => songKeys(t.title)));
  return {
    ...c,
    title: text(body.title),
    artists: names(body.artists),
    year: Number(body.year) || null,
    tracks,
    cover: coverOf(body),
    held: songs.filter((s) => s.keys.some((k) => keys.has(k))).length,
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
 * the masters he has already said it isn't, `owned` those on his shelf: if the best guess is one of
 * his own, there is nothing to add.
 */
export async function guess(get: Get, artist: string, songs: Song[], owned: number[] = [], skip: number[] = []): Promise<Guess | null> {
  const acts = actKeys(artist);
  const need = Math.max(MIN_HELD, Math.ceil(songs.length / 2));
  const albums: Album[] = [];
  const score = (a: Album) => a.held + Math.log10(a.have + 1) / 2 - a.tracks.length / 50;
  for (const type of ["master", "release"] as const) {
    if (type === "release" && albums[0]?.held >= Math.max(need, songs.length * SURE)) break;
    for (const c of await candidates(get, type, artist, songs)) {
      if (c.master && skip.includes(c.master)) continue;
      const a = await read(get, c, songs);
      if (a.held) albums.push(a);
    }
    // The searches also find other acts' compilations; those go last.
    const own = (a: Album) => Number(a.artists.flatMap(actKeys).some((k) => acts.includes(k)));
    albums.sort((a, b) => own(b) - own(a) || score(b) - score(a));
  }
  const best = albums.find((a) => a.held >= need);
  if (!best || (best.master && owned.includes(best.master)) || (best.release && owned.includes(-best.release))) return null;

  const choices: Choice[] = [];
  let question: Question | null = null;
  for (const a of [best, ...albums]) {
    if (choices.length === 3) break;
    if (a !== best && ((a.master && owned.includes(a.master)) || a.kind === "Single")) continue;
    if (choices.some((c) => c.title === a.title)) continue;
    // Without a master, its versions are the others of that name the search found.
    const vs = a.master
      ? await versions(get, a.master, a === best ? MAX_VERSION_PAGES : 1)
      : albums.filter((b) => b.release && b.title === a.title).map((b) => ({ id: b.release!, year: b.year, have: b.have })).sort((x, y) => y.have - x.have);
    if (!vs.length) {
      if (a === best) return null;
      continue;
    }
    if (a === best) question = await ask(get, a, vs);
    choices.push({ release: vs[0].id, master: a.master, title: a.title, artists: a.artists, year: a.year, note: [a.kind, a.year].filter(Boolean).join(", "), cover: a.cover });
  }
  return { choices, question, keys: [...new Set(best.tracks.flatMap((t) => songKeys(t.title)))] };
}
