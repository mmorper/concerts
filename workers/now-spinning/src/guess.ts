/**
 * Which record is on, when it isn't one of the owner's: the best guess from Discogs, the next two
 * likely ones, and one question that tells versions apart.
 *
 * A song search only finds candidates. The guess is settled by track list: the album that holds the
 * most of the songs just played. Which version of it matters little to the owner, so each choice
 * starts as the vinyl version most people own, and the question is asked only if he wants it.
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
const LOOK_AT = 6;
/** The guess must hold at least this many of the songs, and at least half of them. */
const MIN_HELD = 3;
/** Releases read for their colour, when age doesn't tell the versions apart. */
const COLOR_LOOK = 6;
const MAX_VERSION_PAGES = 3;

interface Candidate {
  master: number | null;
  /** A release without a master stands for itself. */
  release: number | null;
  found: number;
  have: number;
}

interface Album extends Candidate {
  title: string;
  artists: string[];
  year: number | null;
  tracks: ListedTrack[];
  cover: string | null;
  held: number;
  kind: string;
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

async function candidates(get: Get, type: "master" | "release", artist: string, songs: Song[]): Promise<(Candidate & { kind: string })[]> {
  const found = new Map<number, Candidate & { kind: string }>();
  for (const s of spread(songs, SEARCHES)) {
    const q = new URLSearchParams({ type, artist, track: plain(s.title), format: "Vinyl", per_page: "50" });
    for (const r of arr((await get(`/database/search?${q}`)).results)) {
      const id = Number(r.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      const have = Number(obj(r.community).have) || 0;
      const c = found.get(id);
      if (c) c.found++;
      else found.set(id, { master: type === "master" ? id : null, release: type === "release" ? id : null, found: 1, have, kind: kindOf(Array.isArray(r.format) ? r.format.map(String) : []) });
    }
  }
  return [...found.values()].sort((a, b) => b.found - a.found || b.have - a.have).slice(0, LOOK_AT);
}

async function read(get: Get, c: Candidate & { kind: string }, songs: Song[]): Promise<Album> {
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
  let albums: Album[] = [];
  for (const type of ["master", "release"] as const) {
    albums = [];
    for (const c of await candidates(get, type, artist, songs)) {
      if (c.master && skip.includes(c.master)) continue;
      const a = await read(get, c, songs);
      // The search also finds other acts' records with a song by this one: those are compilations.
      if (a.held) albums.push(a);
    }
    // The most songs; then by the act itself; then the shorter record, which they fill more of.
    const own = (a: Album) => Number(a.artists.flatMap(actKeys).some((k) => acts.includes(k)));
    albums.sort((a, b) => b.held - a.held || own(b) - own(a) || a.tracks.length - b.tracks.length || b.have - a.have);
    if (albums[0]?.held >= need) break;
  }
  const best = albums[0];
  if (!best || best.held < need || (best.master && owned.includes(best.master)) || (best.release && owned.includes(-best.release))) return null;

  const choices: Choice[] = [];
  let question: Question | null = null;
  for (const a of albums) {
    if (choices.length === 3) break;
    if (a !== best && ((a.master && owned.includes(a.master)) || a.title === best.title || a.kind === "Single")) continue;
    let release = a.release;
    if (a.master) {
      const vs = await versions(get, a.master, a === best ? MAX_VERSION_PAGES : 1);
      release = vs[0]?.id ?? null;
      if (a === best) question = await ask(get, a, vs);
    }
    if (!release) {
      if (a === best) return null;
      continue;
    }
    choices.push({ release, master: a.master, title: a.title, artists: a.artists, year: a.year, note: [a.kind, a.year].filter(Boolean).join(", "), cover: a.cover });
  }
  return { choices, question, keys: [...new Set(best.tracks.flatMap((t) => songKeys(t.title)))] };
}
