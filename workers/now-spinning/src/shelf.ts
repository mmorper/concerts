/**
 * The shelf: the owner's vinyl, as his Discogs collection lists it, and which of those records each
 * play in the log came from.
 *
 * Shazam knows the song but guesses the album, so a play is matched by track list: the records by
 * that act that hold the song, settled by the songs played around it. When nothing fits, or two
 * records fit equally well, the play is left without a record. A later song can settle it, so the
 * songs just played are matched again each time a new one starts.
 *
 * The rules are pure (matchPlays); the rest reads and writes the room's own SQLite database, next
 * to the play log. discogs.ts fetches the collection.
 *
 * Privacy: the collection leaves here only as the record named on each play, through the export
 * token, and on the owner's own displays, through theirs (library.ts). Tests and docs in this public
 * repo never use the real collection.
 */

import { actKeysFor, cleanName, latin, nearKey, titleKeys } from "./match.js";
import type { Sql } from "./play-log.js";

/** Songs on each side of a play, by the same act, that help settle its record. */
const WINDOW = 8;
/** Plays on each side of an unplaced one whose records it may join (second pass). */
const NEAR = 4;
/** Live, only the latest plays are looked at, and of those only the last can still change. */
const LIVE_PLAYS = 60;
const LIVE_CHANGES = 30;
/** Without a matching act name, a record must hold this many of the songs around a play. */
const MIN_SONGS_ANY_ACT = 3;

export const SHELF_SCHEMA = `
CREATE TABLE IF NOT EXISTS shelf_records (
  id INTEGER PRIMARY KEY,
  master INTEGER,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  acts TEXT NOT NULL,
  year INTEGER,
  gone_at TEXT,
  has_tracks INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shelf_tracks (
  record_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  position TEXT NOT NULL,
  title TEXT NOT NULL,
  acts TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (record_id, seq)
);
CREATE TABLE IF NOT EXISTS shelf_keys (
  key TEXT NOT NULL,
  record_id INTEGER NOT NULL,
  PRIMARY KEY (key, record_id)
);
CREATE TABLE IF NOT EXISTS play_records (
  play_id INTEGER PRIMARY KEY,
  record_id INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shelf_sleeves (
  record_id INTEGER PRIMARY KEY,
  artist_id INTEGER,
  cover TEXT,
  cover_at TEXT
);
CREATE TABLE IF NOT EXISTS shelf_artists (
  id INTEGER PRIMARY KEY,
  person INTEGER,
  tries INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shelf_meta (
  name TEXT PRIMARY KEY,
  value TEXT
);
`;

// ── Names ──────────────────────────────────────────────────────────────────────

/** Letters and digits of any script, for names the archive's own keys (a–z only) reduce to nothing. */
const anyScript = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function songKeys(title: string): string[] {
  // Discogs' "original = translation", as one title: it answers to either.
  if (title.includes(" = ")) return [...new Set(title.split(" = ").flatMap(songKeys))];
  const keys = titleKeys(title).map((k) => k.replace(/ /g, "")).filter(Boolean);
  if (keys.length) return [...new Set(keys)];
  const k = anyScript(title.replace(/\s*[([][^)\]]*[)\]]/g, " ")) || anyScript(title);
  return k ? [...new Set([k, latin(k)])] : [];
}

export function actKeys(name: string): string[] {
  const clean = cleanName(name);
  const keys = actKeysFor(clean);
  if (keys.length) return keys;
  const k = anyScript(clean);
  return k ? [k] : [];
}

/** The loosest form of a title, for the second pass only: no brackets, no leading "The". */
export const looseTitle = (t: string) => nearKey(latin(t).replace(/^\s*the\s+/i, "")) || anyScript(t);

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/**
 * One slip per six letters, two at most: "Horseman" and "Horsemen", but not "Fire" and "Five". A
 * different number is a different song ("Part 1", "Part 2").
 */
export function closeTitles(a: string, b: string): boolean {
  if (a === b) return a.length > 0;
  if (a.replace(/\D/g, "") !== b.replace(/\D/g, "")) return false;
  const most = Math.min(2, Math.floor(Math.max(a.length, b.length) / 6));
  return Math.abs(a.length - b.length) <= most && editDistance(a, b) <= most;
}

/** This many tracks further on still follows: Shazam misses songs. */
const NEXT_FEW = 3;
export const follows = (from: number, to: number) => to > from && to <= from + NEXT_FEW;
/**
 * How well songs played one after another follow a record's own order, from 0 to 1, given each one's
 * place on it (null: not known). Turning to the other side breaks it once. Null: too few to say.
 */
