import { describe, expect, it } from "vitest";
import { apply, emptyCursor, EXPORT_PAGE, exportYear, localParts, logSummary, monthSummary, SCHEMA, step, type LogCursor, type LogEvent, type LogOp, type PlayRow } from "./play-log.js";
import { fakeSql } from "./test-sql.js";

const TZ = "America/Los_Angeles";
const T0 = Date.parse("2027-03-06T03:30:00Z"); // 7:30 PM, Friday 5 March 2027, Pacific
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const row = (title: string, s: number): PlayRow => ({
  startedAt: at(s),
  ...localParts(T0 + s * 1000, TZ),
  artist: "Depeche Mode",
  title,
  album: null,
  albumYear: null,
  coverUrl: null,
  shazamArtist: "Depeche Mode",
  shazamTitle: title,
  shazamAlbum: null,
  isrc: null,
  shazamId: null,
  screen: "heard",
  nights: 1,
  actKey: "depechemode",
  songKey: title.toLowerCase(),
});
const track = (title: string, s: number): [LogEvent, number] => [{ event: "track", key: title, play: row(title, s) }, s];

/** Run events through `step` and the tables; return every op and the database. */
function run(events: [LogEvent, number][], cursor: LogCursor = emptyCursor()) {
  const sql = fakeSql();
  sql.exec(SCHEMA);
  const ops: LogOp[] = [];
  for (const [ev, s] of events) {
    const out = step(cursor, ev, at(s));
    cursor = out.cursor;
    ops.push(...out.ops);
    apply(sql, out.ops, TZ);
  }
  const plays = sql.exec("SELECT * FROM plays ORDER BY id").toArray();
  const sessions = sql.exec("SELECT * FROM sessions ORDER BY id").toArray();
  return { ops, cursor, plays, sessions, sql };
}

describe("localParts", () => {
  it("gives the date and time in the home's time zone", () => {
    expect(localParts(T0, TZ)).toEqual({ localDate: "2027-03-05", localTime: "19:30" });
    expect(localParts(Date.parse("2027-01-01T07:59:00Z"), TZ)).toEqual({ localDate: "2026-12-31", localTime: "23:59" });
  });
});

