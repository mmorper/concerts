import { beforeEach, describe, expect, it } from "vitest";
import type { Guess } from "./guess.js";
import { SCHEMA } from "./play-log.js";
import { matchSession, putList, putTracks, rematch, SHELF_SCHEMA, songKeys } from "./shelf.js";
import {
  added, addedSince, claim, COVER_MAX_MS, failed, lookAgain, MAX_ADDS_A_DAY, putCovers, putGuess, refreshHeard, shelfState, staleCovers, SUGGEST_SCHEMA, tidy, undone, UNDO_MS, wanted,
} from "./suggest.js";
import { fakeSql } from "./test-sql.js";

const NOW = Date.parse("2027-03-06T20:00:00.000Z");
const iso = (ms = NOW) => new Date(ms).toISOString();
const ACT = "The Paper Lanterns";
const LP = ["Harbor", "Lamplight", "Tin Roof", "Low Tide", "Ferry", "North"];

let sql: ReturnType<typeof fakeSql>;
beforeEach(() => {
  sql = fakeSql();
  sql.exec(SCHEMA);
  sql.exec(SHELF_SCHEMA);
  sql.exec(SUGGEST_SCHEMA);
  // One record of his, by someone else.
  putList(sql, [{ id: 1, master: 900, title: "Owned", artists: ["Someone Else"], year: 1990 }], iso());
  putTracks(sql, [{ id: 1, tracks: [{ position: "A1", title: "Mine", artists: [] }] }]);
  rematch(sql);
});

const session = (ended = false) => {
  sql.exec("INSERT INTO sessions (started_at, ended_at, local_date, local_time) VALUES (?, ?, '2027-03-06', '12:00')", iso(), ended ? iso() : null);
};
const play = (titles: string[], act = ACT) => {
  for (const t of titles) {
    sql.exec(
      `INSERT INTO plays (session_id, started_at, local_date, local_time, artist, title, shazam_artist, shazam_title, screen, nights, act_key, song_key)
       VALUES ((SELECT MAX(id) FROM sessions), ?, '2027-03-06', '12:00', ?, ?, ?, ?, 'none', 0, '', '')`,
      iso(), act, t, act, t,
    );
  }
  matchSession(sql);
  lookAgain(sql);
  refreshHeard(sql);
};
const found = (title = "Night Boats", master = 1, tracks = LP): Guess => ({
  choices: [
    { release: master * 10, master, title, artist: ACT, artists: [ACT], year: 1984, note: "Album, 1984", cover: "https://i/a.jpg", keys: tracks.flatMap(songKeys) },
    { release: 70, master: 7, title: "Best Of", artist: ACT, artists: [ACT], year: 1995, note: "Compilation, 1995", cover: null, keys: ["harbor", "ferry"] },
  ],
  question: { text: "How old is your copy?", options: [{ label: "Old", note: "", result: "an original", release: 11 }, { label: "New", note: "", result: "a reissue", release: 12 }] },
});
/** Five songs in, with the guess made. */
const offered = () => {
  session();
  play(LP.slice(0, 5));
  putGuess(sql, wanted(sql, NOW)!, found(), iso());
  return shelfState(sql, NOW).waiting[0].id;
};

