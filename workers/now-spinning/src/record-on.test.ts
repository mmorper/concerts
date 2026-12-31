import { describe, expect, it } from "vitest";
import { unknownTrack } from "./identify.js";
import { SCHEMA } from "./play-log.js";
import { recordOn, withRecordOn } from "./record-on.js";
import { emptyListener, initialRoom, LIFTED_MS, reduce, type RoomEvent, type RoomState } from "./room-logic.js";
import { matchSession, putList, putTracks, SHELF_SCHEMA, type ListedRecord } from "./shelf.js";
import { fakeSql } from "./test-sql.js";

// Every act and record here is invented: the owner's real collection never goes in this repo.
const NOW = Date.parse("2026-12-05T20:30:00Z");
const HOUR = 60 * 60_000;
const listedRecord = (id: number, title: string, cover: string | null = `https://img/${id}.jpg`, artists = ["The Paper Lanterns (2)"]): ListedRecord => ({ id, master: null, title, artists, year: 2025, cover });
const tracks = (id: number, ...titles: string[]) => ({ id, tracks: titles.map((title, i) => ({ position: `A${i + 1}`, title, artists: [] })) });

function shelf(...songs: [artist: string, title: string][]) {
  const sql = fakeSql();
  sql.exec(SCHEMA);
  sql.exec(SHELF_SCHEMA);
  putList(sql, [listedRecord(1, "Radio Sessions"), listedRecord(2, "Harbor Lights")], new Date(NOW).toISOString());
  putTracks(sql, [tracks(1, "Night Bus", "Matinee"), tracks(2, "Slow Tide")]);
  sql.exec("INSERT INTO sessions (started_at, local_date, local_time) VALUES ('2026-12-05T20:00:00Z', '2026-12-05', '12:00')");
  for (const [artist, title] of songs) {
    sql.exec(
      `INSERT INTO plays (session_id, started_at, local_date, local_time, artist, title, shazam_artist, shazam_title, shazam_id, screen, nights, act_key, song_key)
       VALUES (1, '2026-12-05T20:01:00Z', '2026-12-05', '12:01', 'Paper Lanterns, as archived', ?, ?, ?, ?, 'unknown', 0, 'x', 'x')`,
      title,
      artist,
      title,
      `id-${title}`,
    );
  }
  matchSession(sql);
  return sql;
}
const on = (sql: ReturnType<typeof fakeSql>, at = NOW) => recordOn(sql, at, 4 * HOUR);
const P = "The Paper Lanterns";

describe("the record that is on", () => {
  it("is the one the latest song is on, under the archive's name for the act", () => {
    expect(on(shelf([P, "Night Bus"]))).toMatchObject({ title: "Radio Sessions", artist: "Paper Lanterns, as archived", year: 2025, cover: "https://img/1.jpg" });
  });

  it("isn't known when the song before it, by the same act, was on another record or none", () => {
    expect(on(shelf([P, "Slow Tide"], [P, "Night Bus"]))).toBeNull();
    expect(on(shelf([P, "Uncatalogued"], [P, "Night Bus"]))).toBeNull();
    expect(on(shelf([P, "Slow Tide"], [P, "Night Bus"], [P, "Matinee"]))?.title).toBe("Radio Sessions");
    expect(on(shelf(["Someone Else", "Misheard"], [P, "Night Bus"]))?.title).toBe("Radio Sessions");
  });

  it("is none once the listen is over, or when the latest song is on no record", () => {
    const sql = shelf([P, "Night Bus"]);
    sql.exec("UPDATE sessions SET ended_at = '2026-12-05T20:20:00Z'");
    expect(on(sql)).toBeNull();
    expect(on(shelf([P, "Night Bus"], ["Someone Else", "Elsewhere"]))).toBeNull();
    expect(on(shelf())).toBeNull();
  });

  it("has no cover once Discogs' is too old to show", () => {
    expect(on(shelf([P, "Night Bus"]), NOW + 5 * HOUR)).toMatchObject({ title: "Radio Sessions", cover: null });
  });
});

describe("on the screen", () => {
  const record = on(shelf([P, "Night Bus"]))!;
  const song = (album?: string, artworkUrl?: string): RoomEvent => ({ event: "track", key: "id-Night Bus", track: unknownTrack({ artist: P, title: "Night Bus", album, artworkUrl }) });
  /** Events, each this many seconds after the last. */
  const after = (...events: [RoomEvent, number][]): RoomState => {
    let room = initialRoom(new Date(NOW).toISOString());
    let at = NOW;
    for (const [ev, s] of events) room = reduce(room, emptyListener(), ev, (at += s * 1000), "UTC").room;
    return room;
  };
  const gap: RoomEvent = { event: "gap" };
  const missed: RoomEvent = { event: "unmatched" };

  it("puts the record's title and sleeve over the song, and keeps the rest", () => {
    const { track } = withRecordOn(after([song("Best Of", "https://img/best.jpg"), 0]), record);
    expect(track).toMatchObject({ title: "Night Bus", album: { title: "Radio Sessions", year: "2025", coverUrl: "https://img/1.jpg" } });
    expect(withRecordOn(after([song(), 0]), record).track?.album?.title).toBe("Radio Sessions");
  });

  it("keeps the album's own art when it's the same album", () => {
    expect(withRecordOn(after([song("Radio Sessions (Remastered)", "https://img/best.jpg"), 0]), record).track?.album).toEqual({ title: "Radio Sessions", coverUrl: "https://img/best.jpg" });
  });

  it("leaves another song alone, and a song with no record", () => {
    const room = after([song("Best Of"), 0]);
    expect(withRecordOn(room, { ...record, playTitle: "Another", playKey: "other" })).toBe(room.state);
    expect(withRecordOn(room, null)).toBe(room.state);
  });

  it("keeps the record up through songs Shazam doesn't know, naming none", () => {
    for (const room of [after([song(), 0], [missed, 90]), after([song(), 0], [gap, 180], [missed, 45], [gap, 90], [missed, 45])]) {
      expect(room.state.kind).toBe("unmatched");
      expect(withRecordOn(room, record)).toMatchObject({ kind: "track", track: { title: "Unknown song", screen: "unknown", album: { title: "Radio Sessions" }, nights: [] } });
    }
  });

  it("doesn't once the needle has been lifted, until a song matches", () => {
    const lifted = LIFTED_MS / 1000 + 1;
    for (const room of [
      after([song(), 0], [gap, 180], [missed, lifted]),
      after([song(), 0], [gap, 180], [missed, lifted], [gap, 90], [missed, 45]),
      after([song(), 0], [missed, 90], [gap, 60], [missed, lifted]),
      after([song(), 0], [{ event: "stopped" }, 200], [missed, 60]),
      after([missed, 60]),
    ]) {
      expect(withRecordOn(room, record).kind).toBe("unmatched");
    }
    expect(withRecordOn(after([song(), 0], [gap, 180], [missed, lifted], [song(), 60], [missed, 90]), record).kind).toBe("track");
  });

  it("tells displays when the needle is lifted during unknown songs", () => {
    const room = after([song(), 0], [missed, 90], [gap, 60]);
    expect(reduce(room, emptyListener(), missed, Date.parse(room.quietAt!) + LIFTED_MS + 1, "UTC").push).toBe(true);
    expect(reduce(room, emptyListener(), missed, Date.parse(room.quietAt!) + 45_000, "UTC").push).toBe(false);
  });
});