describe("step", () => {
  it("logs a song once however often the listener re-reports it", () => {
    const { plays, sessions } = run([track("A", 0), track("A", 60), track("A", 120), track("B", 200), [{ event: "stopped" }, 400]]);
    expect(plays.map((p) => [p.title, p.seconds])).toEqual([
      ["A", 200],
      ["B", 200],
    ]);
    expect(plays.every((p) => p.session_id === 1)).toBe(true);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ local_date: "2027-03-05", local_time: "19:30", ended_at: at(400) });
  });

  it("ends a play at a gap, and keeps the session open across the gap", () => {
    const { plays, sessions } = run([track("A", 0), [{ event: "gap" }, 180], track("B", 190)]);
    expect(plays[0]).toMatchObject({ title: "A", seconds: 180, ended_at: at(180) });
    expect(plays[1]).toMatchObject({ title: "B", ended_at: null, session_id: 1 });
    expect(sessions[0].ended_at).toBeNull();
  });

  it("treats the same song back soon after a gap as the same play (a quiet passage)", () => {
    const { plays } = run([track("A", 0), [{ event: "gap" }, 60], track("A", 80), [{ event: "stopped" }, 240]]);
    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({ seconds: 240 });
  });

  it("keeps one play when Shazam switches between two namings of the same song, and keeps the better one", () => {
    // Seen 2026-12-13: an act's name in another script, under a second Shazam id, for a few clips.
    const other = (s: number): [LogEvent, number] => [
      { event: "track", key: "id-2", play: { ...row("Death or Glory", s), artist: "冲撞乐队", shazamArtist: "冲撞乐队", screen: "unknown", nights: 0, songKey: "death or glory" } },
      s,
    ];
    const known = (s: number): [LogEvent, number] => [
      { event: "track", key: "id-1", play: { ...row("Death or Glory", s), songKey: "death or glory", screen: "covers" } },
      s,
    ];
    const { plays } = run([other(0), known(60), other(120), [{ event: "gap" }, 240]]);
    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({ artist: "Depeche Mode", screen: "covers", seconds: 240, started_at: at(0) });
  });

  it("keeps two plays for the same title by two acts the archive knows", () => {
    const other: [LogEvent, number] = [{ event: "track", key: "id-2", play: { ...row("Angel", 60), artist: "Someone Else", screen: "none", actKey: "someoneelse" } }, 60];
    const { plays } = run([track("Angel", 0), other]);
    expect(plays.map((p) => p.artist)).toEqual(["Depeche Mode", "Someone Else"]);
  });

  it("merges an unplaced naming that comes back after a gap, and improves it", () => {
    const unplaced: [LogEvent, number] = [{ event: "track", key: "id-2", play: { ...row("A", 0), artist: "?", screen: "unknown" } }, 0];
    const { plays } = run([unplaced, [{ event: "gap" }, 50], [{ event: "track", key: "id-1", play: row("A", 80) }, 80], [{ event: "stopped" }, 200]]);
    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({ artist: "Depeche Mode", screen: "heard", started_at: at(0), seconds: 200 });
  });

  it("never improves a play that has ended for good", () => {
    const unplaced = (s: number): [LogEvent, number] => [{ event: "track", key: "id-2", play: { ...row("A", s), artist: "?", screen: "unknown" } }, s];
    const { plays } = run([unplaced(0), [{ event: "stopped" }, 100], [{ event: "track", key: "id-1", play: row("A", 5000) }, 5000]]);
    expect(plays.map((p) => p.artist)).toEqual(["?", "Depeche Mode"]);
  });

  it("never swaps a well-known naming for a worse one", () => {
    const worse: [LogEvent, number] = [{ event: "track", key: "id-2", play: { ...row("A", 60), artist: "Other", screen: "unknown" } }, 60];
    const { plays } = run([track("A", 0), worse]);
    expect(plays).toHaveLength(1);
    expect(plays[0].artist).toBe("Depeche Mode");
  });

  it("works on a cursor stored before song titles were kept", () => {
    const old = { session: true, playKey: "A", playOpen: true, playEndedAt: null, unmatchedSince: null } as LogCursor;
    expect(step(old, track("A", 0)[0], at(0)).ops).toEqual([]);
    expect(step(old, track("B", 0)[0], at(0)).ops.map((o) => o.op)).toEqual(["closePlay", "openPlay"]);
  });

  it("counts the same song played again later as a second play", () => {
    const { plays } = run([track("A", 0), [{ event: "gap" }, 200], track("A", 400)]);
    expect(plays).toHaveLength(2);
  });

  it("adds music it couldn't identify to the session's unmatched time", () => {
    const { plays, sessions } = run([
      [{ event: "unmatched" }, 0],
      [{ event: "unmatched" }, 60],
      track("A", 100),
      [{ event: "unmatched" }, 300],
      [{ event: "stopped" }, 450],
    ]);
    expect(plays[0]).toMatchObject({ title: "A", seconds: 200 });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].unmatched_seconds).toBe(250);
  });

  it("closes everything where the listener last reported when the room lapses", () => {
    const { plays, sessions, cursor } = run([track("A", 0), [{ event: "lapsed", at: at(60) }, 240]]);
    expect(plays[0]).toMatchObject({ ended_at: at(60), seconds: 60 });
    expect(sessions[0].ended_at).toBe(at(60));
    expect(cursor).toEqual(emptyCursor());
  });

  it("starts a new session after a stop", () => {
    const { plays, sessions } = run([track("A", 0), [{ event: "stopped" }, 100], track("B", 5000)]);
    expect(sessions).toHaveLength(2);
    expect(plays[1].session_id).toBe(2);
  });

  it("does nothing for a stop or gap with nothing playing", () => {
    expect(run([[{ event: "stopped" }, 0], [{ event: "gap" }, 10]]).ops).toEqual([]);
  });

  it("never mutates its input", () => {
    const c = emptyCursor();
    step(c, track("A", 0)[0], at(0));
    expect(c).toEqual(emptyCursor());
  });
});