describe("noticing a record that isn't on the shelf", () => {
  it("asks at five different songs while it plays, and not twice for the same songs", () => {
    session();
    play(["Harbor", "Lamplight", "Tin Roof", "Low Tide", "Harbor"]);
    expect(wanted(sql, NOW)).toBeNull();
    play(["Ferry"]);
    const w = wanted(sql, NOW)!;
    expect(w).toMatchObject({ artist: ACT, what: "left", owned: [900], skip: [] });
    expect(w.songs.map((s) => s.title)).toEqual(LP.slice(0, 5));
    putGuess(sql, w, null, iso());
    expect(wanted(sql, NOW)).toBeNull();
    play(["North"]);
    expect(wanted(sql, NOW)?.songs).toHaveLength(6);
  });

  it("asks at three once something else is on, or the listen is over", () => {
    session();
    play(LP.slice(0, 3));
    expect(wanted(sql, NOW)).toBeNull();
    play(["Mine"], "Someone Else");
    expect(wanted(sql, NOW)?.songs).toHaveLength(3);
    session(true);
    play(LP.slice(0, 2), "Two Songs Only");
    expect(wanted(sql, NOW)?.artist).toBe(ACT);
  });

  it("waits until the whole shelf is in, and leaves his own records alone", () => {
    session();
    play(LP.slice(0, 5));
    putList(sql, [{ id: 1, master: 900, title: "Owned", artists: ["Someone Else"], year: 1990 }, { id: 2, master: 1, title: "Night Boats", artists: [ACT], year: 1984 }], iso());
    expect(wanted(sql, NOW)).toBeNull();
    putTracks(sql, [{ id: 2, tracks: LP.map((title) => ({ position: "", title, artists: [] })) }]);
    expect(wanted(sql, NOW)).toBeNull();
    rematch(sql);
    expect(wanted(sql, NOW)).toBeNull();
  });

  it("leaves Discogs alone for ten minutes after a failure, and gives up on those songs after five", () => {
    session();
    play(LP.slice(0, 5));
    let at = NOW;
    for (let i = 0; i < 5; i++) {
      putGuess(sql, wanted(sql, at)!, "failed", iso(at));
      expect(wanted(sql, at + 60_000)).toBeNull();
      at += 11 * 60_000;
    }
    expect(wanted(sql, at)).toBeNull();
  });

  it("guesses again when more songs don't fit, and swaps only for a record that holds more", () => {
    offered();
    play(["Snow", "Glass"]);
    const w = wanted(sql, NOW)!;
    expect(w.what).toBe("all");
    expect(w.songs).toHaveLength(7);
    putGuess(sql, w, found("Anthology", 2, [...LP, "Snow", "Glass"]), iso());
    const s = shelfState(sql, NOW);
    expect(s.waiting.map((o) => o.title)).toEqual(["Anthology"]);
    expect(s.now).toBe(s.waiting[0].id);
    play(["Rain", "Hail"]);
    putGuess(sql, wanted(sql, NOW)!, found("Worse", 3, LP), iso());
    expect(shelfState(sql, NOW).waiting.map((o) => o.title)).toEqual(["Anthology"]);
  });

  it("doesn't ask about the same record twice, or one he said isn't his", () => {
    const id = offered();
    claim(sql, { id, answer: "never" }, NOW);
    session();
    play(LP.slice(0, 5));
    expect(wanted(sql, NOW)).toBeNull();
    expect(shelfState(sql, NOW)).toEqual({ count: 1, waiting: [] });
  });

  it("after 'none of these', guesses again only as more songs play, without the ones he turned down", () => {
    const id = offered();
    claim(sql, { id, answer: "wrong" }, NOW);
    lookAgain(sql);
    expect(shelfState(sql, NOW).waiting).toEqual([]);
    expect(wanted(sql, NOW)).toBeNull();
    play(["North"]);
    expect(wanted(sql, NOW)).toMatchObject({ skip: [1, 7] });
    sql.exec("UPDATE suggestions SET choices = REPLACE(choices, '\"master\":7', '\"master\":null')");
    expect(wanted(sql, NOW)).toMatchObject({ skip: [1, -70] });
    sql.exec("UPDATE suggestions SET choices = REPLACE(choices, '\"master\":null', '\"master\":null,\"versions\":[70,71]')");
    expect(wanted(sql, NOW)).toMatchObject({ skip: [1, -70, -71] });
  });
});

