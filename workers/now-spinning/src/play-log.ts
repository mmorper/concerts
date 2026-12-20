/**
 * The play log: one row per song played, grouped into listening sessions, kept for the annual
 * Now Spinning recap.
 *
 * Like room-logic.ts, the rules are pure (a small cursor, an event and the clock in; a new cursor
 * and a list of writes out), so they're tested without the Workers runtime. room.ts carries the
 * writes out on the Durable Object's own SQLite database.
 *
 * Privacy: the log is read only through the export token (index.ts), by the private job that
 * copies it into the owner's private repo. The one exception is monthSummary(): this month's
 * totals and top names, open for the owner's iPad widget (his call, 2026-12-20). No time of day
 * or full play list leaves that way. Nothing here reaches Workers Logs or Analytics Engine.
 *
 * Spec: docs/specs/implemented/global-now-spinning-recap.md §The play log
 */

import { actKey, foldSongTitle } from "./match.js";
import type { Track, TrackInput } from "./types.js";

/**
 * The same song back within this long after a gap is the same play: a quiet passage the listener
 * took for a gap between songs. Longer than that, it's the song played again.
 */
export const RESUME_MS = 90_000;

/** Kept in Durable Object storage next to the room's state. */
export interface LogCursor {
  /** A session is open. */
  session: boolean;
  /** The last play's key (Shazam id, or act and folded title). */
  playKey: string | null;
  /** The last play hasn't ended. */
  playOpen: boolean;
  /** When the last play ended, if it has. */
  playEndedAt: string | null;
  /** Music the listener couldn't identify started at this time, and hasn't stopped. */
  unmatchedSince: string | null;
  /**
   * The last play's folded title, and how well the archive knew it (playRank). Optional only
   * because cursors stored before they existed lack them.
   */
  playSong?: string | null;
  playRank?: number;
}

export const emptyCursor = (): LogCursor => ({
  session: false,
  playKey: null,
  playOpen: false,
  playEndedAt: null,
  unmatchedSince: null,
  playSong: null,
  playRank: 0,
});

/**
 * How well the archive knew a song: 0 when it couldn't say (`unknown`), 1 when it knows nothing of
 * the act (`none`), 2 when it matched. Shazam sometimes names the same recording differently from
 * one clip to the next (an act's name in another script, say); the best-known naming is kept.
 */
export const rankOf = (screen: Track["screen"]): number => (screen === "unknown" ? 0 : screen === "none" ? 1 : 2);

/** One row of the `plays` table, apart from its id, session and end. */
export interface PlayRow {
  startedAt: string;
  /** In the home's time zone. */
  localDate: string;
  localTime: string;
  /** What the screen showed: the archive's spelling when it matched. */
  artist: string;
  title: string;
  album: string | null;
  albumYear: string | null;
  coverUrl: string | null;
  /** What Shazam said. */
  shazamArtist: string;
  shazamTitle: string;
  shazamAlbum: string | null;
  isrc: string | null;
  shazamId: string | null;
  /** The archive's answer: the screen kind, and how many nights it listed. */
  screen: Track["screen"];
  nights: number;
  /** For counting across spellings. */
  actKey: string;
  songKey: string;
}

export type LogOp =
  | { op: "openSession"; at: string }
  | { op: "closeSession"; at: string }
  | { op: "openPlay"; play: PlayRow }
  | { op: "reopenPlay" }
  /**
   * The play still going is the same song, better named: rewrite what it says (the TV's names, the
   * archive's answer and Shazam's naming of the better clip), not when.
   */
  | { op: "improvePlay"; play: PlayRow }
  | { op: "closePlay"; at: string }
  | { op: "unmatched"; seconds: number };

/** What happened, as the log needs to know it. */
export type LogEvent =
  | { event: "track"; key: string; play: PlayRow }
  | { event: "gap" }
  | { event: "unmatched" }
  | { event: "stopped" }
  /** The room went idle on its own (the listener stopped reporting); `at` is when it last did. */
  | { event: "lapsed"; at: string };

/** "2027-01-01" and "19:42" in `tz`. */
export function localParts(ms: number, tz: string): { localDate: string; localTime: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(ms);
  const p = (type: Intl.DateTimeFormatPartTypes) => parts.find((x) => x.type === type)?.value ?? "";
  return { localDate: `${p("year")}-${p("month")}-${p("day")}`, localTime: `${p("hour")}:${p("minute")}` };
}

