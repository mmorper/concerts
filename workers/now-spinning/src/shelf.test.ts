import { afterEach, describe, expect, it, vi } from "vitest";
import type { Send } from "./relay.js";
import { isPerson, listed, LIST_EVERY_MS, refreshShelf, trackList } from "./discogs.js";
import { SCHEMA } from "./play-log.js";
import { actKeys, followsOrder, matchPlays, matchSession, missingTracks, putList, putTracks, rematch, SHELF_SCHEMA, shelfStatus, songKeys, withRecords, type ListedRecord, type PlayToMatch, type ShelfRecord } from "./shelf.js";
import { fakeSql } from "./test-sql.js";

// Every act and record here is invented: the owner's real collection never goes in this repo.
const rec = (id: number, act: string, titles: string[]): ShelfRecord => ({
  id,
  tracks: titles.map((title) => ({ title, keys: songKeys(title), acts: actKeys(act) })),
});
const plays = (act: string, ...titles: string[]): PlayToMatch[] => titles.map((t, i) => ({ id: i + 1, artist: act, titles: [t] }));
const ids = (m: Map<number, number | null>) => [...m.values()];

const ALBUM = rec(10, "The Paper Lanterns", ["Harbor", "Slow Tide", "Copper Wire", "Night Bus"]);
const HITS = rec(20, "The Paper Lanterns", ["Harbor", "Weathervane", "Night Bus", "Matinee"]);

describe("the order of play", () => {
  it.each([
    [[0, 1, 2, 3], 1],
    [[0, 2, 5, 6], 1],
    [[5, 6, 7, 0, 1], 0.75],
    [[0, 3, 1], 0.5],
    [[7, 2, 5, 0], 1 / 3],
    [[0, 0, 1, null, 2], 1],
    [[0, 1], null],
  ])("%j follows the record's by %s", (places, by) => expect(followsOrder(places)).toBe(by));
});