describe("a hits album, with some of its songs on records he has", () => {
  const tracks = (...titles: string[]) => titles.map((title) => ({ position: "", title, artists: [] }));
  const HITS = ["Signal", "Mirror", "Dive", "Plain Day", "Vesper", "Delta", "Wolves", "Reel"];
  beforeEach(() => {
    putList(sql, [
      { id: 1, master: 900, title: "Owned", artists: ["Someone Else"], year: 1990 },
      { id: 2, master: 901, title: "On Stage", artists: [ACT], year: 1984 },
      { id: 3, master: 902, title: "Tigers", artists: [ACT], year: 1983 },
    ], iso());
    putTracks(sql, [
      { id: 2, tracks: tracks("Signal", "Vesper", "Wolves", "Atlas", "Union", "Orbit") },
      { id: 3, tracks: tracks("Mirror", "Moon", "Shadow", "Union") },
    ]);
    rematch(sql);
    session();
  });
  const hits = () => found("Greatest", 4, HITS);

  it("counts the ones that landed here and there on his, and shows the offer through all of it", () => {
    play(HITS.slice(0, 4));
    expect(wanted(sql, NOW)).toBeNull();
    play(HITS.slice(4, 5));
    const w = wanted(sql, NOW)!;
    expect(w.songs.map((s) => [s.title, !!s.stray])).toEqual([["Signal", true], ["Mirror", true], ["Dive", false], ["Plain Day", false], ["Vesper", true]]);
    putGuess(sql, w, hits(), iso());
    for (const title of HITS.slice(5)) {
      play([title]);
      expect(shelfState(sql, NOW)).toMatchObject({ now: expect.any(Number), waiting: [{ title: "Greatest" }] });
    }
    expect(shelfState(sql, NOW).waiting[0].evidence).toBe("The last 8 songs all fit it.");
    expect(wanted(sql, NOW)).toBeNull();
  });

  it("puts every song on it once it's added", () => {
    play(HITS.slice(0, 7));
    putGuess(sql, wanted(sql, NOW)!, hits(), iso());
    const [{ id }] = shelfState(sql, NOW).waiting;
    claim(sql, { id, answer: "add", choice: 0 }, NOW);
    added(sql, id, 5, iso());
    putTracks(sql, [{ id: 40, tracks: tracks(...HITS) }]);
    rematch(sql);
    expect(sql.exec("SELECT DISTINCT record_id FROM play_records").toArray()).toEqual([{ record_id: 40 }]);
  });

  it("leaves his own record alone, with a song or two misheard", () => {
    play(["Signal", "Vesper", "Misheard", "Wolves", "Atlas", "Garbled", "Union"]);
    expect(wanted(sql, NOW)).toBeNull();
    sql.exec("UPDATE sessions SET ended_at = ?", iso());
    expect(wanted(sql, NOW)).toBeNull();
  });

  it("leaves it alone with four songs heard, a close spelling, one played twice, or a short record", () => {
    const heard = (...titles: string[]) => {
      play([...titles, "Misheard", "Garbled"]);
      sql.exec("UPDATE sessions SET ended_at = ?", iso());
      expect(wanted(sql, NOW)).toBeNull();
      session();
    };
    heard("Signal", "Vesper", "Wolves", "Atlas");
    putTracks(sql, [
      { id: 2, tracks: tracks("Signal", "Vesper", "Wolves", "Horsemen Riding", "Atlas", "Orbit") },
      { id: 3, tracks: tracks("Mirror", "Moon") },
    ]);
    rematch(sql);
    heard("Signal", "Vesper", "Horseman Riding", "Atlas");
    heard("Signal", "Vesper", "Vesper", "Wolves", "Atlas");
    heard("Mirror", "Moon");
  });

  it("goes by the order when most of the songs are on one of his", () => {
    // Four of six are on "On Stage", but not as it has them.
    play(["Orbit", "Dive", "Vesper", "Signal", "Plain Day", "Union"]);
    expect(wanted(sql, NOW)?.songs).toHaveLength(6);
    // The same songs in its order, side two first: it's his.
    session();
    play(["Atlas", "Dive", "Union", "Orbit", "Signal", "Plain Day", "Vesper", "Wolves"], ACT);
    expect(wanted(sql, NOW)?.session).toBe(1);
  });

  it("still notices it straight after one of those records, played through", () => {
    play(["Signal", "Vesper", "Wolves", "Atlas", "Union", "Orbit"]);
    play(HITS.slice(0, 5));
    expect(wanted(sql, NOW)?.songs.map((s) => s.title)).toEqual(HITS.slice(0, 5));
  });

  it("notices one in order of date, three songs from each", () => {
    play(["Signal", "Vesper", "Wolves", "Mirror", "Moon", "Shadow", "Dive"]);
    expect(wanted(sql, NOW)).toBeNull();
    play(["Delta"]);
    expect(wanted(sql, NOW)?.songs).toHaveLength(8);
  });

  it("doesn't take strays alone for a new record, or a guess that holds only those", () => {
    play(["Signal", "Mirror", "Vesper", "Moon", "Dive"]);
    expect(wanted(sql, NOW)).toBeNull();
    play(["Delta"]);
    putGuess(sql, wanted(sql, NOW)!, found("Other", 5, ["Signal", "Mirror", "Vesper", "Moon"]), iso());
    expect(shelfState(sql, NOW).waiting).toEqual([]);
  });

  it("doesn't show an old offer when his own record of the same songs is put on", () => {
    play(HITS.slice(0, 5));
    putGuess(sql, wanted(sql, NOW)!, hits(), iso());
    sql.exec("UPDATE sessions SET ended_at = ?", iso());
    session();
    play(["Signal"]);
    expect(shelfState(sql, NOW).now).toBeUndefined();
  });
});

