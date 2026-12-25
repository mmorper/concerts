/**
 * The Worker end to end: auth, validation, the lookup and the room, with the Durable Object run
 * in memory and the site's data files served from the frozen fixture. WebSocket upgrades need the
 * Workers runtime and are checked after deploy (#693, #694), not here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, refresh, resetManifestCache, type Env } from "./index.js";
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
  const ctx = {
    storage,
    getWebSockets: () => [],
    acceptWebSocket: () => {},
    setWebSocketAutoResponse: (pair: FakePair) => (autoResponse.pair = pair),
  } as unknown as DurableObjectState;
  const roomObj = new NowSpinningRoom(ctx, { DISPLAY_TZ: "America/Los_Angeles" });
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
  return { env, storage, roomObj, autoResponse };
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
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 2000 });
    await refresh(env); // the list
    await refresh(env); // the track lists
    vi.useRealTimers();
    await handle(post({ event: "stopped" }), env);
    await handle(post({ event: "track", artist: "Depeche Mode", title: "Enjoy the Silence", shazamId: "1" }), env);
    expect((await exported(env)).map((p) => p.record_title)).toEqual(["An Invented Record", "An Invented Record"]);
    const h = (await (await handle(req("/api/now-spinning/health", { token: DISPLAY }), env)).json()) as { shelf: unknown };
    expect(h.shelf).toMatchObject({ records: 1, missing: 0 });
  });

  it("can't be read or written from outside", async () => {
    const { env } = makeEnv();
    for (const token of [INGEST, DISPLAY, EXPORT]) {
      for (const path of ["/shelf", "/shelf/missing", "/shelf/list", "/shelf/tracks", "/shelf/rematch"]) {
        expect((await handle(req(`/api/now-spinning${path}`, { token }), env)).status).toBeGreaterThanOrEqual(400);
        expect((await handle(req(`/api/now-spinning${path}`, { method: "POST", token, body: "[]" }), env)).status).toBe(405);
      }
    }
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

  /** The R2 bucket, as far as these routes need it. */
  function fakeBucket() {
    const objects = new Map<string, { body: string; uploaded: Date; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }>();
    let clock = Date.parse("2026-12-14T15:00:00Z");
    const bucket = {
      objects,
      async put(key: string, body: ReadableStream, opts: R2PutOptions = {}) {
        objects.set(key, {
          body: await new Response(body).text(),
          uploaded: new Date((clock += 1000)),
          httpMetadata: opts.httpMetadata as R2HTTPMetadata,
          customMetadata: opts.customMetadata as Record<string, string>,
        });
        return {};
      },
      async list(opts: { prefix?: string }) {
        return { objects: [...objects].filter(([k]) => k.startsWith(opts.prefix ?? "")).map(([key, o]) => ({ key, ...o })) };
      },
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
    const v = bucket.objects.get("now-spinning/recaps/2026-12.mp4");
    expect(v?.body).toBe("video");
    expect(v?.httpMetadata?.contentType).toBe("video/mp4");
    expect(v?.customMetadata).toEqual({ seconds: "68.6" });
    expect(bucket.objects.get("now-spinning/recaps/2026-12.jpg")?.httpMetadata?.contentType).toBe("image/jpeg");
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
