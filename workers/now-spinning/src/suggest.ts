/**
 * Records that were played but aren't on the shelf: noticing them, keeping the guess at what they
 * are, and the owner's answer.
 *
 * Songs that match nothing on the shelf are gathered by act and listen, with the strays among them:
 * a hits album's songs are partly on albums he has, so some of it lands here and there on those. Five
 * songs while the act is playing, or three once it's over, are worth a guess (guess.ts, through discogs.ts). A guess
 * becomes an offer on the TV: one line while that record plays, then a place on the idle screen's
 * list until he answers it. Nothing is added to Discogs unless he says so on the remote.
 *
 * All of it lives in the room's own database, next to the shelf. Every sentence that depends on the
 * record is written here; the TV only lays it out.
 */

import type { Choice, Guess, Question, Song } from "./guess.js";
import { accentHue } from "./identify.js";
import type { Sql } from "./play-log.js";
import { actKeys, cleanName, follows, getMeta, putSleeve, setMeta, shelfStatus, songKeys, type ListedRecord } from "./shelf.js";
import type { Offer, ShelfState } from "./types.js";

/** Different songs before asking: while the act is still playing, and once it isn't. */
const SONGS_LIVE = 5;
const SONGS_OVER = 3;
/** Of those, at least this many must be on nothing he has: strays alone are his own records. */
const SONGS_NEW = 2;
/**
 * A record of his is really on where this many of its songs played in its own order (or all of a
 * shorter one's), with no more than this many other songs, likely misheard, between two of them.
 */
const FIRM_SONGS = 4;
const FIRM_GAP = 2;
/** This many songs a standing guess doesn't hold are a reason to guess again from all of them. */
const SONGS_REGUESS = 2;
const LOOK_BACK_MS = 60 * 24 * 60 * 60_000;
/** The song playing may be misheard; the record is still on if one of this many was from it. */
const STILL_ON = 4;
/** After a failure, leave Discogs alone this long; after this many, wait for another song. */
const RETRY_MS = 10 * 60_000;
const MAX_FAILS = 5;

/** Discogs' terms: nothing of theirs shown may be over six hours old. Titles and track lists are free of that. */
export const COVER_MAX_MS = 6 * 60 * 60_000;
export const COVER_REFRESH_MS = 5 * 60 * 60_000;

/** An add or undo with no outcome after this long (the Worker died halfway) may be tried again. */
const CLAIM_MS = 2 * 60_000;
export const UNDO_MS = 10 * 60_000;
/** Far above any real evening. A bug or a leaked token can't fill the collection. */
export const MAX_ADDS_A_DAY = 20;

