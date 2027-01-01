/**
 * The Worker end to end: auth, validation, the lookup and the room, with the Durable Object run
 * in memory and the site's data files served from the frozen fixture. WebSocket upgrades need the
 * Workers runtime and are checked after deploy (#693, #694), not here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, refresh, resetManifestCache, type Env } from "./index.js";
import { fromResponse, Relay } from "./relay.js";
import { NowSpinningRoom } from "./room.js";
import { FIXTURE_DIR } from "./test-loader.js";
import { fakeSql } from "./test-sql.js";

const INGEST = "a".repeat(64);
const DISPLAY = "b".repeat(64);
const EXPORT = "c".repeat(64);
const DATA = "https://concerts.morperhaus.org/data";

class FakeStorage {
  map = new Map<string, unknown>();
  alarm: number | null = null;
  sql = fakeSql();
  transactionSync<T>(fn: () => T): T {
    return fn();
  }
  async get<T>(k: string): Promise<T | undefined> {
    return this.map.has(k) ? structuredClone(this.map.get(k) as T) : undefined;
  }
  async put(entries: Record<string, unknown> | string, value?: unknown): Promise<void> {
    if (typeof entries === "string") entries = { [entries]: value };
    for (const [k, v] of Object.entries(entries)) this.map.set(k, structuredClone(v));
  }
  async setAlarm(t: number): Promise<void> {
    this.alarm = t;
  }
  async deleteAlarm(): Promise<void> {
    this.alarm = null;
  }
}

/** The runtime's class, as far as these tests need it. */
class FakePair {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
}

function makeEnv(overrides: Partial<Env> = {}) {
  const storage = new FakeStorage();
  const autoResponse: { pair: FakePair | null } = { pair: null };
  const sockets: { ws: WebSocket; tags: string[] }[] = [];
  const ctx = {
    storage,
    getWebSockets: (tag?: string) => sockets.filter((s) => !tag || s.tags.includes(tag)).map((s) => s.ws),
    getTags: (ws: WebSocket) => sockets.find((s) => s.ws === ws)?.tags ?? [],
    acceptWebSocket: (ws: WebSocket, tags: string[] = []) => void sockets.push({ ws, tags }),
    setWebSocketAutoResponse: (pair: FakePair) => (autoResponse.pair = pair),
  } as unknown as DurableObjectState;
  const roomObj = new NowSpinningRoom(ctx, {
    DISPLAY_TZ: "America/Los_Angeles",
    NOW_SPINNING_INGEST_TOKEN: INGEST,
    NOW_SPINNING_DISPLAY_TOKEN: DISPLAY,
    NOW_SPINNING_EXPORT_TOKEN: EXPORT,
    ...overrides,
  });
  const ns = {
    idFromName: () => "living-room",
    get: () => ({ fetch: (url: string, init?: RequestInit) => roomObj.fetch(new Request(url, init)) }),
  } as unknown as DurableObjectNamespace;
  const env: Env = {
    NOW_SPINNING_ROOM: ns,
    NOW_SPINNING_INGEST_TOKEN: INGEST,
    NOW_SPINNING_DISPLAY_TOKEN: DISPLAY,
    NOW_SPINNING_EXPORT_TOKEN: EXPORT,
    DATA_BASE_URL: DATA,
    DISPLAY_TZ: "America/Los_Angeles",
    ...overrides,
  };
  /** The Pi, connected: it asks the test's Discogs (the stubbed fetch) for what the room sends it. */
  const heardByPi: string[] = [];
  const pi = {
    readyState: 1,
    send: (text: string) => {
      heardByPi.push(text);
      const { id, method, path, auth } = JSON.parse(text) as Record<string, string>;
      void fetch(`https://api.discogs.com${path}`, { method, headers: { Authorization: auth } })
        .then(async (r) => `${JSON.stringify({ id, status: r.status })}\n${await r.text()}`, () => `${JSON.stringify({ id, status: 0 })}\n`)
        .then((answer) => roomObj.webSocketMessage(pi as unknown as WebSocket, answer));
    },
  };
  sockets.push({ ws: pi as unknown as WebSocket, tags: ["relay"] });
  return { env, storage, ctx, roomObj, autoResponse, sockets, pi, heardByPi };
}