export function followsOrder(places: (number | null)[]): number | null {
  const known = places.filter((p, i): p is number => p !== null && p !== places[i - 1]);
  if (known.length < 3) return null;
  return known.slice(1).filter((p, i) => follows(known[i], p)).length / (known.length - 1);
}

/** Finds a song's place on a record with these tracks, by its spelling or else a close one; -1 when it isn't there. */
export function placeOn(titles: string[]): (song: { title: string; keys: string[] }) => number {
  const keys = titles.map(songKeys);
  const loose = titles.map((t) => t.split(" = ").map(looseTitle));
  return (song) => {
    const exact = keys.findIndex((ks) => ks.some((k) => song.keys.includes(k)));
    return exact >= 0 ? exact : loose.findIndex((ls) => ls.some((l) => closeTitles(l, looseTitle(song.title))));
  };
}

// ── Matching ───────────────────────────────────────────────────────────────────

export interface ShelfTrack {
  title: string;
  /** `songKeys` of the title. */
  keys: string[];
  /** Keys of who plays it: the track's own credit (compilations have one), else the sleeve's. */
  acts: string[];
}

export interface ShelfRecord {
  id: number;
  /** As Discogs titles it, once for each pressing. */
  titles?: string[];
  tracks: ShelfTrack[];
}

export interface PlayToMatch {
  id: number;
  /** As Shazam named it. */
  artist: string;
  /** Every spelling we have: the screen's and Shazam's. */
  titles: string[];
  /** The title of the record the listener learned the song from, when it was one of those (`learnedFrom`). */
  learned?: string | null;
  /** The record it was matched to before, if any. It wins a tie, so a match isn't lost to a new arrival. */
  current?: number | null;
}

/**
 * The album of a play the listener recognised from a side it has learned (now-spinning/pi, learn.py).
 * That is the record's own title from Discogs, not a guess. Those plays have no Shazam id; Shazam's do.
 */
export const learnedFrom = (shazamId: unknown, album: unknown): string | null => (shazamId === null && album ? String(album) : null);

/** The record each play of one session came from, in play order; null where it can't be settled. */
export function matchPlays(plays: PlayToMatch[], shelf: ShelfRecord[]): Map<number, number | null> {
  const ps = plays.map((p) => ({ ...p, acts: actKeys(p.artist), keys: [...new Set(p.titles.flatMap(songKeys))] }));
  type P = (typeof ps)[number];
  const shared = (a: string[], b: string[]) => a.some((k) => b.includes(k));
  const holds = (r: ShelfRecord, p: P) => r.tracks.some((t) => shared(p.keys, t.keys));
  const holdsByAct = (r: ShelfRecord, p: P) => r.tracks.some((t) => shared(p.keys, t.keys) && shared(p.acts, t.acts));

  // The different songs by the same act around a play, itself included.
  const around = (i: number): P[] => {
    const songs = new Map<string, P>([[ps[i].keys[0], ps[i]]]);
    for (const dir of [-1, 1]) {
      let found = 0;
      for (let j = i + dir; j >= 0 && j < ps.length && found < WINDOW; j += dir) {
        const key = ps[j].keys[0];
        if (!key || !shared(ps[i].acts, ps[j].acts) || songs.has(key)) continue;
        songs.set(key, ps[j]);
        found++;
      }
    }
    return [...songs.values()];
  };

  // First pass: the title is on the record. `undefined` = nothing fits, null = a tie.
  const first = ps.map((p, i): ShelfRecord | null | undefined => {
    const holding = shelf.filter((r) => holds(r, p));
    if (!holding.length) return undefined;
    // The listener knows which record it learned the song from, whatever else he has that song on. The act
    // still has to fit: another act's "Greatest Hits" may have a song of the same name.
    const learned = p.learned ? holding.filter((r) => r.titles?.includes(p.learned!) && holdsByAct(r, p)) : [];
    if (learned.length === 1) return learned[0];
    const songs = around(i);
    const score = (r: ShelfRecord) => songs.filter((s) => holds(r, s)).length;
    const byAct = holding.filter((r) => holdsByAct(r, p));
    // The act may be spelled in another script on the sleeve. Then only several songs will do.
    const pool = byAct.length ? byAct : holding.filter((r) => score(r) >= MIN_SONGS_ANY_ACT);
    if (!pool.length) return undefined;
    const best = Math.max(...pool.map(score));
    const top = pool.filter((r) => score(r) === best);
    return top.length === 1 ? top[0] : (top.find((r) => r.id === p.current) ?? null);
  });

  // Second pass: a song nothing fits may only be spelled differently. It joins a record playing
  // right around it, if exactly one of those has a title that close by the same act. Shazam also
  // names an act in another script for a clip or two; then the title alone has to do.
  return new Map(
    ps.map((p, i) => {
      const r = first[i];
      if (r !== undefined) return [p.id, r?.id ?? null];
      const nearby = new Set(first.slice(Math.max(0, i - NEAR), i + NEAR + 1).filter((x): x is ShelfRecord => !!x));
      const loose = p.titles.map(looseTitle);
      const anyAct = !actKeysFor(p.artist).length;
      const hits = [...nearby].filter((x) =>
        x.tracks.some((t) => (anyAct || shared(p.acts, t.acts)) && loose.some((l) => closeTitles(l, looseTitle(t.title)))),
      );
      return [p.id, hits.length === 1 ? hits[0].id : null];
    }),
  );
}