describe("the offer on screen", () => {
  it("shows while that record plays, with the Worker's words, and then waits", () => {
    const id = offered();
    const s = shelfState(sql, NOW);
    expect(s).toMatchObject({ count: 1, now: id, waiting: [{ ask: true }] });
    expect(s.waiting[0]).toMatchObject({ line: "New record? Looks like Night Boats.", evidence: "The last 5 songs all fit it.", year: "1984", coverUrl: "https://i/a.jpg" });
    // Release ids stay here: the TV answers by position.
    expect(JSON.stringify(s)).not.toContain('"release"');
    play(["Mystery"]);
    expect(shelfState(sql, NOW)).toMatchObject({ now: id, waiting: [{ evidence: "5 of the 6 songs so far fit it." }] });
    play(["Mine"], "Someone Else");
    expect(shelfState(sql, NOW).now).toBeUndefined();
    sql.exec("UPDATE sessions SET ended_at = ?", iso());
    expect(shelfState(sql, NOW).waiting[0].evidence).toBe("5 songs matched on March 6.");
  });

  it("asks once a listen: put off, it goes to the back and comes back with the record another day", () => {
    const id = offered();
    expect(claim(sql, { id, answer: "later" }, NOW)).toMatchObject({ do: "nothing", status: 200 });
    play(["North"]);
    expect(shelfState(sql, NOW).now).toBeUndefined();
    expect(shelfState(sql, NOW).waiting).toMatchObject([{ ask: false }]);
    sql.exec("UPDATE sessions SET ended_at = ?", iso());
    session();
    expect(shelfState(sql, NOW).waiting).toMatchObject([{ ask: false }]);
    play(["Harbor"]);
    expect(shelfState(sql, NOW)).toMatchObject({ now: id, waiting: [{ ask: true }] });
  });

  it("drops covers at six hours, and has them read again before then", () => {
    const id = offered();
    expect(staleCovers(sql, NOW)).toBeNull();
    expect(staleCovers(sql, NOW + 5.5 * 3600_000)).toEqual({ id, paths: ["/masters/1", "/masters/7"] });
    expect(shelfState(sql, NOW + COVER_MAX_MS).waiting[0].coverUrl).toBeUndefined();
    putCovers(sql, id, ["https://i/b.jpg", null], iso(NOW + COVER_MAX_MS));
    expect(shelfState(sql, NOW + COVER_MAX_MS).waiting[0].coverUrl).toBe("https://i/b.jpg");
  });
});