const req = (path: string, init: RequestInit & { token?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("Authorization", `Bearer ${init.token}`);
  return new Request(`https://concerts.morperhaus.org${path}`, { ...init, headers });
};
const post = (body: unknown, token = INGEST) =>
  req("/api/now-spinning", { method: "POST", token, body: typeof body === "string" ? body : JSON.stringify(body) });

beforeEach(() => {
  vi.stubGlobal("WebSocketRequestResponsePair", FakePair);
  resetManifestCache();
  // The site: fixture files by path, and (like the real site) its HTML page with 200 for anything else.
  vi.stubGlobal("fetch", async (url: string) => {
    const path = String(url).replace(`${DATA}/now-spinning/`, "");
    try {
      return new Response(readFileSync(join(FIXTURE_DIR, path), "utf-8"), { status: 200 });
    } catch {
      return new Response("<!DOCTYPE html><html></html>", { status: 200 });
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("auth", () => {
  it("answers 503 to everything while a secret is unset (a safe first deploy)", async () => {
    for (const overrides of [{ NOW_SPINNING_INGEST_TOKEN: undefined }, { NOW_SPINNING_DISPLAY_TOKEN: "" }]) {
      const { env } = makeEnv(overrides);
      expect((await handle(post({ event: "alive" }), env)).status).toBe(503);
      expect((await handle(req("/api/now-spinning", { token: DISPLAY }), env)).status).toBe(503);
    }
  });

  it("answers 503 when the two tokens are the same, so a display can never write", async () => {
    const { env } = makeEnv({ NOW_SPINNING_DISPLAY_TOKEN: INGEST });
    expect((await handle(post({ event: "alive" }), env)).status).toBe(503);
  });

  it("refuses a write without the ingest token, or with the display token", async () => {
    const { env } = makeEnv();
    expect((await handle(req("/api/now-spinning", { method: "POST", body: "{}" }), env)).status).toBe(401);
    expect((await handle(post({ event: "alive" }, DISPLAY), env)).status).toBe(401);
  });

  it.each(["/api/now-spinning", "/api/now-spinning/health", "/api/now-spinning/ws"])(
    "refuses to read %s without the display token, or with the ingest token",
    async (path) => {
      const { env } = makeEnv();
      expect((await handle(req(path), env)).status).toBe(401);
      expect((await handle(req(path, { token: INGEST }), env)).status).toBe(401);
    },
  );

  it("accepts the display token as a WebSocket subprotocol", async () => {
    const { env } = makeEnv();
    const r = await handle(req("/api/now-spinning/ws", { headers: { "Sec-WebSocket-Protocol": `now-spinning.v1, ${DISPLAY}` } }), env);
    expect(r.status).toBe(426); // authorised; refused only because this isn't a real upgrade
  });

  it("never caches an answer", async () => {
    const { env } = makeEnv();
    expect((await handle(req("/api/now-spinning", { token: DISPLAY }), env)).headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("ingest", () => {
  it("rejects bad bodies", async () => {
    const { env } = makeEnv();
    expect((await handle(post("not json"), env)).status).toBe(400);
    expect((await handle(post({ event: "dance" }), env)).status).toBe(400);
    expect((await handle(post({ event: "track", artist: "Devo" }), env)).status).toBe(400);
    expect((await handle(post({ event: "status", recognizer: "great" }), env)).status).toBe(400);
    expect((await handle(post({ event: "track", artist: "x".repeat(3000), title: "y" }), env)).status).toBe(413);
    // 2 KB is bytes: 1,100 "é" are 1,100 characters but 2,200 bytes.
    expect((await handle(post({ event: "track", artist: "é".repeat(1100), title: "y" }), env)).status).toBe(413);
  });

  it("looks a track up and stores the answer", async () => {
    const { env } = makeEnv();
    const r = await handle(post({ event: "track", artist: "Depeche Mode", title: "Everything Counts (Remastered 2006)" }), env);
    expect(r.status).toBe(200);
    const state = (await r.json()) as { kind: string; now: string; track: { screen: string; title: string } };
    expect(state).toMatchObject({ kind: "track", track: { screen: "heard", title: "Everything Counts" } });
    expect(state.now).toBeTruthy();

    const read = (await (await handle(req("/api/now-spinning", { token: DISPLAY }), env)).json()) as { track: { title: string } };
    expect(read.track.title).toBe("Everything Counts");
  });

  it("uses the two names from its secrets, and reads correctly without them", async () => {
    const song = { event: "track", artist: "Depeche Mode", title: "Everything Counts (Remastered 2006)" };
    type S = { track: { headline: string; lines: string[] } };
    const named = makeEnv({ NOW_SPINNING_NAME_ME: "Him", NOW_SPINNING_NAME_WIFE: "Her" }).env;
    const withNames = (await (await handle(post(song), named)).json()) as S;
    expect(withNames.track.headline).toBe("We've heard this one live 5 times.");
    expect(withNames.track.lines[0]).toBe("1 together, 3 just Him, 1 just Her.");
    const without = (await (await handle(post(song), makeEnv().env)).json()) as S;
    expect(without.track.lines[0]).toBe("1 together, 4 just one of us.");
  });

  it("says the archive isn't answering, never 'not in the archive', when the index is missing", async () => {
    vi.stubGlobal("fetch", async () => new Response("<!DOCTYPE html>", { status: 200 }));
    const { env } = makeEnv();
    const state = (await (await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env)).json()) as {
      track: { screen: string };
    };
    expect(state.track.screen).toBe("unknown");
  });

  it("still produces a state, 'unknown', when the lookup throws", async () => {
    // An act file that passes every shape check, then breaks the lookup partway through.
    vi.stubGlobal("fetch", async (url: string) => {
      const path = String(url).replace(`${DATA}/now-spinning/`, "");
      if (path.startsWith("acts/")) return new Response('{"slug":"depeche-mode","nights":[],"songs":[null]}', { status: 200 });
      return new Response(readFileSync(join(FIXTURE_DIR, path), "utf-8"), { status: 200 });
    });
    const { env } = makeEnv();
    const r = await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { track: { screen: string } }).track.screen).toBe("unknown");
  });

  it("holds exactly three keys however many songs arrive; the songs go to the play log", async () => {
    const { env, storage } = makeEnv();
    for (let i = 0; i < 100; i++) await handle(post({ event: "track", artist: "Depeche Mode", title: `Song ${i}`, shazamId: String(i) }), env);
    expect([...storage.map.keys()].sort()).toEqual(["listener", "log", "state"]);
    expect(JSON.stringify([...storage.map.values()])).not.toContain("Song 98");
    expect(storage.sql.exec("SELECT COUNT(*) AS n FROM plays").toArray()[0].n).toBe(100);
  });

  it("reports health with no song data", async () => {
    const { env } = makeEnv();
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    await handle(post({ event: "status", recognizer: "ok", receiver: "ok", appleTv: "unreachable", version: "0.1.0" }), env);
    const h = (await (await handle(req("/api/now-spinning/health", { token: DISPLAY }), env)).json()) as Record<string, unknown>;
    expect(h).toMatchObject({ online: true, recognizer: "ok", receiver: "ok", appleTv: "unreachable", version: "0.1.0" });
    expect(JSON.stringify(h)).not.toContain("Silence");
    expect(JSON.stringify(h)).not.toContain("Depeche");
    expect(h.log).toMatchObject({ playsThisMonth: 1 });
    expect((h.log as { lastPlayDate: string }).lastPlayDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("gives this month's totals with no token, and no time of day", async () => {
    const { env } = makeEnv();
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    const r = await handle(req("/api/now-spinning/month"), env);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("public, max-age=120");
    const m = (await r.json()) as Record<string, unknown>;
    expect(Object.keys(m).sort()).toEqual(["daily", "days", "heardLive", "minutes", "month", "plays", "topAlbums", "topArtists", "topSongs"]);
    expect(m).toMatchObject({ plays: 1, days: 1 });
    expect(m.month).toMatch(/^\d{4}-\d{2}$/);
    expect(m.topSongs).toEqual([{ title: "Enjoy the Silence", artist: "Depeche Mode", plays: 1 }]);
    expect(JSON.stringify(m)).not.toMatch(/\d\d:\d\d/);
  });

  it("accepts recognizer \"off\" from a listener without song recognition (Phase 4a)", async () => {
    const { env } = makeEnv();
    const r = await handle(post({ event: "status", recognizer: "off", receiver: "ok", appleTv: "ok", version: "pi-0.4.0" }), env);
    expect(r.status).toBe(200);
    const h = (await (await handle(req("/api/now-spinning/health", { token: DISPLAY }), env)).json()) as Record<string, unknown>;
    expect(h).toMatchObject({ recognizer: "off" });
  });

  it("sets the alarm, and the alarm sends the room idle", async () => {
    const { env, storage, roomObj } = makeEnv();
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    expect(storage.alarm).toBeGreaterThan(Date.now());
    vi.useFakeTimers({ now: Date.now() + 3 * 60_000 + 1 });
    await roomObj.alarm();
    vi.useRealTimers();
    const state = (await (await handle(req("/api/now-spinning", { token: DISPLAY }), env)).json()) as { kind: string };
    expect(state.kind).toBe("idle");
  });
});

describe("the shelf", () => {
  const tracklist = [{ type_: "track", position: "A1", title: "Enjoy the Silence" }];
  const item = { basic_information: { id: 5, master_id: 0, title: "An Invented Record", artists: [{ name: "Depeche Mode" }], formats: [{ name: "Vinyl" }] } };
  const exported = async (env: Env) => {
    const year = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric" }).format(Date.now());
    return ((await (await handle(req(`/api/now-spinning/plays?year=${year}`, { token: EXPORT }), env)).json()) as { plays: Record<string, unknown>[] }).plays;
  };

  it("fills from Discogs on the schedule, and names the record on plays before and after", async () => {
    const { env } = makeEnv({ DISCOGS_TOKEN: "t" });
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence", shazamId: "1" }), env);
    expect((await exported(env))[0].record_id).toBeNull();
    const site = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith("https://api.discogs.com")) return site(url, init);
      return Response.json(url.includes("/oauth/") ? { username: "u" } : url.includes("/releases/5") ? { tracklist } : { pagination: { pages: 1, items: 1 }, releases: [item] });
    });
    await refresh(env, async () => {}); // the list
    await refresh(env, async () => {}); // the track lists
    await handle(post({ event: "stopped" }), env);
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence", shazamId: "1" }), env);
    expect((await exported(env)).map((p) => p.record_title)).toEqual(["An Invented Record", "An Invented Record"]);
    // And on the screen, kept up when Shazam misses the next song.
    const shown = async () => (await handle(req("/api/now-spinning", { token: DISPLAY }), env)).json();
    expect(await shown()).toMatchObject({ kind: "track", track: { title: "Enjoy the Silence", album: { title: "An Invented Record" } } });
    await handle(post({ event: "gap" }), env);
    await handle(post({ event: "unmatched" }), env);
    expect(await shown()).toMatchObject({ kind: "track", track: { title: "Unknown song", artist: "Depeche Mode", album: { title: "An Invented Record" } } });
    const h = (await (await handle(req("/api/now-spinning/health", { token: DISPLAY }), env)).json()) as { shelf: unknown };
    expect(h.shelf).toMatchObject({ records: 1, missing: 0 });
  });

  it("gives the Pi a release's songs, and nobody else", async () => {
    const { env } = makeEnv({ DISCOGS_TOKEN: "t" });
    const site = globalThis.fetch;
    const page = { title: "An Invented Record", artists: [{ name: "Depeche Mode" }], tracklist, lowest_price: 5 };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      !url.startsWith("https://api.discogs.com") ? site(url, init) : url.endsWith("/releases/5") ? Response.json(page) : new Response("{}", { status: url.endsWith("/releases/6") ? 404 : 500 }),
    );
    const get = (id: string, token = INGEST, e = env) => handle(req(`/api/now-spinning/release/${id}`, { token }), e);
    const { lowest_price: _, ...songs } = page;
    expect(await (await get("5")).json()).toEqual(songs);
    expect((await get("6")).status).toBe(404);
    expect((await get("7")).status).toBe(502);
    for (const id of ["", "0", "5x", "../users/u"]) expect((await get(id)).status, id).toBeGreaterThanOrEqual(400);
    for (const token of [DISPLAY, EXPORT]) expect((await get("5", token)).status).toBe(401);
    expect((await get("5", INGEST, makeEnv().env)).status).toBe(503);
  });

  it("can't be read or written from outside", async () => {
    const { env } = makeEnv();
    for (const token of [INGEST, DISPLAY, EXPORT]) {
      for (const path of ["/shelf", "/shelf/missing", "/shelf/list", "/shelf/tracks", "/shelf/rematch", "/shelf/wanted", "/shelf/claim", "/shelf/added", "/shelf/artists", "/shelf/library"]) {
        expect((await handle(req(`/api/now-spinning${path}`, { token }), env)).status).toBeGreaterThanOrEqual(400);
        expect((await handle(req(`/api/now-spinning${path}`, { method: "POST", token, body: "[]" }), env)).status).toBe(405);
      }
    }
  });

  it("gives a display the whole library, with the shows from the site, and nobody else", async () => {
    const { env } = makeEnv({ DISCOGS_TOKEN: "t" });
    const site = globalThis.fetch;
    const concerts = [{ date: "2001-02-03", headliner: "Depeche Mode", openers: [], venue: "An Invented Hall", city: "Los Angeles", attendedBy: "both" }];
    const cover_image = "https://i.discogs.com/5.jpg";
    const sleeved = { basic_information: { ...item.basic_information, cover_image, artists: [{ name: "Depeche Mode", id: 7 }] } };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === `${DATA}/concerts.json`) return Response.json({ concerts });
      if (!url.startsWith("https://api.discogs.com")) return site(url, init);
      return Response.json(url.includes("/oauth/") ? { username: "u" } : url.includes("/releases/5") ? { tracklist } : url.includes("/artists/7") ? { members: [{}] } : { pagination: { pages: 1, items: 1 }, releases: [sleeved] });
    });
    for (let i = 0; i < 3; i++) await refresh(env, async () => {}); // the list, the track lists, the artists
    const res = await handle(req("/api/now-spinning/library", { token: DISPLAY }), env);
    expect(await res.json()).toEqual({
      records: [
        {
          id: 5, songs: ["Enjoy the Silence"], title: "An Invented Record", artist: "Depeche Mode", letter: "D", hue: expect.any(Number), coverUrl: cover_image,
          live: { headline: "We've seen them once", nights: [{ dateLabel: "Feb 3, 2001", text: "An Invented Hall, Los Angeles" }], moreNights: 0 },
        },
      ],
      picks: [{ id: 5, reason: expect.any(String) }],
    });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    for (const token of [INGEST, EXPORT, undefined]) expect((await handle(req("/api/now-spinning/library", { token }), env)).status).toBe(401);
  });

  it("gives an empty library until Discogs is set up", async () => {
    const { env } = makeEnv();
    expect(await (await handle(req("/api/now-spinning/library", { token: DISPLAY }), env)).json()).toEqual({ records: [], picks: [] });
  });

  it("still logs and exports plays when its tables are broken", async () => {
    const { env, storage } = makeEnv();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    storage.sql.exec("DROP TABLE play_records");
    const r = await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    expect(((await r.json()) as { kind: string }).kind).toBe("track");
    expect(await exported(env)).toHaveLength(1);
    log.mockRestore();
  });
});

describe("the relay to Discogs through the Pi", () => {
  const upgrade = (token?: string) => req("/api/now-spinning/relay", { token, headers: { Upgrade: "websocket" } });

  it("opens only for the Pi's token", async () => {
    const { env } = makeEnv();
    for (const token of [undefined, DISPLAY, EXPORT, "x"]) expect((await handle(upgrade(token), env)).status).toBe(401);
    expect((await handle(req("/api/now-spinning/relay", { token: INGEST }), env)).status).toBe(426);
    expect((await handle(req("/api/now-spinning/relay", { method: "POST", token: INGEST, body: "{}" }), env)).status).toBe(405);
  });

  const ask = { method: "GET", path: "/x", auth: "a", timeoutMs: 50 } as const;
  const relayed = async (roomObj: NowSpinningRoom) => fromResponse(await roomObj.fetch(new Request("https://room/relay", { method: "POST", body: JSON.stringify(ask) })));

  it("passes on what Discogs said, and tells no answer from never asked", async () => {
    const { roomObj, pi } = makeEnv();
    const answer = (make: (id: string) => string) => (pi.send = (text) => void roomObj.webSocketMessage(pi as unknown as WebSocket, make((JSON.parse(text) as { id: string }).id)));
    answer((id) => `{"id":"${id}","status":404}\nline one\nline two`);
    expect(await relayed(roomObj)).toEqual({ status: 404, body: "line one\nline two" });
    answer((id) => `{"id":"${id}","status":204}\n`);
    expect(await relayed(roomObj)).toEqual({ status: 204, body: "" });
    answer((id) => `{"id":"${id}","status":0}\n`);
    expect(await relayed(roomObj)).toBe("lost");
    pi.send = () => {
      throw new Error("closed");
    };
    expect(await relayed(roomObj)).toBe("offline");
    pi.readyState = 3;
    expect(await relayed(roomObj)).toBe("offline");
  });

  it("gives up on an answer that never comes, and ignores nonsense and late ones", async () => {
    vi.useFakeTimers();
    try {
      const { roomObj, pi } = makeEnv();
      let id = "";
      pi.send = (text) => void (id = (JSON.parse(text) as { id: string }).id);
      const waiting = relayed(roomObj);
      await vi.advanceTimersByTimeAsync(10);
      const say = (data: string) => roomObj.webSocketMessage(pi as unknown as WebSocket, data);
      for (const junk of ["", "ping", "null\n", "{\n", '{"id":"other","status":200}\nx']) await say(junk);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await waiting).toBe("lost");
      await say(`{"id":"${id}","status":200}\nlate`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the newest connection, and lets go of the last one", async () => {
    const { ctx, sockets } = makeEnv();
    sockets.length = 0;
    const relay = new Relay(ctx);
    const socket = () => {
      const ws = { readyState: 1, asked: 0, send: () => void ws.asked++, close: () => void (ws.readyState = 2) };
      return ws;
    };
    const [first, second] = [socket(), socket()];
    const ws = (s: unknown) => s as WebSocket;
    expect(relay.online).toBe(false);
    relay.accept(ws(first));
    expect([relay.online, relay.owns(ws(first))]).toEqual([true, true]);
    const [read, write] = [relay.send(ask), relay.send({ ...ask, method: "POST" })];
    relay.accept(ws(second));
    const current = relay.send(ask);
    let settled = false;
    void current.then(() => (settled = true));
    expect([first.asked, second.asked, first.readyState]).toEqual([2, 1, 2]);
    // The old one's requests are over at once, and only the write may have happened. The new one's isn't.
    relay.closed(ws(first));
    expect(await Promise.all([read, write])).toEqual(["offline", "lost"]);
    expect(settled).toBe(false);
    relay.closed(ws(second));
    expect(await current).toBe("offline");
  });

  it("never listens to a display", async () => {
    const { roomObj, sockets, pi } = makeEnv();
    const display = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    sockets.push({ ws: display, tags: [] });
    pi.send = (text) => {
      const { id } = JSON.parse(text) as { id: string };
      void roomObj.webSocketMessage(display, `{"id":"${id}","status":200}\nforged`);
      void roomObj.webSocketMessage(pi as unknown as WebSocket, `{"id":"${id}","status":200}\nreal`);
    };
    expect(await relayed(roomObj)).toEqual({ status: 200, body: "real" });
  });
});

describe("adding a record from the TV", () => {
  const SHELF = "e".repeat(64);
  const songs = ["Enjoy the Silence", "Policy of Truth", "World in My Eyes", "Halo", "Clean"];
  const tracklist = songs.map((title) => ({ type_: "track", position: "", title }));
  const mine = { basic_information: { id: 5, master_id: 0, title: "An Invented Record", artists: [{ name: "Nobody" }], formats: [{ name: "Vinyl" }] } };
  const say = (body: unknown, token = SHELF) => req("/api/now-spinning/shelf/answer", { method: "POST", token, body: JSON.stringify(body) });
  type State = { shelf?: { count: number; now?: number; waiting: { id: number; title: string }[] } };

  /** An invented Discogs that keeps what it's told, and five songs played from a record he lacks. */
  async function played(overrides: Partial<Env> = {}) {
    const { env, storage, roomObj, pi, heardByPi } = makeEnv({ DISCOGS_TOKEN: "t", NOW_SPINNING_SHELF_TOKEN: SHELF, ...overrides });
    const site = globalThis.fetch;
    const discogs = { instances: [] as number[], writes: [] as string[], fail: 0, drop: false };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith("https://api.discogs.com")) return site(url, init);
      const { pathname: p } = new URL(url);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        discogs.writes.push(`${method} ${p}`);
        if (discogs.fail) return new Response("{}", { status: discogs.fail });
        if (method === "DELETE") return ((discogs.instances = []), new Response(null, { status: 204 }));
        discogs.instances = [777];
        if (discogs.drop) throw new Error("timed out");
        return Response.json({ instance_id: 777 }, { status: 201 });
      }
      if (p === "/oauth/identity") return Response.json({ username: "u" });
      if (p === "/users/u/collection/releases/42") return Response.json({ releases: discogs.instances.map((instance_id) => ({ instance_id })) });
      if (p.startsWith("/users/")) return Response.json({ pagination: { pages: 1, items: 1 }, releases: [mine] });
      if (p === "/database/search") return Response.json({ results: [{ id: 42, master_id: 0, title: "Depeche Mode - Invented Album", format: ["Vinyl", "LP"], community: { have: 10 } }] });
      return Response.json(p === "/releases/42" ? { title: "Invented Album", artists: [{ name: "Depeche Mode" }], year: 1990, tracklist } : { tracklist: [] });
    });
    for (const [i, title] of songs.entries()) await handle(post({ event: "track", artist: "Depeche Mode", title, shazamId: String(i) }), env);
    for (let i = 0; i < 3; i++) await refresh(env, async () => {}); // the list, the track lists, the guess
    const state = async () => (await (await handle(req("/api/now-spinning", { token: DISPLAY }), env)).json()) as State;
    return { env, storage, roomObj, discogs, state, pi, heardByPi };
  }

  it("offers it while it plays, adds it when he says so, and takes it back out", async () => {
    const { env, discogs, state } = await played();
    const { shelf } = await state();
    expect(shelf).toMatchObject({ count: 1, waiting: [{ title: "Invented Album" }] });
    const id = shelf!.now!;
    expect(discogs.writes).toEqual([]);
    const r = await handle(say({ id, answer: "add" }), env);
    expect([r.status, await r.json()]).toEqual([200, { ok: true, undo: true, count: 2 }]);
    expect(discogs.writes).toEqual(["POST /users/u/collection/folders/1/releases/42"]);
    expect((await state()).shelf).toEqual({ count: 2, waiting: [] });
    // Pressed twice: still one copy, and the same answer.
    expect(await (await handle(say({ id, answer: "add" }), env)).json()).toEqual({ ok: true, undo: true, count: 2 });
    expect(discogs.writes).toHaveLength(1);
    const u = await handle(say({ id, answer: "undo" }), env);
    expect(await u.json()).toEqual({ ok: true, count: 1 });
    expect(discogs.writes[1]).toBe("DELETE /users/u/collection/folders/1/releases/42/instances/777");
    expect((await state()).shelf?.waiting).toHaveLength(1);
  });

  it("doesn't add a second copy of one that's already there", async () => {
    const { env, discogs, state } = await played();
    discogs.instances = [1];
    const r = await handle(say({ id: (await state()).shelf!.now, answer: "add" }), env);
    expect(await r.json()).toEqual({ ok: true, undo: false, count: 2 });
    expect(discogs.writes).toEqual([]);
  });

  it("knows its own add when Discogs' reply is lost", async () => {
    const { env, discogs, state } = await played();
    discogs.drop = true;
    const id = (await state()).shelf!.now;
    expect(await (await handle(say({ id, answer: "add" }), env)).json()).toEqual({ ok: true, undo: true, count: 2 });
    expect(discogs.writes).toHaveLength(1);
  });

  it("puts the offer back when Discogs refuses, and logs only the status", async () => {
    const { env, discogs, state } = await played();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    discogs.fail = 500;
    const id = (await state()).shelf!.now;
    expect((await handle(say({ id, answer: "add" }), env)).status).toBe(502);
    expect(log.mock.calls).toEqual([["now-spinning: a shelf add failed (Discogs answered 500)"]]);
    log.mockRestore();
    expect((await state()).shelf).toMatchObject({ count: 1, now: id });
  });

  it("says an add got no answer, not that it wasn't sent, when the Pi drops off during it", async () => {
    const { env, roomObj, discogs, state, pi } = await played();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = pi.send;
    pi.send = (text) => {
      if ((JSON.parse(text) as { method: string }).method !== "POST") return send(text);
      discogs.instances = [777];
      pi.readyState = 3;
      void roomObj.webSocketError(pi as unknown as WebSocket);
    };
    const id = (await state()).shelf!.now;
    expect((await handle(say({ id, answer: "add" }), env)).status).toBe(502);
    expect(log.mock.calls).toEqual([["now-spinning: a shelf add failed (no answer from Discogs)"]]);
    log.mockRestore();
    // Asked again, it finds the copy rather than adding another.
    pi.readyState = 1;
    expect(await (await handle(say({ id, answer: "add" }), env)).json()).toMatchObject({ ok: true, count: 2 });
    expect(discogs.writes).toEqual([]);
  });

  it("makes the guess later if the Pi drops off during it, with nothing held against it", async () => {
    const { env, roomObj, storage, pi } = makeEnv({ DISCOGS_TOKEN: "t", NOW_SPINNING_SHELF_TOKEN: SHELF });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    storage.sql.exec("INSERT OR REPLACE INTO shelf_meta (name, value) VALUES ('listed_at', ?)", new Date().toISOString());
    for (const [i, title] of songs.entries()) await handle(post({ event: "track", artist: "Depeche Mode", title, shazamId: String(i) }), env);
    const asked: string[] = [];
    pi.send = (text) => {
      asked.push(text);
      void roomObj.webSocketClose(pi as unknown as WebSocket, 1006, "");
    };
    await refresh(env, async () => {});
    await refresh(env, async () => {});
    // Asked again a minute later: a failed guess would have waited ten.
    expect(asked).toHaveLength(2);
    log.mockRestore();
  });

  it("asks nothing while the Pi is away, and carries on when it's back", async () => {
    const { env, discogs, state, pi, heardByPi } = await played();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const before = heardByPi.length;
    pi.readyState = 3;
    await refresh(env, async () => {});
    expect(log).not.toHaveBeenCalled();
    const id = (await state()).shelf!.now;
    expect((await handle(say({ id, answer: "add" }), env)).status).toBe(502);
    expect(log.mock.calls).toEqual([["now-spinning: a shelf add failed (Discogs answered nothing: the Pi isn't connected)"]]);
    log.mockRestore();
    expect(heardByPi).toHaveLength(before);
    pi.readyState = 1;
    expect((await handle(say({ id, answer: "add" }), env)).status).toBe(200);
    expect(discogs.writes).toHaveLength(1);
  });

  it("sends the Pi only requests for Discogs, never the state", async () => {
    const { heardByPi } = await played();
    expect(heardByPi.length).toBeGreaterThan(0);
    for (const text of heardByPi) expect(JSON.parse(text)).toMatchObject({ method: "GET", auth: "Discogs token=t" });
  });

  it("takes answers only with the shelf token, which can do nothing else", async () => {
    const { env, discogs } = await played();
    for (const token of [INGEST, DISPLAY, EXPORT, "x"]) expect((await handle(say({ id: 1, answer: "add" }, token), env)).status).toBe(401);
    expect((await handle(req("/api/now-spinning", { token: SHELF }), env)).status).toBe(401);
    expect((await handle(post({ event: "alive" }, SHELF), env)).status).toBe(401);
    for (const body of [null, {}, { id: 1 }, { id: "1", answer: "add" }, { id: 1, answer: "add", choice: -1 }, { id: 1, answer: "add", option: "0" }, { id: 1, answer: "delete" }]) {
      expect((await handle(say(body), env)).status).toBe(400);
    }
    expect(discogs.writes).toEqual([]);
  });

  it("is off, and says nothing of the shelf, until both secrets are set and the token is its own", async () => {
    for (const NOW_SPINNING_SHELF_TOKEN of [undefined, "", INGEST, DISPLAY, EXPORT]) {
      const { env } = makeEnv({ DISCOGS_TOKEN: "t", NOW_SPINNING_SHELF_TOKEN });
      expect((await handle(say({ id: 1, answer: "add" }, NOW_SPINNING_SHELF_TOKEN || SHELF), env)).status).toBe(503);
      expect(((await (await handle(req("/api/now-spinning", { token: DISPLAY }), env)).json()) as State).shelf).toBeUndefined();
    }
    const { env } = makeEnv({ NOW_SPINNING_SHELF_TOKEN: SHELF });
    expect((await handle(say({ id: 1, answer: "add" }), env)).status).toBe(503);
    expect(((await (await handle(req("/api/now-spinning", { token: DISPLAY }), env)).json()) as State).shelf).toBeUndefined();
  });

  it("asks Discogs for one guess at a time, and again if the first never came back", async () => {
    const { env, storage } = await played();
    const room = (path: string) => env.NOW_SPINNING_ROOM.get(env.NOW_SPINNING_ROOM.idFromName("living-room")).fetch(`https://room${path}`);
    const want = async () => (await room("/shelf/wanted")).json();
    storage.sql.exec("DELETE FROM suggestions");
    storage.sql.exec("DELETE FROM suggestion_tries");
    storage.sql.exec("INSERT OR REPLACE INTO shelf_meta (name, value) VALUES ('suggest_look', '1')");
    expect(await want()).toMatchObject({ artist: "Depeche Mode" });
    expect(await want()).toBeNull();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 4 * 60_000);
    expect(await want()).toMatchObject({ artist: "Depeche Mode" });
    vi.mocked(Date.now).mockRestore();
  });

  it("keeps the song on screen when its tables are broken", async () => {
    const { env, storage, state } = await played();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    storage.sql.exec("DROP TABLE suggestions");
    const s = await state();
    expect(s).toMatchObject({ kind: "track" });
    expect(s.shelf).toBeUndefined();
    expect((await handle(post({ event: "track", artist: "Depeche Mode", title: "Sweetest Perfection" }), env)).status).toBe(200);
    log.mockRestore();
  });
});