describe("exportYear", () => {
  it("returns a year by local date, in pages", () => {
    const events: [LogEvent, number][] = [];
    for (let i = 0; i < EXPORT_PAGE + 3; i++) events.push(track(`S${i}`, i * 200));
    const { sql } = run(events);
    const first = exportYear(sql, "2027", 0, 0);
    expect(first.plays).toHaveLength(EXPORT_PAGE);
    expect(first.next).toEqual({ afterPlay: EXPORT_PAGE, afterSession: 1 });
    const second = exportYear(sql, "2027", first.next!.afterPlay, first.next!.afterSession);
    expect(second.plays).toHaveLength(3);
    expect(second.sessions).toHaveLength(0);
    expect(second.next).toBeNull();
    expect(exportYear(sql, "2026", 0, 0).plays).toHaveLength(0);
  });
});

describe("logSummary", () => {
  it("counts this month's plays in local time and gives the last play's date", () => {
    const { sql } = run([track("A", 0), track("B", 300)]);
    expect(logSummary(sql, T0, TZ)).toEqual({ playsThisMonth: 2, lastPlayDate: "2027-03-05" });
    // 1 April, local: a new month with nothing played yet.
    expect(logSummary(sql, Date.parse("2027-04-01T08:00:00Z"), TZ)).toEqual({ playsThisMonth: 0, lastPlayDate: "2027-03-05" });
  });

  it("reports an empty log as zero and no date", () => {
    const sql = fakeSql();
    sql.exec(SCHEMA);
    expect(logSummary(sql, T0, TZ)).toEqual({ playsThisMonth: 0, lastPlayDate: null });
  });
});

describe("monthSummary", () => {
  it("totals this month in local time: plays, minutes, days, heard live, top names, plays per day", () => {
    const { sql } = run([track("A", 0), track("B", 300), track("A", 600), [{ event: "stopped" }, 900]]);
    sql.exec("UPDATE plays SET album = 'Violator' WHERE title = 'A'");
    sql.exec("UPDATE plays SET cover_url = 'https://is1-ssl.mzstatic.com/v.jpg' WHERE id = 1");
    sql.exec("UPDATE plays SET album = 'Music for the Masses' WHERE title = 'B'");
    sql.exec("UPDATE plays SET screen = 'seen' WHERE title = 'B'");
    const m = monthSummary(sql, T0 + 3600_000, TZ);
    expect(m).toMatchObject({ month: "2027-03", plays: 3, minutes: 15, days: 1, heardLive: 2 });
    expect(m.topArtists).toEqual([{ name: "Depeche Mode", plays: 3 }]);
    expect(m.topSongs).toEqual([
      { title: "A", artist: "Depeche Mode", plays: 2 },
      { title: "B", artist: "Depeche Mode", plays: 1 },
    ]);
    expect(m.topAlbums).toEqual([
      { title: "Violator", artist: "Depeche Mode", plays: 2, coverUrl: "https://is1-ssl.mzstatic.com/v.jpg" },
      { title: "Music for the Masses", artist: "Depeche Mode", plays: 1, coverUrl: null },
    ]);
    expect(m.daily).toHaveLength(5);
    expect(m.daily[4]).toBe(3);
    // Only these fields, so a new one (a time, the play list) is a decision, not an accident.
    expect(Object.keys(m).sort()).toEqual(["daily", "days", "heardLive", "minutes", "month", "plays", "topAlbums", "topArtists", "topSongs"]);
    expect(Object.keys(m.topSongs[0]).sort()).toEqual(["artist", "plays", "title"]);
    expect(Object.keys(m.topAlbums[0]).sort()).toEqual(["artist", "coverUrl", "plays", "title"]);
    expect(JSON.stringify(m)).not.toMatch(/\d\d:\d\d/);
  });

  it("counts a play still going up to now", () => {
    const { sql } = run([track("A", 0)]);
    expect(monthSummary(sql, T0 + 120_000, TZ).minutes).toBe(2);
  });

  it("starts a new month empty", () => {
    const { sql } = run([track("A", 0), [{ event: "stopped" }, 300]]);
    expect(monthSummary(sql, Date.parse("2027-04-01T08:00:00Z"), TZ)).toEqual({
      month: "2027-04", plays: 0, minutes: 0, days: 0, heardLive: 0, topArtists: [], topSongs: [], topAlbums: [], daily: [0],
    });
  });
});