/** The row for a song, from what the listener sent and what the archive answered. */
export function playRow(input: TrackInput & { isrc?: string }, shazamId: string | undefined, track: Track, nowMs: number, tz: string): PlayRow {
  return {
    startedAt: new Date(nowMs).toISOString(),
    ...localParts(nowMs, tz),
    artist: track.artist,
    title: track.title,
    album: track.album?.title ?? null,
    albumYear: track.album?.year ?? null,
    coverUrl: track.album?.coverUrl ?? null,
    shazamArtist: input.artist,
    shazamTitle: input.title,
    shazamAlbum: input.album ?? null,
    isrc: input.isrc ?? null,
    shazamId: shazamId ?? null,
    screen: track.screen,
    nights: track.nights.length + track.moreNights,
    actKey: actKey(input.artist),
    songKey: foldSongTitle(input.title),
  };
}

/** Apply one event. Never mutates its input. */
export function step(cursor: LogCursor, ev: LogEvent, nowIso: string): { cursor: LogCursor; ops: LogOp[] } {
  const c: LogCursor = { ...cursor };
  const ops: LogOp[] = [];

  const endUnmatched = (at: string) => {
    if (!c.unmatchedSince) return;
    const seconds = Math.round((Date.parse(at) - Date.parse(c.unmatchedSince)) / 1000);
    if (seconds > 0) ops.push({ op: "unmatched", seconds });
    c.unmatchedSince = null;
  };
  const closePlay = (at: string) => {
    if (!c.playOpen) return;
    ops.push({ op: "closePlay", at });
    c.playOpen = false;
    c.playEndedAt = at;
  };
  const openSession = (at: string) => {
    if (c.session) return;
    ops.push({ op: "openSession", at });
    c.session = true;
  };
  const endSession = (at: string) => {
    endUnmatched(at);
    closePlay(at);
    if (c.session) ops.push({ op: "closeSession", at });
    Object.assign(c, emptyCursor());
  };

  switch (ev.event) {
    case "track": {
      endUnmatched(nowIso);
      openSession(nowIso);
      // The same song: the same Shazam id; or the same title where one of the two namings is one the
      // archive couldn't place (Shazam can give one recording two ids, one with the act's name in
      // another script, and switch between them clip to clip). Two namings the archive placed are
      // two acts, so the same title by both stays two plays. A cursor from before playSong existed
      // matches on the id alone until its next play.
      const sameTitle = !!ev.play.songKey && c.playSong === ev.play.songKey;
      const eitherUnplaced = (c.playRank ?? 2) === 0 || rankOf(ev.play.screen) === 0;
      const same = c.playKey === ev.key || (sameTitle && eitherUnplaced);
      const improve = () => {
        const rank = rankOf(ev.play.screen);
        if (rank > (c.playRank ?? 2)) { // an old cursor: assume the best, and rewrite nothing
          ops.push({ op: "improvePlay", play: ev.play });
          c.playRank = rank;
          c.playKey = ev.key;
        }
      };
      if (c.playOpen && same) {
        improve(); // still playing
        break;
      }
      const resumes = !c.playOpen && same && c.playEndedAt !== null && Date.parse(nowIso) - Date.parse(c.playEndedAt) <= RESUME_MS;
      if (resumes) {
        ops.push({ op: "reopenPlay" });
        c.playOpen = true;
        c.playEndedAt = null;
        improve();
        break;
      }
      closePlay(nowIso);
      ops.push({ op: "openPlay", play: ev.play });
      c.playKey = ev.key;
      c.playSong = ev.play.songKey;
      c.playRank = rankOf(ev.play.screen);
      c.playOpen = true;
      c.playEndedAt = null;
      break;
    }
    case "gap":
      endUnmatched(nowIso);
      closePlay(nowIso);
      break;
    case "unmatched":
      closePlay(nowIso);
      openSession(nowIso);
      if (!c.unmatchedSince) c.unmatchedSince = nowIso;
      break;
    case "stopped":
      endSession(nowIso);
      break;
    case "lapsed":
      endSession(ev.at);
      break;
  }
  return { cursor: c, ops };
}