describe("play log", () => {
  const exportReq = (query: string, token = EXPORT) => req(`/api/now-spinning/plays?${query}`, { token });
  const year = () => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric" }).format(Date.now());

  it("records each play with its date and time, and a session, and exports them by year", async () => {
    const { env } = makeEnv();
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Everything Counts (Remastered 2006)", isrc: "GBAJH0602184", shazamId: "1" }), env);
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Everything Counts (Remastered 2006)", shazamId: "1" }), env);
    await handle(post({ event: "gap" }), env);
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence", shazamId: "2" }), env);
    await handle(post({ event: "stopped" }), env);

    const r = await handle(exportReq(`year=${year()}`), env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { plays: Record<string, unknown>[]; sessions: Record<string, unknown>[]; next: unknown };
    expect(body.plays).toHaveLength(2);
    expect(body.plays[0]).toMatchObject({
      title: "Everything Counts",
      shazam_title: "Everything Counts (Remastered 2006)",
      isrc: "GBAJH0602184",
      screen: "heard",
      act_key: "depechemode",
      session_id: 1,
    });
    expect(body.plays[0].local_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.plays[0].local_time).toMatch(/^\d{2}:\d{2}$/);
    expect(body.plays[0].ended_at).toBeTruthy();
    expect(body.plays[1].ended_at).toBeTruthy();
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0].ended_at).toBeTruthy();
    expect(body.next).toBeNull();

    expect(((await (await handle(exportReq("year=1999"), env)).json()) as { plays: unknown[] }).plays).toHaveLength(0);
  });

  it("closes the play and the session when the listener goes quiet and the room lapses to idle", async () => {
    const { env, roomObj } = makeEnv();
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    vi.useFakeTimers({ now: Date.now() + 3 * 60_000 + 1 });
    await roomObj.alarm();
    vi.useRealTimers();
    const body = (await (await handle(exportReq(`year=${year()}`), env)).json()) as { plays: Record<string, unknown>[]; sessions: Record<string, unknown>[] };
    expect(body.plays[0].ended_at).toBeTruthy();
    expect(body.sessions[0].ended_at).toBeTruthy();
  });

  it("is read only with the export token, and fails closed without one", async () => {
    const { env } = makeEnv();
    expect((await handle(exportReq(`year=2027`, DISPLAY), env)).status).toBe(401);
    expect((await handle(exportReq(`year=2027`, INGEST), env)).status).toBe(401);
    expect((await handle(req("/api/now-spinning/plays?year=2027"), env)).status).toBe(401);
    expect((await handle(exportReq("year=27"), env)).status).toBe(400);
    expect((await handle(exportReq("year=2027&afterPlay=-1"), env)).status).toBe(400);
    for (const t of [undefined, INGEST, DISPLAY]) {
      const e = makeEnv({ NOW_SPINNING_EXPORT_TOKEN: t }).env;
      expect((await handle(exportReq("year=2027"), e)).status).toBe(503);
      // Everything else still works.
      expect((await handle(post({ event: "alive" }), e)).status).toBe(200);
    }
  });

  it("keeps the room working when the play log's tables can't be created", async () => {
    const { env, storage } = makeEnv();
    const exec = storage.sql.exec.bind(storage.sql);
    storage.sql.exec = () => {
      throw new Error("disk full");
    };
    // A fresh room over the broken database: the constructor must not throw.
    const room = new NowSpinningRoom({ storage, getWebSockets: () => [], acceptWebSocket: () => {}, setWebSocketAutoResponse: () => {} } as unknown as DurableObjectState, {});
    const r = await room.fetch(new Request("https://room/ingest", { method: "POST", body: JSON.stringify({ event: "alive" }) }));
    expect(r.status).toBe(200);
    expect((await room.fetch(new Request("https://room/plays?year=2027"))).status).toBe(503);
    const health = (await (await room.fetch(new Request("https://room/health"))).json()) as { log: unknown; lastSeenAt: unknown };
    expect(health.log).toBeNull();
    expect(health.lastSeenAt).toBeTruthy();
    storage.sql.exec = exec;
    expect((await handle(post({ event: "alive" }), env)).status).toBe(200);
  });

  it("never lets a play log failure cost the screen its update", async () => {
    const { env, storage } = makeEnv();
    storage.sql.exec("DROP TABLE plays");
    const r = await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence" }), env);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { kind: string }).kind).toBe("track");
  });
});