describe("his answer", () => {
  it("means the same record when another choice is pressed again after a lost reply", () => {
    const id = offered();
    expect(claim(sql, { id, answer: "add", choice: 1 }, NOW)).toEqual({ do: "add", release: 70 });
    added(sql, id, 555, iso());
    for (let i = 0; i < 2; i++) expect(claim(sql, { id, answer: "add", choice: 1 }, NOW)).toEqual({ do: "nothing", status: 200, undo: true });
    expect(claim(sql, { id, answer: "add", choice: 0 }, NOW)).toMatchObject({ status: 409 });
    // The first guess wasn't added, so it can still be offered when it is played.
    putGuess(sql, { session: 1, acts: [ACT.toLowerCase()], artist: ACT, songs: [], what: "left", owned: [], skip: [] }, found(), iso());
    expect(shelfState(sql, NOW).waiting.map((o) => o.title)).toEqual(["Night Boats"]);
  });

  it("adds the version he settled on, once, and places the songs already played", () => {
    const id = offered();
    expect(claim(sql, { id, answer: "add", choice: 0, option: 1 }, NOW)).toEqual({ do: "add", release: 12 });
    expect(claim(sql, { id, answer: "add", choice: 0, option: 1 }, NOW)).toMatchObject({ status: 409, error: "busy" });
    added(sql, id, 555, iso());
    // The same press again is fine; another version wasn't added, so it isn't said to be.
    expect(claim(sql, { id, answer: "add", choice: 0, option: 1 }, NOW)).toEqual({ do: "nothing", status: 200, undo: true });
    expect(claim(sql, { id, answer: "add", choice: 1 }, NOW)).toMatchObject({ status: 409 });
    expect(shelfState(sql, NOW)).toEqual({ count: 2, waiting: [] });
    putTracks(sql, [{ id: 12, tracks: LP.map((title) => ({ position: "", title, artists: [] })) }]);
    rematch(sql);
    expect(sql.exec("SELECT COUNT(*) AS n FROM play_records WHERE record_id = 12").toArray()[0].n).toBe(5);
    expect(addedSince(sql, iso(NOW - 1))).toEqual([12]);
  });

  it("undoes only the copy it added, for ten minutes, and offers it again", () => {
    const id = offered();
    claim(sql, { id, answer: "add", choice: 1 }, NOW);
    failed(sql, id);
    // A failure doesn't reorder them: the same press means the same record.
    expect(claim(sql, { id, answer: "add", choice: 1 }, NOW)).toEqual({ do: "add", release: 70 });
    added(sql, id, 555, iso());
    expect(claim(sql, { id, answer: "undo" }, NOW + UNDO_MS + 1)).toMatchObject({ status: 409 });
    expect(claim(sql, { id, answer: "undo" }, NOW + 1000)).toEqual({ do: "undo", release: 70, instance: 555 });
    undone(sql, id);
    const s = shelfState(sql, NOW);
    expect(s.count).toBe(1);
    // What he picked is now the first choice.
    expect(s.waiting).toMatchObject([{ title: "Best Of", evidence: "2 of the 5 songs so far fit it." }]);
    expect(sql.exec("SELECT * FROM shelf_records WHERE id = 70").toArray()).toEqual([]);
  });

  it("has nothing to undo when the record was already in Discogs", () => {
    const id = offered();
    claim(sql, { id, answer: "add", choice: 0 }, NOW);
    added(sql, id, null, iso());
    expect(claim(sql, { id, answer: "undo" }, NOW)).toMatchObject({ status: 409 });
  });

  it("goes back to waiting when Discogs fails, or when no outcome ever comes", () => {
    const id = offered();
    claim(sql, { id, answer: "add", choice: 0 }, NOW);
    expect(shelfState(sql, NOW).waiting).toEqual([]);
    failed(sql, id);
    expect(shelfState(sql, NOW).waiting).toHaveLength(1);
    claim(sql, { id, answer: "add", choice: 0 }, NOW);
    expect(tidy(sql, NOW + 60_000)).toBe(false);
    expect(tidy(sql, NOW + 3 * 60_000)).toBe(true);
    expect(shelfState(sql, NOW).waiting).toHaveLength(1);
  });

  it("closes the offer when he adds the record on Discogs himself", () => {
    offered();
    expect(tidy(sql, NOW)).toBe(false);
    putList(sql, [{ id: 1, master: 900, title: "Owned", artists: ["Someone Else"], year: 1990 }, { id: 99, master: 1, title: "Night Boats", artists: [ACT], year: 1984 }], iso());
    expect(tidy(sql, NOW)).toBe(true);
    expect(shelfState(sql, NOW).waiting).toEqual([]);
  });

  it("refuses choices it never offered, and more than a day's worth of adds", () => {
    const id = offered();
    for (const a of [{ choice: 2 }, { choice: 0, option: 2 }, { choice: 1, option: 0 }]) expect(claim(sql, { id, answer: "add", ...a }, NOW)).toMatchObject({ status: 400 });
    expect(claim(sql, { id: 99, answer: "add", choice: 0 }, NOW)).toMatchObject({ status: 409 });
    for (let i = 0; i < MAX_ADDS_A_DAY; i++) {
      expect(claim(sql, { id, answer: "add", choice: 0 }, NOW).do).toBe("add");
      failed(sql, id);
    }
    expect(claim(sql, { id, answer: "add", choice: 0 }, NOW)).toMatchObject({ status: 429 });
    expect(claim(sql, { id, answer: "add", choice: 0 }, NOW + 24 * 3600_000).do).toBe("add");
  });

  it("keeps a record added while the collection was being listed", () => {
    const id = offered();
    claim(sql, { id, answer: "add", choice: 0 }, NOW);
    added(sql, id, 5, iso());
    putList(sql, [{ id: 1, master: 900, title: "Owned", artists: ["Someone Else"], year: 1990 }], iso(), addedSince(sql, iso(NOW - 5000)));
    expect(shelfState(sql, NOW).count).toBe(2);
  });
});
