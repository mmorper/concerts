import { describe, expect, it } from "vitest";
import { unknownTrack } from "./identify.js";
import { SCHEMA } from "./play-log.js";
import { recordOn, withRecordOn } from "./record-on.js";
import { emptyListener, initialRoom, reduce, type RoomEvent, type RoomState } from "./room-logic.js";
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

  it("is known from the first song when the listener learned it, though another record has that song or played before", () => {
    const sql = shelf([P, "Slow Tide"], [P, "Night Bus"]);
    putList(sql, [listedRecord(1, "Radio Sessions"), listedRecord(2, "Harbor Lights"), listedRecord(3, "Best Of")], new Date(NOW).toISOString());
    putTracks(sql, [tracks(3, "Night Bus", "Weathervane")]);
    const heard = (id: string | null) => {
      sql.exec("UPDATE plays SET shazam_id = ?, shazam_album = 'Radio Sessions' WHERE title = 'Night Bus'", id);
      sql.exec("DELETE FROM play_records");
      matchSession(sql);
      return on(sql);
    };
    expect(heard(null)).toMatchObject({ title: "Radio Sessions", cover: "https://img/1.jpg", playTitle: "Night Bus" });
    // Shazam's album is a guess, so it settles nothing.
    expect(heard("id-Night Bus")).toBeNull();
  });

  it("is known by the title of any pressing of the album", () => {
    const sql = shelf([P, "Slow Tide"], [P, "Night Bus"]);
    const pressings = [listedRecord(1, "Radio Sessions"), listedRecord(3, "Radio Sessions (Deluxe)")].map((r) => ({ ...r, master: 9 }));
    putList(sql, [...pressings, listedRecord(2, "Harbor Lights"), listedRecord(4, "Best Of")], new Date(NOW).toISOString());
    putTracks(sql, [tracks(3, "Night Bus", "Matinee"), tracks(4, "Night Bus")]);
    sql.exec("UPDATE plays SET shazam_id = NULL, shazam_album = 'Radio Sessions (Deluxe)' WHERE title = 'Night Bus'");
    sql.exec("DELETE FROM play_records");
    matchSession(sql);
    expect(on(sql)?.title).toBe("Radio Sessions");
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

  // The listener's own timings (loop.py), with Shazam answering in 2 s: from `gap`, 4 s into the silence, to
  // "unmatched" after three tries on 12 s of sound, 30 s apart after a song it knew and 10 s after one it didn't.
  const missAfter = { known: (silence: number) => silence - 4 + 12 + 2 * 32 + 2, unknown: (silence: number) => silence - 4 + 12 + 2 * 12 + 2 };
  const BETWEEN = [4, 5, 8, 12];
  const LIFTED = [25, 40, 120];

  it("keeps the record up through songs Shazam doesn't know, naming none", () => {
    for (const s of BETWEEN) {
      for (const room of [
        after([song(), 0], [missed, 90]),
        after([song(), 0], [gap, 180], [missed, missAfter.known(s)]),
        after([song(), 0], [gap, 180], [missed, missAfter.known(s)], [gap, 20], [missed, missAfter.unknown(s)]),
      ]) {
        expect(room.state.kind).toBe("unmatched");
        expect(withRecordOn(room, record), `${s} s`).toMatchObject({ kind: "track", track: { title: "Unknown song", screen: "unknown", album: { title: "Radio Sessions" }, nights: [] } });
      }
    }
  });

  it("doesn't once the needle has been lifted, until a song matches", () => {
    for (const s of LIFTED) {
      const lifted: [RoomEvent, number][] = [[song(), 0], [gap, 180], [missed, missAfter.known(s)]];
      for (const room of [after(...lifted), after(...lifted, [gap, 90], [missed, missAfter.unknown(5)]), after([song(), 0], [missed, 90], [gap, 60], [missed, missAfter.unknown(s)])]) {
        expect(withRecordOn(room, record).kind, `${s} s`).toBe("unmatched");
      }
      expect(withRecordOn(after(...lifted, [song(), 60], [missed, 90]), record).kind).toBe("track");
    }
    for (const room of [after([song(), 0], [{ event: "stopped" }, 200], [missed, 60]), after([missed, 60])]) expect(withRecordOn(room, record).kind).toBe("unmatched");
  });

  it("steps back in a silence over an unknown song, and tells displays then and after", () => {
    const quiet = after([song(), 0], [missed, 90], [gap, 60]);
    expect(withRecordOn(quiet, record)).toMatchObject({ kind: "gap", at: quiet.quiet!.at, track: { title: "Unknown song" } });
    const at = Date.parse(quiet.quiet!.at);
    // The same gap sent again doesn't restart the clock.
    expect(reduce(quiet, emptyListener(), gap, at + 30_000, "UTC")).toMatchObject({ push: false, room: { quiet: quiet.quiet } });
    for (const s of [5, 40]) expect(reduce(quiet, emptyListener(), missed, at + missAfter.unknown(s) * 1000, "UTC").push).toBe(true);
    expect(reduce(after([song(), 0], [missed, 90]), emptyListener(), gap, NOW + HOUR, "UTC").push).toBe(true);
  });

  it("draws the record's sleeve, never another album's art, when it has no cover to show", () => {
    const { track } = withRecordOn(after([song("Best Of", "https://img/best.jpg"), 0]), { ...record, cover: null });
    expect(track?.album).toEqual({ title: "Radio Sessions", year: "2025" });
  });
});