describe("heartbeat", () => {
  it("answers a display's ping with pong, without waking the room", () => {
    // setWebSocketAutoResponse is answered by the runtime itself; the object never runs.
    const { autoResponse } = makeEnv();
    expect(autoResponse.pair).toMatchObject({ request: "ping", response: "pong" });
  });
});

describe("routing", () => {
  it("only answers under /api/now-spinning", async () => {
    const { env } = makeEnv();
    expect((await handle(req("/api/now-spinning/nope", { token: DISPLAY }), env)).status).toBe(404);
    expect((await handle(req("/api/now-spinning", { method: "DELETE", token: DISPLAY }), env)).status).toBe(405);
  });
});

describe("recaps", () => {
  const RECAP = "d".repeat(64);
  const MEDIA = "https://media.morperhaus.org";

  const sha = async (text: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

  /** The R2 bucket, as far as these routes need it. */
  function fakeBucket() {
    const objects = new Map<string, { body: string; uploaded: Date; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }>();
    let clock = Date.parse("2026-12-14T15:00:00Z");
    const bucket = {
      objects,
      async put(key: string, stream: ReadableStream | string, opts: R2PutOptions = {}) {
        const body = await new Response(stream).text();
        if (opts.sha256 && (await sha(body)) !== opts.sha256) throw new Error("put: The SHA-256 checksum you specified did not match what we received.");
        objects.set(key, {
          body,
          uploaded: new Date((clock += 1000)),
          httpMetadata: opts.httpMetadata as R2HTTPMetadata,
          customMetadata: opts.customMetadata as Record<string, string>,
        });
        return {};
      },
      async list(opts: { prefix?: string }) {
        return { objects: [...objects].filter(([k]) => k.startsWith(opts.prefix ?? "")).map(([key, o]) => ({ key, ...o })) };
      },
      async head(key: string) {
        return objects.get(key) ?? null;
      },
      async get(key: string) {
        const o = objects.get(key);
        return o ? { json: async () => JSON.parse(o.body) } : null;
      },
      async delete(keys: string[]) {
        for (const k of keys) objects.delete(k);
      },
      /** The one file of a month and kind, whatever else its name holds. */
      find: (month: string, kind: string) => [...objects].filter(([k]) => k.includes(`/${month}`) && k.endsWith(`.${kind}`)),
    };
    return bucket;
  }
  const setup = (overrides: Partial<Env> = {}) => {
    const bucket = fakeBucket();
    const { env } = makeEnv({ NOW_SPINNING_RECAP_TOKEN: RECAP, MEDIA_BUCKET: bucket as unknown as R2Bucket, MEDIA_BASE_URL: MEDIA, ...overrides });
    return { env, bucket };
  };
  const put = (name: string, body: string, headers: Record<string, string> = {}, token = RECAP) =>
    req(`/api/now-spinning/recaps/${name}`, {
      method: "PUT",
      token,
      body,
      headers: { "Content-Length": String(new TextEncoder().encode(body).length), ...headers },
    });

  it("stores a video and its poster where the media domain serves them", async () => {
    const { env, bucket } = setup();
    expect((await handle(put("2026-12.mp4", "video", { "X-Recap-Seconds": "68.643" }), env)).status).toBe(200);
    expect((await handle(put("2026-12.jpg", "poster"), env)).status).toBe(200);
    const [[key, v]] = bucket.find("2026-12", "mp4");
    expect(key).toBe("now-spinning/recaps/2026-12.mp4");
    expect(v?.body).toBe("video");
    expect(v?.httpMetadata?.contentType).toBe("video/mp4");
    expect(v?.customMetadata).toEqual({ seconds: "68.6" });
    expect(bucket.find("2026-12", "jpg")[0][1].httpMetadata?.contentType).toBe("image/jpeg");
  });

  it("answers with the address", async () => {
    const { env } = setup();
    expect(await (await handle(put("2026-12.mp4", "v"), env)).json()).toMatchObject({ url: `${MEDIA}/now-spinning/recaps/2026-12.mp4` });
  });

  it("leads an address with a code in its name to the plain one, once that is there", async () => {
    const { env } = setup();
    const bucketAnswer = vi.fn(async () => new Response("the coded copy"));
    vi.stubGlobal("fetch", bucketAnswer);
    try {
      const code = "a".repeat(32);
      const get = (name: string) => handle(new Request(`${MEDIA}/now-spinning/recaps/${name}`), env);
      expect(await (await get(`2026-12-${code}.mp4?v=1`)).text()).toBe("the coded copy");
      await handle(put("2026-12.mp4", "v"), env);
      const r = await get(`2026-12-${code}.mp4?v=1`);
      expect([r.status, r.headers.get("Location")]).toEqual([302, `${MEDIA}/now-spinning/recaps/2026-12.mp4`]);
      // Its poster isn't there yet, and any other name is the bucket's to answer.
      for (const name of [`2026-12-${code}.jpg`, "2026-12-x.mp4", "2026-12.mp4"]) expect((await get(name)).status).toBe(200);
      expect(bucketAnswer).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves a copy with a code in its name until the plain one is an hour old, then removes only that file", async () => {
    const { env, bucket } = setup();
    const code = "a".repeat(32);
    const old = (key: string) => bucket.put(`now-spinning/recaps/${key}`, new Response("old").body!);
    for (const k of [`2026-12-${code}.mp4`, `2026-12-${code}.jpg`, "2026-11.mp4"]) await old(k);
    const listed = async () =>
      ((await (await handle(req("/api/now-spinning/recaps", { token: DISPLAY }), env)).json()) as { recaps: { month: string; video: string }[] }).recaps;
    await handle(put("2026-12.mp4", "new"), env);
    expect(bucket.objects.has(`now-spinning/recaps/2026-12-${code}.mp4`)).toBe(true);
    expect((await listed()).map((x) => x.month)).toEqual(["2026-12", "2026-11"]);
    expect((await listed())[0].video).toContain("/2026-12.mp4?v=");
    const plain = bucket.objects.get("now-spinning/recaps/2026-12.mp4")!;
    plain.uploaded = new Date();
    await handle(put("2026-12.mp4", "sent again at once"), env);
    expect(bucket.objects.has(`now-spinning/recaps/2026-12-${code}.mp4`)).toBe(true);
    bucket.objects.get("now-spinning/recaps/2026-12.mp4")!.uploaded = new Date(Date.now() - 61 * 60 * 1000);
    await handle(put("2026-12.mp4", "newer"), env);
    expect(bucket.find("2026-12", "mp4").map(([, o]) => o.body)).toEqual(["newer"]);
    expect(bucket.objects.has(`now-spinning/recaps/2026-12-${code}.jpg`)).toBe(true);
    expect(bucket.objects.has("now-spinning/recaps/2026-11.mp4")).toBe(true);
  });

  describe("a file named ahead by its hash", () => {
    const expectFile = async (body: string, more: object = {}, token = RECAP) =>
      put("expect/2026-12.mp4", JSON.stringify({ sha256: await sha(body), bytes: body.length, seconds: 104.9, ...more }), {}, token);
    const bare = (name: string, body: string) =>
      req(`/api/now-spinning/recaps/${name}`, { method: "PUT", body, headers: { "Content-Length": String(body.length) } });

    it("may be sent once without the token, with its length", async () => {
      const { env, bucket } = setup();
      expect((await handle(bare("2026-12.mp4", "final"), env)).status).toBe(401);
      expect((await handle(await expectFile("final"), env)).status).toBe(200);
      expect([...bucket.objects.keys()][0]).toMatch(/^now-spinning\/recaps\/expect\/2026-12-[0-9a-f]{32}\.mp4$/);
      expect((await handle(bare("2026-12.mp4", "final"), env)).status).toBe(200);
      const [[, v]] = bucket.find("2026-12", "mp4");
      expect(v).toMatchObject({ body: "final", customMetadata: { seconds: "104.9" } });
      expect(bucket.objects.size).toBe(1);
      expect((await handle(bare("2026-12.mp4", "final"), env)).status).toBe(401);
    });

    it("keeps out any other file, month or kind, and leaves the earlier copy alone", async () => {
      const { env, bucket } = setup();
      await handle(put("2026-12.mp4", "before"), env);
      await handle(await expectFile("final"), env);
      expect((await handle(bare("2026-12.mp4", "fakes"), env)).status).toBe(400);
      expect((await handle(bare("2026-12.mp4", "longer one"), env)).status).toBe(400);
      expect((await handle(bare("2026-12.jpg", "final"), env)).status).toBe(401);
      expect((await handle(bare("2027-01.mp4", "final"), env)).status).toBe(401);
      expect((await handle(put("2026-12.mp4", "final", {}, DISPLAY), env)).status).toBe(401);
      expect(bucket.find("2026-12", "mp4").filter(([k]) => !k.includes("expect")).map(([, o]) => o.body)).toEqual(["before"]);
      // And the TV's list never shows what is expected.
      const { recaps } = (await (await handle(req("/api/now-spinning/recaps", { token: DISPLAY }), env)).json()) as { recaps: unknown[] };
      expect(recaps).toHaveLength(1);
    });

    it("is forgotten after an hour", async () => {
      const { env } = setup();
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        await handle(await expectFile("final"), env);
        vi.setSystemTime(Date.now() + 61 * 60 * 1000);
        expect((await handle(bare("2026-12.mp4", "final"), env)).status).toBe(401);
      } finally {
        vi.useRealTimers();
      }
    });

    it("can only be named with the recap token, and properly", async () => {
      const { env, bucket } = setup();
      expect((await handle(await expectFile("final", {}, DISPLAY), env)).status).toBe(401);
      expect((await handle(req("/api/now-spinning/recaps/expect/2026-12.mp4", { method: "PUT", body: "{}" }), env)).status).toBe(401);
      for (const bad of [{ sha256: "abc" }, { bytes: 0 }, { bytes: 96 * 1024 * 1024 }, { bytes: "5" }]) {
        expect((await handle(await expectFile("final", bad), env)).status).toBe(400);
      }
      expect(bucket.objects.size).toBe(0);
    });
  });

  it("lists recaps newest first for a display, with URLs that change on each upload", async () => {
    const { env } = setup();
    await handle(put("2026-12.mp4", "v1", { "X-Recap-Seconds": "70" }), env);
    await handle(put("2026-12.jpg", "p"), env);
    await handle(put("2027-01.mp4", "v"), env);
    const r = await handle(req("/api/now-spinning/recaps", { token: DISPLAY }), env);
    expect(r.status).toBe(200);
    const { recaps } = (await r.json()) as { recaps: Record<string, unknown>[] };
    expect(recaps.map((x) => x.month)).toEqual(["2027-01", "2026-12"]);
    expect(recaps[0]).toMatchObject({ title: "January 2027", seconds: null, poster: null });
    expect(recaps[1]).toMatchObject({ title: "December 2026", seconds: 70 });
    expect(recaps[1].video).toMatch(/^https:\/\/media\.morperhaus\.org\/now-spinning\/recaps\/2026-12\.mp4\?v=\d+$/);
    const before = recaps[1].video;
    await handle(put("2026-12.mp4", "v2"), env);
    const again = (await (await handle(req("/api/now-spinning/recaps", { token: DISPLAY }), env)).json()) as { recaps: Record<string, unknown>[] };
    expect(again.recaps[1].video).not.toBe(before);
  });

  it("lists nothing until the bucket is bound", async () => {
    const { env } = makeEnv();
    const r = await handle(req("/api/now-spinning/recaps", { token: DISPLAY }), env);
    expect(await r.json()).toEqual({ recaps: [] });
  });

  it("refuses an upload without the recap token, or with any other token", async () => {
    const { env, bucket } = setup();
    for (const token of [DISPLAY, INGEST, EXPORT, "x".repeat(64)]) {
      expect((await handle(put("2026-12.mp4", "v", {}, token), env)).status).toBe(401);
    }
    expect(bucket.objects.size).toBe(0);
    // And a display can't list with the recap token.
    expect((await handle(req("/api/now-spinning/recaps", { token: RECAP }), env)).status).toBe(401);
  });

  it("answers 503 to uploads until the token is set and differs from the other three", async () => {
    for (const NOW_SPINNING_RECAP_TOKEN of [undefined, "", INGEST, DISPLAY, EXPORT]) {
      const { env } = setup({ NOW_SPINNING_RECAP_TOKEN });
      expect((await handle(put("2026-12.mp4", "v", {}, NOW_SPINNING_RECAP_TOKEN || RECAP), env)).status).toBe(503);
    }
    const { env } = setup({ MEDIA_BUCKET: undefined });
    expect((await handle(put("2026-12.mp4", "v"), env)).status).toBe(503);
  });

  it("accepts only month names, a known length, and sane sizes", async () => {
    const { env, bucket } = setup();
    for (const name of ["2026-13.mp4", "2026-00.mp4", "2026-12.mov", "2026-12", "x/2026-12.mp4"]) {
      expect((await handle(put(name, "v"), env)).status).toBe(400);
    }
    // A path that climbs out is normalised away by the URL and never reaches the upload.
    expect((await handle(put("../2026-12.mp4", "v"), env)).status).toBe(405);
    expect((await handle(put("2026-12.jpg", "p", { "Content-Length": String(6 * 1024 * 1024) }), env)).status).toBe(413);
    expect(bucket.objects.size).toBe(0);
  });
});