// ── The tables ─────────────────────────────────────────────────────────────────

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  local_date TEXT NOT NULL,
  local_time TEXT NOT NULL,
  unmatched_seconds INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS plays (
  id INTEGER PRIMARY KEY,
  session_id INTEGER,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  seconds INTEGER,
  local_date TEXT NOT NULL,
  local_time TEXT NOT NULL,
  artist TEXT NOT NULL,
  title TEXT NOT NULL,
  album TEXT,
  album_year TEXT,
  cover_url TEXT,
  shazam_artist TEXT NOT NULL,
  shazam_title TEXT NOT NULL,
  shazam_album TEXT,
  isrc TEXT,
  shazam_id TEXT,
  screen TEXT NOT NULL,
  nights INTEGER NOT NULL,
  act_key TEXT NOT NULL,
  song_key TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plays_local_date ON plays (local_date);
CREATE INDEX IF NOT EXISTS sessions_local_date ON sessions (local_date);
`;

/** The part of the runtime's SqlStorage this module uses. */
export interface Sql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

/** Carry out the writes `step` asked for. */
export function apply(sql: Sql, ops: LogOp[], tz: string): void {
  for (const o of ops) {
    switch (o.op) {
      case "openSession": {
        const { localDate, localTime } = localParts(Date.parse(o.at), tz);
        sql.exec("INSERT INTO sessions (started_at, local_date, local_time) VALUES (?, ?, ?)", o.at, localDate, localTime);
        break;
      }
      case "closeSession":
        sql.exec("UPDATE sessions SET ended_at = ? WHERE ended_at IS NULL", o.at);
        break;
      case "openPlay": {
        const p = o.play;
        sql.exec(
          `INSERT INTO plays (session_id, started_at, local_date, local_time, artist, title, album, album_year, cover_url,
             shazam_artist, shazam_title, shazam_album, isrc, shazam_id, screen, nights, act_key, song_key)
           VALUES ((SELECT MAX(id) FROM sessions WHERE ended_at IS NULL), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          p.startedAt,
          p.localDate,
          p.localTime,
          p.artist,
          p.title,
          p.album,
          p.albumYear,
          p.coverUrl,
          p.shazamArtist,
          p.shazamTitle,
          p.shazamAlbum,
          p.isrc,
          p.shazamId,
          p.screen,
          p.nights,
          p.actKey,
          p.songKey,
        );
        break;
      }
      case "improvePlay": {
        const p = o.play;
        sql.exec(
          `UPDATE plays SET artist = ?, title = ?, album = ?, album_year = ?, cover_url = ?, shazam_artist = ?, shazam_title = ?,
             shazam_album = ?, isrc = ?, shazam_id = ?, screen = ?, nights = ?, act_key = ?, song_key = ?
           WHERE id = (SELECT MAX(id) FROM plays)`,
          p.artist,
          p.title,
          p.album,
          p.albumYear,
          p.coverUrl,
          p.shazamArtist,
          p.shazamTitle,
          p.shazamAlbum,
          p.isrc,
          p.shazamId,
          p.screen,
          p.nights,
          p.actKey,
          p.songKey,
        );
        break;
      }
      case "reopenPlay":
        sql.exec("UPDATE plays SET ended_at = NULL, seconds = NULL WHERE id = (SELECT MAX(id) FROM plays)");
        break;
      case "closePlay":
        sql.exec(
          `UPDATE plays SET ended_at = ?, seconds = MAX(0, CAST(ROUND((julianday(?) - julianday(started_at)) * 86400) AS INTEGER))
           WHERE ended_at IS NULL`,
          o.at,
          o.at,
        );
        break;
      case "unmatched":
        sql.exec("UPDATE sessions SET unmatched_seconds = unmatched_seconds + ? WHERE id = (SELECT MAX(id) FROM sessions WHERE ended_at IS NULL)", o.seconds);
        break;
    }
  }
}

/**
 * For the listener's health: how many plays this month (local time) and the local date of the
 * last one. Counts and a date only, never a song, so the display token may read it. It's how the
 * owner's weekly email notices a log that has stopped recording.
 */
export function logSummary(sql: Sql, nowMs: number, tz: string): { playsThisMonth: number; lastPlayDate: string | null } {
  const month = localParts(nowMs, tz).localDate.slice(0, 7);
  const n = sql.exec("SELECT COUNT(*) AS n FROM plays WHERE local_date LIKE ?", `${month}-%`).toArray()[0]?.n;
  const last = sql.exec("SELECT local_date FROM plays ORDER BY id DESC LIMIT 1").toArray()[0]?.local_date;
  return { playsThisMonth: Number(n ?? 0), lastPlayDate: typeof last === "string" ? last : null };
}

/** One month's totals, as the iPad widget shows them. */
export interface MonthSummary {
  /** YYYY-MM, in the home's time zone. */
  month: string;
  plays: number;
  /** Listening time, in whole minutes (plays still going count up to now). */
  minutes: number;
  /** Days with at least one play. */
  days: number;
  /** Plays of a song the archive says was heard live (the "heard" screen). */
  heardLive: number;
  /** Up to five each, most played first. */
  topArtists: { name: string; plays: number }[];
  topSongs: { title: string; artist: string; plays: number }[];
  /** Up to four, most played first, with the cover the screen showed (null if none). */
  topAlbums: { title: string; artist: string; plays: number; coverUrl: string | null }[];
  /** Plays on each day of the month so far, the 1st first. */
  daily: number[];
}