export const SUGGEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  acts TEXT NOT NULL,
  status TEXT NOT NULL,
  choices TEXT NOT NULL,
  question TEXT,
  keys TEXT NOT NULL,
  heard INTEGER NOT NULL,
  asked INTEGER NOT NULL,
  covers_at TEXT NOT NULL,
  put_off_at TEXT,
  put_off_in INTEGER,
  claimed_at TEXT,
  added_at TEXT,
  added_release INTEGER,
  added_instance INTEGER,
  prior_gone_at TEXT
);
CREATE TABLE IF NOT EXISTS suggestion_tries (
  session_id INTEGER NOT NULL,
  act TEXT NOT NULL,
  what TEXT NOT NULL,
  songs INTEGER NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, act, what)
);
CREATE INDEX IF NOT EXISTS plays_session ON plays (session_id);
`;

/**
 * waiting   offered, unanswered (or put off)
 * adding    he said yes; Discogs is being told
 * added     on the shelf. Undoing puts it back to waiting
 * undoing   being taken back out of Discogs
 * never     he said it isn't his
 * wrong     he said none of the choices is it: guess again as more songs play
 */
type Status = "waiting" | "adding" | "added" | "undoing" | "never" | "wrong";

const shared = (a: string[], b: string[]) => a.some((k) => b.includes(k));
const list = <T>(json: unknown): T[] => JSON.parse(String(json)) as T[];

// ── Noticing ───────────────────────────────────────────────────────────────────

/** `stray`: it's matched to a record of his that isn't the one playing. */
export interface HeardSong extends Song {
  stray?: boolean;
}

/** Songs by one act, in one listen, that need a guess. */
export interface Wanted {
  session: number;
  acts: string[];
  artist: string;
  songs: HeardSong[];
  /** "all": guess again from everything he played by them. "left": the songs no guess holds. */
  what: "all" | "left";
  /** Masters on the shelf, and releases without one as negative ids. */
  owned: number[];
  /** Records he has said it isn't, the same way. */
  skip: number[];
}

/** Something was played, or the shelf changed: look again at the next run. */
export const lookAgain = (sql: Sql) => setMeta(sql, "suggest_look", "1");

interface HeardPlay {
  title: string;
  keys: string[];
  /** The record of his it's matched to, or null. */
  record: number | null;
}

interface Group {
  session: number;
  acts: string[];
  artists: string[];
  plays: HeardPlay[];
  songs: HeardSong[];
}

/** Which of one listen's plays by one act, in play order, are from a record of his that was really on. */
function firmPlays(sql: Sql, plays: HeardPlay[]): Set<HeardPlay> {
  const firm = new Set<HeardPlay>();
  for (const id of new Set(plays.map((p) => p.record))) {
    if (id === null) continue;
    const tracks = sql.exec("SELECT title FROM shelf_tracks WHERE record_id = ? ORDER BY seq", id).toArray().map((t) => songKeys(String(t.title)));
    const enough = Math.max(2, Math.min(FIRM_SONGS, tracks.length));
    // The same song again, one of the next few, or, side two first, back round to the start.
    const onward = (from: number, to: number) => from === to || follows(from, to) || follows(from, to + tracks.length);
    let run: HeardPlay[] = [];
    let last = { at: 0, place: 0 };
    const close = () => {
      if (new Set(run.map((p) => p.keys[0])).size >= enough) run.forEach((p) => firm.add(p));
      run = [];
    };
    plays.forEach((p, at) => {
      if (p.record !== id) return;
      const place = tracks.findIndex((keys) => shared(keys, p.keys));
      if (at - last.at > FIRM_GAP + 1 || !onward(last.place, place)) close();
      run.push(p);
      last = { at, place };
    });
    close();
  }
  return firm;
}

/** Songs from no record of his that was really on, by listen and act, newest listen first, each song once. */
function unplaced(sql: Sql, sinceIso: string): Group[] {
  const groups: Group[] = [];
  const rows = sql
    .exec(
      `SELECT p.session_id, p.title, p.shazam_artist, p.shazam_title, r.record_id FROM plays p LEFT JOIN play_records r ON r.play_id = p.id
       WHERE p.session_id IN (SELECT u.session_id FROM plays u LEFT JOIN play_records m ON m.play_id = u.id
                              WHERE m.play_id IS NULL AND u.session_id >= (SELECT MIN(id) FROM sessions WHERE started_at > ?))
       ORDER BY p.session_id DESC, p.id LIMIT 2000`,
      sinceIso,
    )
    .toArray();
  for (const r of rows) {
    const session = Number(r.session_id);
    const artist = String(r.shazam_artist);
    const acts = actKeys(artist);
    const keys = [...new Set([String(r.shazam_title), String(r.title)].flatMap(songKeys))];
    if (!acts.length || !keys.length) continue;
    let g = groups.find((x) => x.session === session && shared(x.acts, acts));
    if (!g) groups.push((g = { session, acts, artists: [], plays: [], songs: [] }));
    g.artists.push(artist);
    g.plays.push({ title: String(r.shazam_title), keys, record: r.record_id === null ? null : Number(r.record_id) });
  }
  for (const g of groups) {
    const firm = firmPlays(sql, g.plays);
    for (const play of g.plays) {
      if (firm.has(play)) continue;
      const { title, keys, record } = play;
      const same = g.songs.find((s) => shared(s.keys, keys));
      if (!same) g.songs.push({ title, keys, ...(record !== null ? { stray: true } : {}) });
      else if (record === null) delete same.stray;
    }
  }
  return groups;
}

interface NowPlay extends HeardPlay {
  acts: string[];
  /** Matched to a record of his that isn't the one playing. */
  stray: boolean;
}

/** The listen still going and its last plays, latest first; null when nothing is on. */
function current(sql: Sql): { session: number; plays: NowPlay[] } | null {
  const s = sql.exec("SELECT id, ended_at FROM sessions ORDER BY id DESC LIMIT 1").toArray()[0];
  if (!s || s.ended_at !== null) return null;
  const plays = sql
    .exec(
      `SELECT p.title, p.shazam_artist, p.shazam_title, r.record_id FROM plays p LEFT JOIN play_records r ON r.play_id = p.id
       WHERE p.session_id = ? ORDER BY p.id DESC LIMIT ?`,
      Number(s.id),
      200,
    )
    .toArray()
    .map((p) => ({ title: String(p.shazam_title), acts: actKeys(String(p.shazam_artist)), keys: [String(p.shazam_title), String(p.title)].flatMap(songKeys), record: p.record_id === null ? null : Number(p.record_id) }));
  const firm = firmPlays(sql, plays.filter((p) => p.keys.length && shared(p.acts, plays[0].acts)).reverse());
  return { session: Number(s.id), plays: plays.slice(0, STILL_ON).map((p) => ({ ...p, stray: p.record !== null && !firm.has(p) })) };
}

const mostCommon = (xs: string[]) => [...new Set(xs)].sort((a, b) => xs.filter((x) => x === b).length - xs.filter((x) => x === a).length)[0];

/** The next songs to guess from, or null. Cheap when nothing has been played since the last look. */
export function wanted(sql: Sql, nowMs: number): Wanted | null {
  if (getMeta(sql, "suggest_look") !== "1") return null;
  const status = shelfStatus(sql);
  // Until the whole shelf is in and matched, a record that's on it would look like a new one.
  if (!status.listedAt || status.missing || getMeta(sql, "rematch_after") !== null) return null;
  if (Date.parse(getMeta(sql, "suggest_retry_at") ?? "") > nowMs) return null;

  const standing = sql
    .exec("SELECT session_id, acts, status, choices, keys FROM suggestions")
    .toArray()
    .map((r) => ({ session: Number(r.session_id), acts: list<string>(r.acts), status: r.status as Status, choices: list<Choice>(r.choices), keys: new Set(list<string>(r.keys)) }));
  const tries = new Map(sql.exec("SELECT session_id, act, what, songs FROM suggestion_tries").toArray().map((r) => [`${r.session_id}|${r.act}|${r.what}`, Number(r.songs)]));
  const now = current(sql);

  for (const g of unplaced(sql, new Date(nowMs - LOOK_BACK_MS).toISOString())) {
    const mine = standing.filter((s) => shared(s.acts, g.acts));
    const left = g.songs.filter((s) => !mine.some((m) => m.status !== "wrong" && s.keys.some((k) => m.keys.has(k))));
    const tried = (what: string) => Math.max(0, ...g.acts.map((a) => tries.get(`${g.session}|${a}|${what}`) ?? 0));
    const on = now?.session === g.session && !!now.plays[0] && shared(now.plays[0].acts, g.acts);
    const fresh = left.filter((s) => !s.stray).length;
    const again = fresh >= SONGS_REGUESS && left.length < g.songs.length && mine.some((m) => m.session === g.session && m.status === "waiting");
    const what = again && g.songs.length > tried("all") ? "all" : fresh >= SONGS_NEW && left.length >= (on ? SONGS_LIVE : SONGS_OVER) && left.length > tried("left") ? "left" : null;
    if (!what) continue;
    return {
      session: g.session,
      acts: g.acts,
      artist: mostCommon(g.artists),
      songs: what === "all" ? g.songs : left,
      what,
      owned: sql.exec("SELECT DISTINCT COALESCE(master, -id) AS m FROM shelf_records WHERE gone_at IS NULL").toArray().map((r) => Number(r.m)),
      skip: mine.filter((m) => m.status === "wrong").flatMap((m) => m.choices.flatMap((c) => (c.master ? [c.master] : (c.versions ?? [c.release]).map((id) => -id)))),
    };
  }
  setMeta(sql, "suggest_look", null);
  return null;
}

/**
 * Keep what a guess came to. `null` is "no record fits", remembered so it isn't asked again until
 * another song plays; "failed" is Discogs not answering. Returns whether the TV has news.
 */
export function putGuess(sql: Sql, w: Wanted, g: Guess | null | "failed", nowIso: string): boolean {
  const act = w.acts[0];
  if (g === "failed") {
    setMeta(sql, "suggest_retry_at", new Date(Date.parse(nowIso) + RETRY_MS).toISOString());
    sql.exec(
      `INSERT INTO suggestion_tries (session_id, act, what, songs, fails) VALUES (?, ?, ?, 0, 1)
       ON CONFLICT (session_id, act, what) DO UPDATE SET fails = fails + 1`,
      w.session, act, w.what,
    );
    sql.exec("UPDATE suggestion_tries SET songs = ?, fails = 0 WHERE session_id = ? AND act = ? AND what = ? AND fails >= ?", w.songs.length, w.session, act, w.what, MAX_FAILS);
    return false;
  }
  sql.exec(
    `INSERT INTO suggestion_tries (session_id, act, what, songs) VALUES (?, ?, ?, ?)
     ON CONFLICT (session_id, act, what) DO UPDATE SET songs = excluded.songs, fails = 0`,
    w.session, act, w.what, w.songs.length,
  );
  if (!g) return false;
  // One that holds only what his own records do explains nothing new.
  if (w.songs.some((s) => s.stray) && w.songs.filter((s) => !s.stray && shared(s.keys, g.choices[0].keys)).length < SONGS_NEW) return false;

  const top = g.choices[0];
  const { keys } = top;
  const same = (c: Choice) => (top.master ? c.master === top.master : (c.versions ?? [c.release]).includes(top.release));
  const holds = (keys: string[]) => w.songs.filter((s) => shared(s.keys, keys)).length;
  const mine = sql.exec("SELECT id, session_id, acts, status, choices, keys, added_release FROM suggestions WHERE status != 'wrong'").toArray().filter((r) => shared(list<string>(r.acts), w.acts));

  // He has been asked about this very record: his answer, or the open question, stands.
  const about = (r: Record<string, unknown>) => {
    const choices = list<Choice>(r.choices);
    return (r.status === "added" && choices.find((c) => c.release === r.added_release)) || choices[0];
  };
  const already = mine.find((r) => same(about(r)));
  if (already) {
    sql.exec("UPDATE suggestions SET keys = ? WHERE id = ?", JSON.stringify([...new Set([...list<string>(already.keys), ...keys])]), Number(already.id));
    refreshHeard(sql, w.session);
    return true;
  }
  if (w.what === "all") {
    // It replaces an open guess only if it explains more. A new row, so that an answer to the old
    // one, already on screen, can't land on a different record.
    const old = mine.filter((r) => r.status === "waiting" && Number(r.session_id) === w.session);
    if (old.some((r) => holds(list<string>(r.keys)) >= holds(keys))) return false;
    for (const r of old) sql.exec("DELETE FROM suggestions WHERE id = ?", Number(r.id));
  }
  sql.exec(
    "INSERT INTO suggestions (session_id, acts, status, choices, question, keys, heard, asked, covers_at) VALUES (?, ?, 'waiting', ?, ?, ?, ?, ?, ?)",
    w.session, JSON.stringify(w.acts), JSON.stringify(g.choices), g.question && JSON.stringify(g.question), JSON.stringify(keys), holds(keys), w.songs.length, nowIso,
  );
  return true;
}

/** How many of the listen's songs each open guess holds, now that another has played. */
export function refreshHeard(sql: Sql, sessionId?: number): void {
  const id = sessionId ?? Number(sql.exec("SELECT MAX(id) AS id FROM sessions").toArray()[0]?.id ?? 0);
  const open = sql.exec("SELECT id, acts, keys FROM suggestions WHERE status = 'waiting' AND session_id = ?", id).toArray();
  if (!open.length) return;
  const plays = sql.exec("SELECT title, shazam_artist, shazam_title FROM plays WHERE session_id = ? ORDER BY id DESC LIMIT 200", id).toArray();
  for (const s of open) {
    const acts = list<string>(s.acts);
    const keys = new Set(list<string>(s.keys));
    const songs = new Map<string, boolean>();
    for (const p of plays) {
      if (!shared(actKeys(String(p.shazam_artist)), acts)) continue;
      const ks = [String(p.shazam_title), String(p.title)].flatMap(songKeys);
      if (ks.length) songs.set(ks[0], ks.some((k) => keys.has(k)));
    }
    sql.exec("UPDATE suggestions SET heard = ?, asked = ? WHERE id = ?", [...songs.values()].filter(Boolean).length, songs.size, Number(s.id));
  }
}

// ── On screen ──────────────────────────────────────────────────────────────────

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const day = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const songs = (n: number) => (n === 1 ? "1 song" : `${n} songs`);

/** Whether an unplaced song of this record's has played in a later listen. */
const playedSince = (sql: Sql, session: number, acts: string[], keys: Set<string>): boolean =>
  sql
    .exec("SELECT p.title, p.shazam_artist, p.shazam_title FROM plays p LEFT JOIN play_records r ON r.play_id = p.id WHERE r.play_id IS NULL AND p.session_id > ? ORDER BY p.id DESC LIMIT 200", session)
    .toArray()
    .some((p) => shared(actKeys(String(p.shazam_artist)), acts) && [String(p.shazam_title), String(p.title)].flatMap(songKeys).some((k) => keys.has(k)));

/** The shelf's part of the state: how many records, and what is waiting for an answer. */
export function shelfState(sql: Sql, nowMs: number): ShelfState {
  const count = Number(sql.exec("SELECT COUNT(DISTINCT COALESCE(master, -id)) AS n FROM shelf_records WHERE gone_at IS NULL").toArray()[0]?.n ?? 0);
  const rows = sql
    .exec(
      `SELECT g.*, s.local_date FROM suggestions g LEFT JOIN sessions s ON s.id = g.session_id
       WHERE g.status = 'waiting' ORDER BY COALESCE(g.put_off_at, ''), g.id DESC LIMIT 20`,
    )
    .toArray();
  if (!rows.length) return { count, waiting: [] };
  const on = current(sql);
  let now: number | undefined;
  const waiting = rows.map((r): Offer => {
    const id = Number(r.id);
    const [top, ...others] = list<Choice>(r.choices);
    const acts = list<string>(r.acts);
    const keys = new Set(list<string>(r.keys));
    const heard = Number(r.heard);
    const asked = Number(r.asked);
    const here = !!on && Number(r.session_id) === on.session;
    // Offered while that record plays, once: not after he has put it off in this listen.
    const open = (p: NowPlay) => p.record === null || (here && p.stray);
    const playing =
      !!on?.plays[0] && open(on.plays[0]) && shared(on.plays[0].acts, acts) && on.plays.some((p) => open(p) && shared(p.acts, acts) && p.keys.some((k) => keys.has(k)));
    if (playing && Number(r.put_off_in ?? 0) !== on?.session) now ??= id;
    const fresh = nowMs - Date.parse(String(r.covers_at)) < COVER_MAX_MS;
    const cover = (c: Choice) => (fresh && c.cover ? { coverUrl: c.cover } : {});
    const question = r.question ? (JSON.parse(String(r.question)) as Question) : null;
    return {
      id,
      title: top.title,
      artist: top.artist,
      ...(top.year ? { year: String(top.year) } : {}),
      ...cover(top),
      hue: accentHue(top.title),
      line: `New record? Looks like ${top.title}.`,
      evidence: here
        ? heard >= asked
          ? `The last ${songs(heard)} all fit it.`
          : `${heard} of the ${songs(asked)} so far fit it.`
        : `${songs(heard)} matched on ${day(String(r.local_date))}.`,
      others: others.map((c) => ({ title: c.title, ...(c.year ? { year: String(c.year) } : {}), note: c.note, ...cover(c), hue: accentHue(c.title) })),
      ask: r.put_off_in === null || playedSince(sql, Number(r.put_off_in), acts, keys),
      ...(question ? { question: { text: question.text, options: question.options.map(({ label, note, result }) => ({ label, note, result })) } } : {}),
    };
  });
  return { count, waiting, ...(now === undefined ? {} : { now }) };
}

/** An offer whose covers are due to be read again, with where to read them; or null. */
export function staleCovers(sql: Sql, nowMs: number): { id: number; paths: string[] } | null {
  const r = sql
    .exec("SELECT id, choices FROM suggestions WHERE status = 'waiting' AND covers_at < ? ORDER BY covers_at LIMIT 1", new Date(nowMs - COVER_REFRESH_MS).toISOString())
    .toArray()[0];
  return r ? { id: Number(r.id), paths: list<Choice>(r.choices).map((c) => (c.master ? `/masters/${c.master}` : `/releases/${c.release}`)) } : null;
}

export function putCovers(sql: Sql, id: number, covers: (string | null)[], nowIso: string): void {
  const r = sql.exec("SELECT choices FROM suggestions WHERE id = ?", id).toArray()[0];
  if (!r) return;
  const choices = list<Choice>(r.choices).map((c, i) => ({ ...c, cover: covers[i] ?? null }));
  sql.exec("UPDATE suggestions SET choices = ?, covers_at = ? WHERE id = ?", JSON.stringify(choices), nowIso, id);
}

// ── His answer ─────────────────────────────────────────────────────────────────

export type Answer =
  /** `choice` 0 is the guess; `option` is his answer to the question about it. */
  | { id: number; answer: "add"; choice: number; option?: number }
  | { id: number; answer: "later" | "wrong" | "never" | "undo" };

/**
 * Free answers that never finished, and close offers for records that have reached the shelf some
 * other way (he added it on Discogs himself). Returns whether the TV has news.
 */
export function tidy(sql: Sql, nowMs: number): boolean {
  const stale = sql.exec("SELECT id FROM suggestions WHERE status IN ('adding', 'undoing') AND claimed_at < ?", new Date(nowMs - CLAIM_MS).toISOString()).toArray();
  for (const { id } of stale) failed(sql, Number(id));
  let closed = false;
  for (const r of sql.exec("SELECT id, choices FROM suggestions WHERE status = 'waiting'").toArray()) {
    const [top] = list<Choice>(r.choices);
    if (!sql.exec("SELECT 1 AS x FROM shelf_records WHERE gone_at IS NULL AND (id = ? OR master = ?) LIMIT 1", top.release, top.master).toArray().length) continue;
    sql.exec("UPDATE suggestions SET status = 'added', added_at = ?, added_release = ? WHERE id = ?", new Date(nowMs).toISOString(), top.release, Number(r.id));
    closed = true;
  }
  return closed || stale.length > 0;
}

/** Records added from the TV since `sinceIso`: a list read before then can't know them. */
export function addedSince(sql: Sql, sinceIso: string): number[] {
  return sql.exec("SELECT added_release FROM suggestions WHERE status = 'added' AND added_at > ?", sinceIso).toArray().map((r) => Number(r.added_release));
}

/** What the Worker is to do in Discogs, or why it isn't to do anything. */
export type Claim =
  | { do: "add"; release: number }
  | { do: "undo"; release: number; instance: number }
  /** `undo`: it was added before this, and whether that can be undone. */
  | { do: "nothing"; status: number; error?: string; undo?: boolean };

const done = { do: "nothing", status: 200 } as const;
const refuse = (status: number, error: string): Claim => ({ do: "nothing", status, error });

/** Take his answer. For an add or an undo this reserves the offer, so a double press does it once. */
export function claim(sql: Sql, a: Answer, nowMs: number): Claim {
  const nowIso = new Date(nowMs).toISOString();
  const r = sql.exec("SELECT * FROM suggestions WHERE id = ?", a.id).toArray()[0];
  if (!r) return refuse(409, "gone");
  const status = r.status as Status;
  if (status === "adding" || status === "undoing") return refuse(409, "busy");

  if (a.answer === "undo") {
    if (status === "waiting") return done;
    if (status !== "added" || r.added_instance === null || nowMs - Date.parse(String(r.added_at)) > UNDO_MS) return refuse(409, "too late");
    sql.exec("UPDATE suggestions SET status = 'undoing', claimed_at = ? WHERE id = ?", nowIso, a.id);
    return { do: "undo", release: Number(r.added_release), instance: Number(r.added_instance) };
  }

  if (a.answer === "add") {
    if (status !== "waiting" && status !== "added") return refuse(409, "gone");
    const choice = list<Choice>(r.choices)[a.choice];
    const option = a.option === undefined ? null : a.choice === 0 && r.question ? (JSON.parse(String(r.question)) as Question).options[a.option] : undefined;
    if (!choice || option === undefined) return refuse(400, "no such choice");
    const release = option?.release ?? choice.release;
    // Pressed again after a lost reply: say so, but only of the very record he means.
    if (status === "added") return release === Number(r.added_release) ? { ...done, undo: r.added_instance !== null } : refuse(409, "gone");
    const [date, n] = (getMeta(sql, "adds") ?? "").split("|");
    const today = nowIso.slice(0, 10);
    const adds = date === today ? Number(n) : 0;
    if (adds >= MAX_ADDS_A_DAY) return refuse(429, "too many today");
    setMeta(sql, "adds", `${today}|${adds + 1}`);
    sql.exec("UPDATE suggestions SET status = 'adding', claimed_at = ?, added_release = ?, added_instance = NULL WHERE id = ?", nowIso, release, a.id);
    return { do: "add", release };
  }

  if (status !== "waiting") return refuse(409, "gone");
  if (a.answer === "later") {
    const session = sql.exec("SELECT MAX(id) AS id FROM sessions").toArray()[0]?.id;
    sql.exec("UPDATE suggestions SET put_off_at = ?, put_off_in = ? WHERE id = ?", nowIso, Number(session ?? 0), a.id);
  } else {
    sql.exec("UPDATE suggestions SET status = ? WHERE id = ?", a.answer, a.id);
    // Its songs are open again; don't ask Discogs the same question until another one plays.
    if (a.answer === "wrong") {
      const w = { session: Number(r.session_id), act: list<string>(r.acts)[0] };
      sql.exec(
        `INSERT INTO suggestion_tries (session_id, act, what, songs) VALUES (?, ?, 'left', ?)
         ON CONFLICT (session_id, act, what) DO UPDATE SET songs = MAX(songs, excluded.songs)`,
        w.session, w.act, Number(r.asked),
      );
    }
  }
  return done;
}

/** Discogs has it (`instance` null: it already did, so there is nothing of ours to undo). */
export function added(sql: Sql, id: number, instance: number | null, nowIso: string): void {
  const r = sql.exec("SELECT choices, covers_at, added_release FROM suggestions WHERE id = ? AND status = 'adding'", id).toArray()[0];
  if (!r) return;
  const release = Number(r.added_release);
  const choices = list<Choice>(r.choices);
  // If he picked one of the others, the offer now stands for that one's songs. The order stays, so
  // that the same press after a lost reply still means the same record.
  const picked = Math.max(0, choices.findIndex((x) => x.release === release));
  const c = choices[picked];
  if (picked > 0) sql.exec("UPDATE suggestions SET keys = ? WHERE id = ?", JSON.stringify(c.keys), id);
  const before = sql.exec("SELECT gone_at FROM shelf_records WHERE id = ?", release).toArray()[0];
  const rec: ListedRecord = { id: release, master: c.master, title: c.title, artists: c.artists, year: c.year, cover: c.cover };
  sql.exec(
    `INSERT INTO shelf_records (id, master, title, artist, acts, year) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET gone_at = NULL, tries = 0`,
    rec.id, rec.master, rec.title, rec.artists.map(cleanName).join(", "), JSON.stringify(rec.artists), rec.year,
  );
  putSleeve(sql, rec, String(r.covers_at));
  sql.exec("UPDATE suggestions SET status = 'added', added_at = ?, added_instance = ?, prior_gone_at = ? WHERE id = ?", nowIso, instance, before ? before.gone_at : null, id);
}

/** Discogs took it back out. The shelf forgets it, unless he used to own it. */
export function undone(sql: Sql, id: number): void {
  const r = sql.exec("SELECT session_id, choices, added_release, prior_gone_at FROM suggestions WHERE id = ? AND status = 'undoing'", id).toArray()[0];
  if (!r) return;
  const release = Number(r.added_release);
  if (r.prior_gone_at !== null) sql.exec("UPDATE shelf_records SET gone_at = ? WHERE id = ?", r.prior_gone_at, release);
  else {
    for (const t of ["shelf_records WHERE id", "shelf_tracks WHERE record_id", "shelf_keys WHERE record_id"]) sql.exec(`DELETE FROM ${t} = ?`, release);
  }
  // What is offered again is what he picked.
  const choices = list<Choice>(r.choices);
  const c = choices.find((x) => x.release === release);
  if (c && c !== choices[0]) sql.exec("UPDATE suggestions SET choices = ?, question = NULL WHERE id = ?", JSON.stringify([c, ...choices.filter((x) => x !== c)]), id);
  sql.exec("DELETE FROM play_records WHERE record_id = ?", release);
  setMeta(sql, "rematch_after", "0");
  sql.exec("UPDATE suggestions SET status = 'waiting', added_at = NULL, added_instance = NULL, prior_gone_at = NULL WHERE id = ?", id);
  refreshHeard(sql, Number(r.session_id));
}

/** Discogs didn't do it: back to where it was, so he can try again. */
export function failed(sql: Sql, id: number): void {
  sql.exec("UPDATE suggestions SET status = CASE status WHEN 'undoing' THEN 'added' ELSE 'waiting' END WHERE id = ? AND status IN ('adding', 'undoing')", id);
}