describe("matchPlays", () => {
  it("settles a song on two records by the songs around it, later ones included", () => {
    expect(ids(matchPlays(plays("Paper Lanterns", "Harbor", "Weathervane", "Night Bus"), [ALBUM, HITS]))).toEqual([20, 20, 20]);
    expect(ids(matchPlays(plays("Paper Lanterns", "Harbor", "Slow Tide"), [ALBUM, HITS]))).toEqual([10, 10]);
  });

  it("leaves a tie blank rather than guess", () => {
    expect(ids(matchPlays(plays("Paper Lanterns", "Harbor", "Night Bus"), [ALBUM, HITS]))).toEqual([null, null]);
  });

  it("takes the listener's word for a song it learned from one of them", () => {
    const both = [{ ...ALBUM, titles: ["Copper"] }, { ...HITS, titles: ["Best Of"] }];
    const learned = (title: string, album: string) => plays("Paper Lanterns", title).map((p) => ({ ...p, learned: album }));
    expect(ids(matchPlays(learned("Harbor", "Copper"), both))).toEqual([10]);
    expect(ids(matchPlays(learned("Harbor", "Best Of"), both))).toEqual([20]);
    // Whatever played around it.
    expect(ids(matchPlays([...plays("Paper Lanterns", "Weathervane", "Matinee"), { ...learned("Harbor", "Copper")[0], id: 3 }], both))).toEqual([20, 20, 10]);
    // A record he no longer has, or one of that name without the song, settles nothing.
    expect(ids(matchPlays(learned("Harbor", "Gone"), both))).toEqual([null]);
    expect(ids(matchPlays(learned("Matinee", "Copper"), both))).toEqual([20]);
    // The act as that record prints it, which isn't the name on the shelf.
    expect(ids(matchPlays(learned("Harbor", "Copper").map((p) => ({ ...p, artist: "Lanterns Of Paper" })), both))).toEqual([10]);
    // Two of one name by different acts: the act decides, as ever.
    const other = { ...rec(50, "Some Other Band", ["Harbor"]), titles: ["Copper"] };
    expect(ids(matchPlays(learned("Harbor", "Copper"), [...both.slice(0, 1), other]))).toEqual([10]);
  });

  it("leaves a song on no record blank, and another act's song of the same name", () => {
    expect(ids(matchPlays(plays("Paper Lanterns", "Unheard Of"), [ALBUM]))).toEqual([null]);
    expect(ids(matchPlays(plays("Some Other Band", "Harbor", "Night Bus"), [ALBUM]))).toEqual([null, null]);
  });

  it("places a title spelled differently, only beside its record", () => {
    expect(ids(matchPlays(plays("Paper Lanterns", "Slow Tide", "Cooper Wire", "The Night Bus (Stay a While)"), [ALBUM]))).toEqual([10, 10, 10]);
    expect(ids(matchPlays(plays("Paper Lanterns", "Cooper Wire"), [ALBUM]))).toEqual([null]);
    // Too short to be a slip.
    expect(ids(matchPlays(plays("X", "Long Song", "Five"), [rec(1, "X", ["Long Song", "Fire"])]))).toEqual([1, null]);
  });

  it("keeps a misheard song by someone else out of the record around it", () => {
    const p = plays("Paper Lanterns", "Harbor", "Slow Tide", "Copper Wire");
    p[1] = { id: 2, artist: "A Stranger", titles: ["Something Else"] };
    expect(ids(matchPlays(p, [ALBUM]))).toEqual([10, null, 10]);
  });

  it("matches titles and acts in other scripts", () => {
    const r = rec(30, "Бумажные Фонари", ["Гавань", "Прилив (Ночь)", "Провод"]);
    expect(ids(matchPlays(plays("Бумажные Фонари", "Гавань"), [r]))).toEqual([30]);
    // The act in another script on the sleeve: three songs settle it, two don't.
    expect(ids(matchPlays(plays("Paper Lanterns", "Гавань", "Прилив", "Провод"), [r]))).toEqual([30, 30, 30]);
    expect(ids(matchPlays(plays("Paper Lanterns", "Гавань", "Прилив"), [r]))).toEqual([null, null]);
  });

  it("goes by the track's own act on a various-artists record", () => {
    const { tracks } = rec(40, "Paper Lanterns", ["Harbor"]);
    const compilation = { id: 40, tracks: [...tracks, ...rec(0, "A Stranger", ["Home"]).tracks] };
    expect(ids(matchPlays(plays("Paper Lanterns", "Harbor", "Home"), [compilation]))).toEqual([40, null]);
  });

  it("never gives a song to another act's record, even right beside it", () => {
    for (const title of ["Harbor", "Harbour"]) {
      const p = plays("Paper Lanterns", "Slow Tide", title);
      p[1].artist = "A Stranger";
      expect(ids(matchPlays(p, [ALBUM]))).toEqual([10, null]);
      // But an act Shazam names in another script for a clip joins the record it's on.
      p[1].artist = "纸灯笼";
      expect(ids(matchPlays(p, [ALBUM]))).toEqual([10, 10]);
    }
  });

  it("doesn't take Part 2 for Part 1", () => {
    expect(ids(matchPlays(plays("X", "Opening", "Lanterns Part 1"), [rec(1, "X", ["Opening", "Lanterns Part 2"])]))).toEqual([1, null]);
  });

  it("lets the record a play already has win a tie, but not against a better fit", () => {
    const p = plays("Paper Lanterns", "Harbor", "Night Bus").map((x) => ({ ...x, current: 10 }));
    expect(ids(matchPlays(p, [ALBUM, HITS]))).toEqual([10, 10]);
    expect(ids(matchPlays([...p, ...plays("Paper Lanterns", "Matinee").map((x) => ({ ...x, id: 3 }))], [ALBUM, HITS]))).toEqual([20, 20, 20]);
  });

  it("reads Discogs' names for namesakes", () => {
    expect(actKeys("Lanterns (2)")).toEqual(actKeys("Lanterns*"));
  });
});

const T = "2027-03-06T03:30:00.000Z";
const item = (id: number, title: string, artist = "The Paper Lanterns", master: number | null = null): ListedRecord => ({ id, master, title, artists: [artist], year: 1999 });
const tracks = (...titles: string[]) => titles.map((title, i) => ({ position: `A${i + 1}`, title, artists: [] as string[] }));