// ── The tables ─────────────────────────────────────────────────────────────────

/** One record of the collection's list. */
export interface ListedRecord {
  id: number;
  master: number | null;
  title: string;
  artists: string[];
  year: number | null;
  /** The first artist's id. */
  artistId?: number | null;
  /** Discogs' picture of the sleeve. */
  cover?: string | null;
}

export interface TrackList {
  id: number;
  /** Null when Discogs couldn't give it this time. */
  tracks: ListedTrack[] | null;
}

export interface ListedTrack {
  position: string;
  title: string;
  /** The track's own credit, where it has one. */
  artists: string[];
}

/** After this many failures, a record goes without a track list until the next time the list is read. */
const MAX_TRIES = 5;

export const getMeta = (sql: Sql, name: string): string | null => {
  const v = sql.exec("SELECT value FROM shelf_meta WHERE name = ?", name).toArray()[0]?.value;
  return typeof v === "string" ? v : null;
};
export const setMeta = (sql: Sql, name: string, value: string | null) =>
  void sql.exec("INSERT INTO shelf_meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value", name, value);

/** `atIso`: when the cover was read from Discogs. */
export const putSleeve = (sql: Sql, r: ListedRecord, atIso: string) =>
  void sql.exec(
    `INSERT INTO shelf_sleeves (record_id, artist_id, cover, cover_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (record_id) DO UPDATE SET artist_id = COALESCE(excluded.artist_id, artist_id), cover = excluded.cover, cover_at = excluded.cover_at`,
    r.id,
    r.artistId ?? null,
    r.cover ?? null,
    atIso,
  );

/**
 * Take the collection's current list. A record no longer listed is marked gone, not deleted, so
 * plays from before then keep it. Returns false, changing nothing, for a list that has lost more
 * than half the shelf: that's far likelier a fault than a sale. `justAdded` may be missing from it only because
 * they are newer than the list.
 */
export function putList(sql: Sql, list: ListedRecord[], nowIso: string, justAdded: number[] = []): boolean {
  const have = Number(sql.exec("SELECT COUNT(*) AS n FROM shelf_records WHERE gone_at IS NULL").toArray()[0]?.n ?? 0);
  const ids = new Set(list.map((r) => r.id));
  if (ids.size < have / 2) return false;
  for (const r of list) {
    sql.exec(
      `INSERT INTO shelf_records (id, master, title, artist, acts, year) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET master = excluded.master, title = excluded.title, artist = excluded.artist,
         acts = excluded.acts, year = excluded.year, gone_at = NULL`,
      r.id,
      r.master,
      r.title,
      r.artists.map(cleanName).join(", "),
      JSON.stringify(r.artists),
      r.year,
    );
    putSleeve(sql, r, nowIso);
  }
  for (const { id } of sql.exec("SELECT id FROM shelf_records WHERE gone_at IS NULL").toArray()) {
    if (!ids.has(Number(id)) && !justAdded.includes(Number(id))) sql.exec("UPDATE shelf_records SET gone_at = ? WHERE id = ?", nowIso, id);
  }
  sql.exec("UPDATE shelf_records SET tries = 0 WHERE has_tracks = 0 AND tries > 0");
  sql.exec("UPDATE shelf_artists SET tries = 0 WHERE person IS NULL");
  setMeta(sql, "listed_at", nowIso);
  return true;
}

