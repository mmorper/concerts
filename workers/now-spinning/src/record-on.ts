/**
 * The owner's record that is on, put on the screen: its own title and sleeve over a song of it, and kept
 * up while Shazam doesn't know the next one.
 *
 * Shazam guesses the album (or names none), so once a play is matched to a record on the shelf
 * (shelf.ts), the record's title is the true one. Only what displays are sent changes: the room's own
 * state and the play log stay as the listener reported them.
 */

import { accentHue } from "./identify.js";
import { nearKey } from "./match.js";
import type { Sql } from "./play-log.js";
import type { RoomState } from "./room-logic.js";
import { actKeys, learnedFrom } from "./shelf.js";
import type { NowSpinningState, Track } from "./types.js";

export interface RecordOn {
  title: string;
  /** As the screen named the act for the song, or the sleeve's own on a record by someone else (a compilation). */
  artist: string;
  year: number | null;
  cover: string | null;
  /** The play it was matched by, to tell that it's the song on screen. */
  playTitle: string;
  playKey: string | null;
}

/**
 * The record the latest play of the listen now going on was matched to, or null. Null too when the song
 * before it, by the same act, wasn't on that record: then it's likely one he hasn't catalogued, whose
 * songs land here and there on those he has. A song the listener learned from that record needs no such check.
 */
export function recordOn(sql: Sql, nowMs: number, coverMaxMs: number): RecordOn | null {
  const [p, before] = sql
    .exec(
      `SELECT p.title, p.artist, p.shazam_artist, p.shazam_album, p.shazam_id, r.record_id FROM plays p
       JOIN sessions s ON s.id = p.session_id AND s.ended_at IS NULL LEFT JOIN play_records r ON r.play_id = p.id
       ORDER BY p.id DESC LIMIT 2`,
    )
    .toArray();
  if (!p || p.record_id === null) return null;
  const played = actKeys(String(p.shazam_artist));
  const r = sql.exec("SELECT id, master, title, artist, acts, year FROM shelf_records WHERE id = ?", Number(p.record_id)).toArray()[0];
  if (!r) return null;
  // Matching counts the pressings of an album as one record, so the title may be another pressing's.
  const learned = learnedFrom(p.shazam_id, p.shazam_album);
  const sure =
    learned !== null &&
    sql.exec("SELECT 1 AS x FROM shelf_records WHERE (id = ? OR master = ?) AND title = ? LIMIT 1", Number(r.id), r.master ? Number(r.master) : -1, learned).toArray().length > 0;
  if (!sure && before && before.record_id !== p.record_id && actKeys(String(before.shazam_artist)).some((k) => played.includes(k))) return null;
  // Any pressing's cover will do, as in the library.
  const cover = sql
    .exec(
      `SELECT s.cover FROM shelf_sleeves s JOIN shelf_records r ON r.id = s.record_id
       WHERE (r.id = ? OR r.master = ?) AND s.cover IS NOT NULL AND s.cover_at > ? ORDER BY r.id = ? DESC, r.id LIMIT 1`,
      Number(r.id),
      r.master ? Number(r.master) : -1,
      new Date(nowMs - coverMaxMs).toISOString(),
      Number(r.id),
    )
    .toArray()[0]?.cover;
  const acts = (JSON.parse(String(r.acts)) as string[]).flatMap(actKeys);
  const byAct = played.some((k) => acts.includes(k));
  return {
    title: String(r.title).split(" = ")[0],
    artist: String(byAct ? p.artist : r.artist),
    year: r.year === null ? null : Number(r.year),
    cover: cover ? String(cover) : null,
    playTitle: String(p.title),
    playKey: p.shazam_id === null ? null : String(p.shazam_id),
  };
}

/** A song's album is the record it's playing from. The same album keeps its year and art: they're the album's, not one pressing's. */
function onRecord(track: Track, r: RecordOn): Track {
  const key = nearKey(r.title);
  if (track.album && key && nearKey(track.album.title) === key) {
    return { ...track, album: { ...track.album, title: r.title, ...(!track.album.coverUrl && r.cover ? { coverUrl: r.cover } : {}) } };
  }
  return { ...track, album: albumOf(r), accentHue: accentHue(r.title) };
}

const albumOf = (r: RecordOn) => ({ title: r.title, ...(r.year ? { year: String(r.year) } : {}), ...(r.cover ? { coverUrl: r.cover } : {}) });

/**
 * A song Shazam doesn't know, with the record still on. Sent as a track, so every display shows it with
 * no update of its own. It names no song: which one it is would be a guess.
 */
function unknownSong(r: RecordOn): Track {
  return {
    title: "Unknown song",
    artist: r.artist,
    album: albumOf(r),
    screen: "unknown",
    headline: "Shazam doesn't know this one.",
    lines: [],
    nights: [],
    moreNights: 0,
    photos: [],
    accentHue: accentHue(r.title),
  };
}

/** What displays are sent, given the record that is on. */
export function withRecordOn(room: RoomState, r: RecordOn | null): Omit<NowSpinningState, "now"> {
  const { state } = room;
  if (!r) return state;
  if (state.track) return r.playTitle === state.track.title || (r.playKey !== null && r.playKey === room.trackKey) ? { ...state, track: onRecord(state.track, r) } : state;
  if (state.kind !== "unmatched" || room.changed) return state;
  return { ...state, ...(room.quiet ? { kind: "gap", at: room.quiet.at } : { kind: "track" }), track: unknownSong(r) };
}