function db() {
  const sql = fakeSql();
  sql.exec(SCHEMA);
  sql.exec(SHELF_SCHEMA);
  let play = 0;
  const session = (startedAt: string, act: string, ...titles: string[]) => {
    sql.exec("INSERT INTO sessions (started_at, local_date, local_time) VALUES (?, '2027-03-05', '19:30')", startedAt);
    const s = Number(sql.exec("SELECT MAX(id) AS id FROM sessions").toArray()[0].id);
    for (const t of titles) {
      play++;
      sql.exec(
        `INSERT INTO plays (session_id, started_at, local_date, local_time, artist, title, shazam_artist, shazam_title, screen, nights, act_key, song_key)
         VALUES (?, ?, '2027-03-05', '19:30', ?, ?, ?, ?, 'none', 0, 'k', 'k')`,
        s,
        startedAt,
        act,
        t,
        act,
        t,
      );
    }
    return s;
  };
  const records = () => sql.exec("SELECT play_id, record_id FROM play_records ORDER BY play_id").toArray().map((r) => [r.play_id, r.record_id]);
  return { sql, session, records };
}

describe("the shelf's tables", () => {
  it("matches the latest session, and rewrites a play when a later song settles it", () => {
    const { sql, session, records } = db();
    putList(sql, [item(10, "Album"), item(20, "Hits")], T);
    putTracks(sql, [{ id: 10, tracks: tracks("Harbor", "Slow Tide") }, { id: 20, tracks: tracks("Harbor", "Weathervane") }]);
    session(T, "Paper Lanterns", "Harbor");
    matchSession(sql);
    expect(records()).toEqual([]);
    sql.exec("INSERT INTO plays (session_id, started_at, local_date, local_time, artist, title, shazam_artist, shazam_title, screen, nights, act_key, song_key) VALUES (1, ?, 'd', 't', 'Paper Lanterns', 'Weathervane', 'Paper Lanterns', 'Weathervane', 'none', 0, 'k', 'k')", T);
    matchSession(sql);
    expect(records()).toEqual([[1, 20], [2, 20]]);
  });

  it("counts two pressings of one album as one record", () => {
    const { sql, session, records } = db();
    putList(sql, [item(12, "Album", undefined, 7), item(11, "Album", undefined, 7)], T);
    putTracks(sql, [{ id: 11, tracks: tracks("Harbor") }, { id: 12, tracks: tracks("Harbor", "Bonus") }]);
    session(T, "Paper Lanterns", "Harbor", "Bonus");
    matchSession(sql);
    expect(records()).toEqual([[1, 11], [2, 11]]);
  });

  it("goes back over the whole log once every track list is in, a few sessions at a time", () => {
    const { sql, session, records } = db();
    session(T, "Paper Lanterns", "Harbor", "Slow Tide");
    session(T, "Paper Lanterns", "Slow Tide");
    expect(rematch(sql)).toBe(false); // nothing has changed
    putList(sql, [item(10, "Album"), item(20, "Hits")], T);
    putTracks(sql, [{ id: 10, tracks: tracks("Harbor", "Slow Tide") }]);
    expect(rematch(sql)).toBe(true);
    expect(records()).toEqual([]); // 20's list is still missing
    putTracks(sql, [{ id: 20, tracks: tracks("Weathervane") }]);
    expect(rematch(sql, 2)).toBe(true);
    expect(records()).toHaveLength(2);
    expect(rematch(sql, 2)).toBe(false);
    expect(records()).toEqual([[1, 10], [2, 10], [3, 10]]);
  });

  it("keeps a sold record on the plays from before it went, and off later ones", () => {
    const { sql, session, records } = db();
    putList(sql, [item(10, "Album"), item(20, "Other")], T);
    putTracks(sql, [{ id: 10, tracks: tracks("Harbor") }, { id: 20, tracks: tracks("Zither") }]);
    const before = session("2027-03-01T00:00:00.000Z", "Paper Lanterns", "Harbor");
    putList(sql, [item(20, "Other")], "2027-04-01T00:00:00.000Z");
    const after = session("2027-05-01T00:00:00.000Z", "Paper Lanterns", "Harbor");
    matchSession(sql, before);
    matchSession(sql, after);
    expect(records()).toEqual([[1, 10]]);
    expect(shelfStatus(sql).records).toBe(1);
  });

  it("keeps the record on earlier plays when it's swapped for another pressing", () => {
    const { sql, session, records } = db();
    putList(sql, [item(10, "Album"), item(20, "Other")], T);
    putTracks(sql, [{ id: 10, tracks: tracks("Harbor") }, { id: 20, tracks: tracks("Zither") }]);
    session(T, "Paper Lanterns", "Harbor");
    rematch(sql);
    putList(sql, [item(12, "Album"), item(20, "Other")], "2027-04-01T00:00:00.000Z");
    putTracks(sql, [{ id: 12, tracks: tracks("Harbor") }]);
    expect(rematch(sql)).toBe(false);
    expect(records()).toEqual([[1, 10]]);
  });

  it("reads a compilation's track credits back", () => {
    const { sql, session, records } = db();
    putList(sql, [item(10, "Sampler", "Various")], T);
    putTracks(sql, [{ id: 10, tracks: [{ position: "A1", title: "Harbor", artists: ["The Paper Lanterns"] }, { position: "A2", title: "Home", artists: ["A Stranger"] }] }]);
    session(T, "Paper Lanterns", "Harbor", "Home");
    matchSession(sql);
    expect(records()).toEqual([[1, 10]]);
  });

  it("refuses a list that has lost more than half the shelf", () => {
    const { sql } = db();
    const all = [1, 2, 3, 4].map((id) => item(id, `R${id}`));
    expect(putList(sql, all, T)).toBe(true);
    expect(putList(sql, [], "2027-04-01T00:00:00.000Z")).toBe(false);
    expect(putList(sql, all.slice(0, 1), "2027-04-01T00:00:00.000Z")).toBe(false);
    expect(shelfStatus(sql)).toEqual({ records: 4, listedAt: T, missing: 4 });
  });

  it("gives up on a track list Discogs can't give, so it can't hold up the rest", () => {
    const { sql } = db();
    putList(sql, [item(1, "R")], T);
    for (let i = 0; i < 5; i++) putTracks(sql, [{ id: 1, tracks: null }]);
    expect(missingTracks(sql, 10)).toEqual([]);
    expect(shelfStatus(sql).missing).toBe(0);
    putList(sql, [item(1, "R")], T); // the next list gives it another chance
    expect(shelfStatus(sql).missing).toBe(1);
  });

  it("names the record on exported plays, with nulls where there is none", () => {
    const { sql, session } = db();
    putList(sql, [item(10, "Album", "Lanterns (2)")], T);
    putTracks(sql, [{ id: 10, tracks: tracks("Harbor") }]);
    session(T, "Lanterns", "Harbor", "Nowhere");
    matchSession(sql);
    expect(withRecords(sql, sql.exec("SELECT id FROM plays ORDER BY id").toArray())).toEqual([
      { id: 1, record_id: 10, record_title: "Album", record_artist: "Lanterns" },
      { id: 2, record_id: null, record_title: null, record_artist: null },
    ]);
  });

  it("matches a session with more songs than one query can bind", () => {
    const { sql, session, records } = db();
    const titles = Array.from({ length: 240 }, (_, i) => `Song number ${i}`);
    putList(sql, [item(10, "Box")], T);
    putTracks(sql, [{ id: 10, tracks: tracks(...titles) }]);
    session(T, "Paper Lanterns", ...titles);
    const exec = sql.exec.bind(sql);
    sql.exec = (q, ...b) => {
      expect(b.length).toBeLessThanOrEqual(100);
      return exec(q, ...b);
    };
    matchSession(sql);
    expect(records()).toHaveLength(30); // live, only the latest plays
    matchSession(sql, 1);
    expect(records()).toHaveLength(240);
  });
});