/** Store track lists, and have the whole log matched again against the fuller shelf. */
export function putTracks(sql: Sql, lists: TrackList[]): void {
  for (const { id, tracks } of lists) {
    if (!tracks) {
      sql.exec("UPDATE shelf_records SET tries = tries + 1 WHERE id = ?", id);
      continue;
    }
    sql.exec("DELETE FROM shelf_tracks WHERE record_id = ?", id);
    sql.exec("DELETE FROM shelf_keys WHERE record_id = ?", id);
    tracks.forEach((t, i) =>
      sql.exec("INSERT INTO shelf_tracks (record_id, seq, position, title, acts) VALUES (?, ?, ?, ?, ?)", id, i, t.position, t.title, JSON.stringify(t.artists)),
    );
    for (const k of new Set(tracks.flatMap((t) => songKeys(t.title)))) sql.exec("INSERT INTO shelf_keys (key, record_id) VALUES (?, ?)", k, id);
    sql.exec("UPDATE shelf_records SET has_tracks = 1 WHERE id = ?", id);
  }
  if (lists.some((l) => l.tracks)) setMeta(sql, "rematch_after", "0");
}

export interface ShelfStatus {
  records: number;
  /** When the collection was last read, or null. */
  listedAt: string | null;
  /** Records still waiting for their track list. */
  missing: number;
}

export function shelfStatus(sql: Sql): ShelfStatus {
  const r = sql
    .exec("SELECT COUNT(*) AS n, SUM(CASE WHEN has_tracks = 0 AND tries < ? THEN 1 ELSE 0 END) AS missing FROM shelf_records WHERE gone_at IS NULL", MAX_TRIES)
    .toArray()[0];
  return { records: Number(r?.n ?? 0), listedAt: getMeta(sql, "listed_at"), missing: Number(r?.missing ?? 0) };
}

export function missingTracks(sql: Sql, limit: number): number[] {
  return sql
    .exec("SELECT id FROM shelf_records WHERE gone_at IS NULL AND has_tracks = 0 AND tries < ? ORDER BY tries, id LIMIT ?", MAX_TRIES, limit)
    .toArray()
    .map((r) => Number(r.id));
}

/** Artists on the shelf not yet known to be a person or a band. */
export function missingArtists(sql: Sql, limit: number): number[] {
  return sql
    .exec(
      `SELECT DISTINCT s.artist_id AS id, COALESCE(a.tries, 0) AS tries FROM shelf_sleeves s
       JOIN shelf_records r ON r.id = s.record_id AND r.gone_at IS NULL LEFT JOIN shelf_artists a ON a.id = s.artist_id
       WHERE s.artist_id IS NOT NULL AND a.person IS NULL AND COALESCE(a.tries, 0) < ? ORDER BY tries, id LIMIT ?`,
      MAX_TRIES,
      limit,
    )
    .toArray()
    .map((r) => Number(r.id));
}

/** `person` null: Discogs couldn't say this time. */
export function putArtists(sql: Sql, artists: { id: number; person: boolean | null }[]): void {
  for (const { id, person } of artists) {
    sql.exec(
      "INSERT INTO shelf_artists (id, person, tries) VALUES (?, ?, 1) ON CONFLICT (id) DO UPDATE SET person = excluded.person, tries = tries + 1",
      id,
      person === null ? null : Number(person),
    );
  }
}

/** A Durable Object's query takes at most 100 bindings. */
const MAX_BIND = 90;
function selectIn(sql: Sql, query: (marks: string) => string, values: (string | number)[]): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < values.length; i += MAX_BIND) {
    const part = values.slice(i, i + MAX_BIND);
    rows.push(...sql.exec(query(part.map(() => "?").join(",")), ...part).toArray());
  }
  return rows;
}

/**
 * The records that hold any of these songs and were on the shelf at `atIso`. Pressings of one album
 * (the same Discogs master) count as one record, under the lowest id.
 */
function recordsHolding(sql: Sql, keys: string[], atIso: string): ShelfRecord[] {
  const ids = [...new Set(selectIn(sql, (m) => `SELECT DISTINCT record_id AS id FROM shelf_keys WHERE key IN (${m})`, keys).map((r) => Number(r.id)))];
  const rows = selectIn(sql, (m) => `SELECT id, master, title, acts, gone_at FROM shelf_records WHERE id IN (${m})`, ids)
    .filter((r) => r.gone_at === null || String(r.gone_at) > atIso)
    .sort((a, b) => Number(a.id) - Number(b.id));
  const tracks = new Map<number, Record<string, unknown>[]>();
  for (const t of selectIn(sql, (m) => `SELECT record_id, title, acts FROM shelf_tracks WHERE record_id IN (${m}) ORDER BY record_id, seq`, rows.map((r) => Number(r.id)))) {
    const id = Number(t.record_id);
    const list = tracks.get(id);
    if (list) list.push(t);
    else tracks.set(id, [t]);
  }
  const groups = new Map<string, Required<ShelfRecord>>();
  for (const r of rows) {
    const id = Number(r.id);
    const sleeve = (JSON.parse(String(r.acts)) as string[]).flatMap(actKeys);
    const group = r.master ? `m${r.master}` : `r${id}`;
    const g = groups.get(group) ?? { id, titles: [], tracks: [] };
    g.titles.push(String(r.title));
    for (const t of tracks.get(id) ?? []) {
      const own = (JSON.parse(String(t.acts)) as string[]).flatMap(actKeys);
      g.tracks.push({ title: String(t.title), keys: songKeys(String(t.title)), acts: own.length ? own : sleeve });
    }
    groups.set(group, g);
  }
  return [...groups.values()];
}