/**
 * This month's totals and top names (artists, songs, albums), never a time of day or the full list
 * of plays. The one part of the log read without a token (index.ts), for the owner's Home Screen
 * widget.
 */
export function monthSummary(sql: Sql, nowMs: number, tz: string): MonthSummary {
  const today = localParts(nowMs, tz).localDate;
  const month = today.slice(0, 7);
  const like = `${month}-%`;
  const one = (q: string) => sql.exec(q, like).toArray()[0] ?? {};
  const totals = one(
    "SELECT COUNT(*) AS plays, COALESCE(SUM(seconds), 0) AS seconds, COUNT(DISTINCT local_date) AS days, " +
      "SUM(CASE WHEN screen = 'heard' THEN 1 ELSE 0 END) AS heard FROM plays WHERE local_date LIKE ?",
  );
  // A play still going has no length yet: count it up to now, at most an hour.
  const open = sql.exec("SELECT started_at FROM plays WHERE local_date LIKE ? AND seconds IS NULL", like).toArray();
  const openSeconds = open.reduce((t, r) => t + Math.min(3600, Math.max(0, (nowMs - Date.parse(String(r.started_at))) / 1000)), 0);
  const topArtists = sql
    .exec(
      // With MAX() in the select list, SQLite takes the bare column from that row: the latest spelling.
      "SELECT artist AS name, MAX(id) AS latest, COUNT(*) AS plays FROM plays " +
        "WHERE local_date LIKE ? GROUP BY act_key ORDER BY plays DESC, latest DESC LIMIT 5",
      like,
    )
    .toArray()
    .map((r) => ({ name: String(r.name), plays: Number(r.plays) }));
  const topSongs = sql
    .exec(
      "SELECT title, artist, COUNT(*) AS plays FROM plays WHERE local_date LIKE ? GROUP BY act_key, song_key ORDER BY plays DESC, MAX(id) DESC LIMIT 5",
      like,
    )
    .toArray()
    .map((r) => ({ title: String(r.title), artist: String(r.artist), plays: Number(r.plays) }));
  const topAlbums = sql
    .exec(
      "SELECT album AS title, artist, COUNT(*) AS plays, " +
        "(SELECT p2.cover_url FROM plays p2 WHERE p2.act_key = plays.act_key AND p2.album = plays.album AND p2.cover_url LIKE 'https://%' ORDER BY p2.id DESC LIMIT 1) AS cover " +
        "FROM plays WHERE local_date LIKE ? AND album IS NOT NULL AND album != '' " +
        "GROUP BY act_key, album ORDER BY plays DESC, MAX(id) DESC LIMIT 4",
      like,
    )
    .toArray()
    .map((r) => ({ title: String(r.title), artist: String(r.artist), plays: Number(r.plays), coverUrl: typeof r.cover === "string" ? r.cover : null }));
  const dayOfMonth = Number(today.slice(8, 10));
  const daily = new Array<number>(dayOfMonth).fill(0);
  for (const r of sql.exec("SELECT local_date AS d, COUNT(*) AS n FROM plays WHERE local_date LIKE ? GROUP BY local_date", like).toArray()) {
    const i = Number(String(r.d).slice(8, 10)) - 1;
    if (i >= 0 && i < daily.length) daily[i] = Number(r.n);
  }
  return {
    month,
    plays: Number(totals.plays ?? 0),
    minutes: Math.round((Number(totals.seconds ?? 0) + openSeconds) / 60),
    days: Number(totals.days ?? 0),
    heardLive: Number(totals.heard ?? 0),
    topArtists,
    topSongs,
    topAlbums,
    daily,
  };
}

/** At most this many rows of each kind in one export page. */
export const EXPORT_PAGE = 500;

/**
 * One page of a year's log (by local date), for the private copy job. Plays and sessions are
 * paged separately: pass the last id of each from the page before.
 */
export function exportYear(sql: Sql, year: string, afterPlay: number, afterSession: number) {
  const plays = sql
    .exec("SELECT * FROM plays WHERE local_date LIKE ? AND id > ? ORDER BY id LIMIT ?", `${year}-%`, afterPlay, EXPORT_PAGE)
    .toArray();
  const sessions = sql
    .exec("SELECT * FROM sessions WHERE local_date LIKE ? AND id > ? ORDER BY id LIMIT ?", `${year}-%`, afterSession, EXPORT_PAGE)
    .toArray();
  const last = (rows: Record<string, unknown>[], after: number) => (rows.length ? Number(rows[rows.length - 1].id) : after);
  return {
    year,
    plays,
    sessions,
    next: plays.length === EXPORT_PAGE || sessions.length === EXPORT_PAGE ? { afterPlay: last(plays, afterPlay), afterSession: last(sessions, afterSession) } : null,
  };
}