describe("reading Discogs", () => {
  const basic = (id: number, format = "Vinyl") => ({ basic_information: { id, master_id: 0, title: `R${id}`, year: 0, artists: [{ name: "The Paper Lanterns" }], formats: [{ name: format }] } });

  it("takes vinyl only", () => {
    expect(listed(basic(1))).toEqual({ id: 1, master: null, title: "R1", artists: ["The Paper Lanterns"], year: null, artistId: null, cover: null });
    expect(listed(basic(1, "CD"))).toBeNull();
    expect(listed({})).toBeNull();
  });

  it("takes the sleeve's picture and the artist's id, https only", () => {
    const [plain, secure] = ["http://i/1.jpg", "https://i/1.jpg"].map((cover_image) => {
      const { basic_information: b } = basic(1);
      return listed({ basic_information: { ...b, cover_image, artists: [{ name: "The Paper Lanterns", id: 7 }] } });
    });
    expect(plain).toMatchObject({ artistId: 7, cover: null });
    expect(secure).toMatchObject({ cover: "https://i/1.jpg" });
  });

  it("tells a person from a band", () => {
    expect(isPerson({ realname: "Ada Marie Quill" })).toBe(true);
    expect(isPerson({ groups: [{ name: "The Ferns" }] })).toBe(true);
    expect(isPerson({ realname: "Fern Ltd", members: [{ name: "Ada Quill" }] })).toBe(false);
    expect(isPerson({})).toBe(false);
  });

  it("asks who's a person once there's nothing else to do, and only then", async () => {
    const page = (p: string) => (p === "/artists/7" ? { realname: "Ada Quill" } : p === "/artists/8" ? 404 : { tracklist: [] });
    const idle = setup(page, { listedAt: T }, [], [7, 8]);
    await idle.run("t");
    expect(idle.sent["/shelf/artists"]).toEqual({ artists: [{ id: 7, person: true }, { id: 8, person: null }] });
    const busy = setup(page, { listedAt: T }, [1], [7]);
    await busy.run("t");
    expect(busy.asked).toEqual(["/releases/1"]);
  });

  it("flattens a medley and drops headings", () => {
    expect(
      trackList({ tracklist: [{ type_: "heading", title: "Side one" }, { type_: "index", position: "A1", title: "Suite", sub_tracks: [{ type_: "track", position: "A1a", title: "Part", artists: [{ name: "Guest" }] }] }] }),
    ).toEqual([{ position: "A1", title: "Suite", artists: [] }, { position: "A1a", title: "Part", artists: ["Guest"] }]);
  });

  function setup(answers: (path: string) => unknown, status: { listedAt: string | null; listTriedAt?: string; relay?: boolean }, missing: number[] = [], artists: number[] = []) {
    const asked: string[] = [];
    const sent: Record<string, unknown> = {};
    const send: Send = async ({ method, path, auth }) => {
      expect([method, auth]).toEqual(["GET", expect.stringMatching(/^Discogs token=./)]);
      asked.push(path);
      const a = answers(path);
      if (a === "offline" || a === "lost") return a;
      return typeof a === "number" ? { status: a, body: "<html>" } : { status: 200, body: JSON.stringify(a) };
    };
    const room = async (path: string, body?: unknown) => {
      if (path === "/shelf") return { records: 0, missing: 0, relay: true, ...status };
      if (path.startsWith("/shelf/missing")) return missing;
      if (path.startsWith("/shelf/artists?")) return artists;
      sent[path] = body;
      return { ok: true };
    };
    return { asked, sent, run: (token?: string) => refreshShelf(token, room, send, false, Date.parse(T), async () => {}) };
  }

  it("does nothing without a token", async () => {
    const s = setup(() => 500, { listedAt: null }, [1]);
    await s.run(undefined);
    expect(s.asked).toEqual([]);
    expect(s.sent).toEqual({});
  });

  it("reads every page of the list when it's four hours old, and not before", async () => {
    const answers = (p: string) =>
      p === "/oauth/identity" ? { username: "some one" } : { pagination: { pages: 2, items: 4 }, releases: [basic(p.endsWith("page=2") ? 2 : 1), basic(9, "CD")] };
    const old = setup(answers, { listedAt: new Date(Date.parse(T) - LIST_EVERY_MS).toISOString() });
    await old.run("t");
    expect(old.asked).toHaveLength(3);
    expect(old.asked[1]).toContain("/users/some%20one/collection/folders/0/");
    expect((old.sent["/shelf/list"] as { records: ListedRecord[] }).records.map((r) => r.id)).toEqual([1, 2]);
    // A list that failed isn't tried again every minute.
    const failing = setup(answers, { listedAt: null, listTriedAt: new Date(Date.parse(T) - 60_000).toISOString() });
    await failing.run("t");
    expect(failing.asked).toEqual([]);
    const fresh = setup(answers, { listedAt: new Date(Date.parse(T) - LIST_EVERY_MS + 1000).toISOString() });
    await fresh.run("t");
    expect(fresh.asked).toEqual([]);
  });

  it("keeps the track lists it got when Discogs says to slow down, and logs no title or token", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup((p) => (p === "/releases/1" ? { tracklist: [{ type_: "track", position: "A1", title: "Harbor" }] } : p === "/releases/2" ? 404 : 429), { listedAt: T }, [1, 2, 3, 4]);
    await s.run("secret-token");
    expect(s.asked).toHaveLength(3);
    expect(s.sent["/shelf/tracks"]).toEqual([{ id: 1, tracks: [{ position: "A1", title: "Harbor", artists: [] }] }, { id: 2, tracks: null }]);
    expect(log.mock.calls).toEqual([["now-spinning: shelf refresh stopped (Discogs answered 429)"]]);
    log.mockRestore();
  });

  it("waits, without counting it as a try, while the Pi isn't connected", async () => {
    const s = setup(() => 500, { listedAt: null, relay: false }, [1]);
    await s.run("t");
    expect([s.asked, s.sent]).toEqual([[], { "/shelf/rematch": {} }]);
  });

  it("keeps the covers and the guess as they were when the Pi drops off", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = async (answers: Record<string, unknown>, says: "offline" | "lost" | number) => {
      const sent: Record<string, unknown> = {};
      const room = async (path: string, body?: unknown) => {
        if (path === "/shelf") return { listedAt: T, relay: true };
        if (path.startsWith("/shelf/missing")) return [];
        if (body === undefined) return answers[path] ?? null;
        sent[path] = body;
        return { more: false };
      };
      await refreshShelf("t", room, async () => (typeof says === "number" ? { status: says, body: "" } : says), true, Date.parse(T), async () => {});
      return sent;
    };
    const stale = { "/shelf/stale": { id: 1, paths: ["/releases/1"] } };
    expect((await run(stale, "offline"))["/shelf/covers"]).toBeUndefined();
    // An answer that never comes, with the Pi still there, moves on: other offers have covers too.
    expect((await run(stale, "lost"))["/shelf/covers"]).toEqual({ id: 1, covers: [null] });
    expect((await run(stale, 404))["/shelf/covers"]).toEqual({ id: 1, covers: [null] });
    const want = { "/shelf/wanted": { artist: "The Paper Lanterns", songs: [{ title: "Harbor", keys: ["harbor"] }], owned: [], skip: [] } };
    expect((await run(want, "offline"))["/shelf/guess"]).toMatchObject({ guess: "unasked" });
    expect((await run(want, 500))["/shelf/guess"]).toMatchObject({ guess: "failed" });
    log.mockRestore();
  });

  it("holds nothing against a release when the Pi drops off midway", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup((p) => (p === "/releases/1" ? { tracklist: [] } : "offline"), { listedAt: T }, [1, 2, 3]);
    await s.run("t");
    expect(s.asked).toHaveLength(2);
    expect(s.sent["/shelf/tracks"]).toEqual([{ id: 1, tracks: [] }]);
    log.mockRestore();
  });

  it("moves past one release that fails, and stops at a second", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup((p) => (["/releases/1", "/releases/3"].includes(p) ? 500 : { tracklist: [] }), { listedAt: T }, [1, 2, 3, 4]);
    await s.run("t");
    expect(s.sent["/shelf/tracks"]).toEqual([{ id: 1, tracks: null }, { id: 2, tracks: [] }, { id: 3, tracks: null }]);
    expect(s.sent["/shelf/rematch"]).toBeDefined();
    log.mockRestore();
  });

  it("never passes on an incomplete list", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const pagination of [undefined, { pages: 1, items: 3 }]) {
      const s = setup((p) => (p === "/oauth/identity" ? { username: "u" } : { pagination, releases: [basic(1)] }), { listedAt: null });
      await s.run("t");
      expect(s.sent["/shelf/list"]).toBeUndefined();
    }
    log.mockRestore();
  });
});