/**
 * Match one session's plays and save what changed. Returns how many it looked at. With no id, the
 * latest session as a song starts: only its last plays, so a long day costs no more than a short one.
 */
export function matchSession(sql: Sql, sessionId?: number): number {
  const session = sql
    .exec(sessionId === undefined ? "SELECT id, started_at FROM sessions ORDER BY id DESC LIMIT 1" : "SELECT id, started_at FROM sessions WHERE id = ?", ...(sessionId === undefined ? [] : [sessionId]))
    .toArray()[0];
  if (!session) return 0;
  const live = sessionId === undefined;
  const rows = sql
    .exec(
      `SELECT p.id, p.title, p.shazam_artist, p.shazam_title, p.shazam_album, p.shazam_id, r.record_id FROM plays p LEFT JOIN play_records r ON r.play_id = p.id
       WHERE p.session_id = ? ORDER BY p.id DESC LIMIT ?`,
      Number(session.id),
      live ? LIVE_PLAYS : -1,
    )
    .toArray()
    .reverse();
  const plays = rows.map((r): PlayToMatch => ({ id: Number(r.id), artist: String(r.shazam_artist), titles: [...new Set([String(r.title), String(r.shazam_title)])], learned: learnedFrom(r.shazam_id, r.shazam_album), current: r.record_id === null ? null : Number(r.record_id) }));
  const shelf = recordsHolding(sql, [...new Set(plays.flatMap((p) => p.titles.flatMap(songKeys)))], String(session.started_at));
  const matched = matchPlays(plays, shelf);
  for (const r of live && rows.length === LIVE_PLAYS ? rows.slice(-LIVE_CHANGES) : rows) {
    const id = Number(r.id);
    const now = matched.get(id) ?? null;
    const before = r.record_id === null ? null : Number(r.record_id);
    if (now === before) continue;
    if (now === null) sql.exec("DELETE FROM play_records WHERE play_id = ?", id);
    else sql.exec("INSERT INTO play_records (play_id, record_id) VALUES (?, ?) ON CONFLICT (play_id) DO UPDATE SET record_id = excluded.record_id", id, now);
  }
  return rows.length;
}

/**
 * After the shelf changes, go back over the log a few sessions at a time, so no one request does
 * it all. Waits until every track list is in. Returns whether there is more to do.
 */
export function rematch(sql: Sql, maxPlays = 300): boolean {
  const after = getMeta(sql, "rematch_after");
  if (after === null) return false;
  if (shelfStatus(sql).missing) return true;
  let last = Number(after);
  let plays = 0;
  for (const { id } of sql.exec("SELECT id FROM sessions WHERE id > ? ORDER BY id LIMIT 50", last).toArray()) {
    plays += matchSession(sql, Number(id));
    last = Number(id);
    if (plays >= maxPlays) break;
  }
  const more = sql.exec("SELECT 1 AS x FROM sessions WHERE id > ? LIMIT 1", last).toArray().length > 0;
  setMeta(sql, "rematch_after", more ? String(last) : null);
  return more;
}

/** Name the record on each exported play. A play without one gets nulls. */
export function withRecords(sql: Sql, plays: Record<string, unknown>[]): Record<string, unknown>[] {
  if (!plays.length) return plays;
  const ids = plays.map((p) => Number(p.id));
  const found = new Map(
    sql
      .exec(
        `SELECT p.play_id, r.id, r.title, r.artist FROM play_records p JOIN shelf_records r ON r.id = p.record_id
         WHERE p.play_id BETWEEN ? AND ?`,
        Math.min(...ids),
        Math.max(...ids),
      )
      .toArray()
      .map((r) => [Number(r.play_id), r]),
  );
  return plays.map((p) => {
    const r = found.get(Number(p.id));
    return { ...p, record_id: r?.id ?? null, record_title: r?.title ?? null, record_artist: r?.artist ?? null };
  });
}
