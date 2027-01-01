/**
 * Now Spinning — the Worker at concerts.morperhaus.org/api/now-spinning*
 *
 *   POST /api/now-spinning         ingest token   the listener reports a track, a gap, a stop, a heartbeat
 *   GET  /api/now-spinning         display token  the current state (polling fallback, debugging)
 *   GET  /api/now-spinning/ws      display token  WebSocket: the current state, then each change
 *   GET  /api/now-spinning/relay   ingest token   WebSocket: the Pi, asking Discogs for this Worker (relay.ts)
 *   GET  /api/now-spinning/release/ID   ingest token   a Discogs release's songs, for the Pi to learn its sides by
 *   GET  /api/now-spinning/health  display token  the listener's health; no song data
 *   GET  /api/now-spinning/plays   export token   one page of a year's play log, for the private copy job
 *   GET  /api/now-spinning/month   none           this month's totals, for the owner's iPad widget
 *   POST /api/now-spinning/shelf/answer   shelf token   the TV's answer about a record that isn't on the shelf
 *   PUT  /api/now-spinning/recaps/YYYY-MM.(mp4|jpg)   recap token    a monthly recap video or its poster
 *   PUT  /api/now-spinning/recaps/expect/<name>       recap token    names one file by its hash, which may then be sent without the token
 *   GET  /api/now-spinning/library  display token  the owner's records, and which to play tonight, for the TV
 *   GET  /api/now-spinning/recaps  display token  the recaps, newest first, for the TV
 *
 * The archive lookup runs here, before the room is called, so the room only ever stores results.
 *
 * Fails closed: if either secret is missing, every request gets 503. That is what makes the first
 * deploy safe — CI deploys on merge, before the secrets are set (#693). The play log's export
 * fails closed the same way on its own token, without affecting anything else.
 *
 * Spec: docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md §Worker API
 */

import { sameToken, shelfTokenOf, tokenOf, wantsSubprotocol } from "./auth.js";
import { localDate, lookup, unknownTrack, type Loader } from "./identify.js";
import { buildLibrary, showsByAct, type ConcertRow, type ShelfRows, type Shows } from "./library.js";
import { actKey, foldSongTitle } from "./match.js";
import { playRow } from "./play-log.js";
import { type Expected, expectKey, MAX_POSTER_BYTES, MAX_VIDEO_BYTES, parseExpected, parseRecapKey, parseRecapName, parseSeconds, RECAP_PREFIX, recapList } from "./recaps.js";
import { fromResponse, type Send } from "./relay.js";
import { json, NowSpinningRoom } from "./room.js";
import { answer, refreshShelf, release, type RoomCall } from "./discogs.js";
import type { RoomEvent } from "./room-logic.js";
import type { Answer } from "./suggest.js";
import type { TrackInput } from "./types.js";

export { NowSpinningRoom };

export interface Env {
  NOW_SPINNING_ROOM: DurableObjectNamespace;
  NOW_SPINNING_INGEST_TOKEN?: string;
  NOW_SPINNING_DISPLAY_TOKEN?: string;
  /** Reads the whole play log, and nothing else. Only the private copy job holds it. (This month's
   *  totals, GET /month, need no token.) */
  NOW_SPINNING_EXPORT_TOKEN?: string;
  /** Uploads the monthly recap videos, and nothing else. Only the private recap workflow holds it. */
  NOW_SPINNING_RECAP_TOKEN?: string;
  /** The media bucket (concerts-media). Recaps are kept under now-spinning/recaps/. */
  MEDIA_BUCKET?: R2Bucket;
  /** Where that bucket is served from. */
  MEDIA_BASE_URL?: string;
  /** The owner's Discogs account: reads his collection, for matching plays to records. Unset, that's off. */
  DISCOGS_TOKEN?: string;
  /** Answers about records to add to that collection, and nothing else. Only the TV app holds it. */
  NOW_SPINNING_SHELF_TOKEN?: string;
  DATA_BASE_URL: string;
  DISPLAY_TZ?: string;
  /**
   * The two first names the screen uses for "just <name>". Secrets, so they are never in this
   * public repo; unset, the screen says "just one of us". docs/NOW_SPINNING_OPERATIONS.md.
   */
  NOW_SPINNING_NAME_ME?: string;
  NOW_SPINNING_NAME_WIFE?: string;
}

const BASE = "/api/now-spinning";
const MAX_BODY = 2048;
const CACHE_TTL_S = 300;

// ── The index, read through the edge cache ─────────────────────────────────────

/** The manifest is read on every lookup, so it is kept for the life of the isolate. */
let manifestCache: { at: number; value: unknown | null } | null = null;

export function makeLoader(env: Env, nowMs = Date.now()): Loader {
  return async (path) => {
    if (path === "manifest.json" && manifestCache && nowMs - manifestCache.at < CACHE_TTL_S * 1000 && manifestCache.value) {
      return manifestCache.value;
    }
    const value = await fetchJson(`${env.DATA_BASE_URL}/now-spinning/${path}`);
    if (path === "manifest.json") manifestCache = { at: nowMs, value };
    return value;
  };
}

/** JSON, or null. A missing file on this site comes back as its HTML page with status 200. */
async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, { cf: { cacheTtl: CACHE_TTL_S, cacheEverything: true } } as RequestInit);
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trimStart().startsWith("{")) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Every show by act, for the library. Kept for the life of the isolate, like the manifest. */
let showsCache: { at: number; value: Shows } | null = null;

async function loadShows(env: Env, nowMs = Date.now()): Promise<Shows | null> {
  if (showsCache && nowMs - showsCache.at < CACHE_TTL_S * 1000) return showsCache.value;
  const [manifest, file] = await Promise.all([makeLoader(env)("manifest.json"), fetchJson(`${env.DATA_BASE_URL}/concerts.json`)]);
  const value = showsByAct(manifest, (file as { concerts?: ConcertRow[] } | null)?.concerts);
  if (value) showsCache = { at: nowMs, value };
  return value;
}

/** For tests. */
export function resetManifestCache(): void {
  manifestCache = null;
  showsCache = null;
}

// ── Requests ───────────────────────────────────────────────────────────────────

const room = (env: Env) => env.NOW_SPINNING_ROOM.get(env.NOW_SPINNING_ROOM.idFromName("living-room"));
const roomUrl = (path: string) => `https://room${path}`;

const str = (x: unknown, max = 300): string | undefined => (typeof x === "string" && x.trim() && x.length <= max ? x.trim() : undefined);
const okOrBad = (x: unknown, good: string, bad: string) => x === good || x === bad;

/** What the listener may send: a room event, except that a track is still to be looked up. */
export type IngestEvent =
  | { event: "track"; input: TrackInput; shazamId?: string; isrc?: string }
  | Exclude<RoomEvent, { event: "track" } | { event: "alarm" }>;

/** Validate a POST body, or null. */
export function parseEvent(body: unknown): IngestEvent | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  switch (b.event) {
    case "track": {
      const artist = str(b.artist);
      const title = str(b.title);
      if (!artist || !title) return null;
      const input: TrackInput = { artist, title, album: str(b.album), artworkUrl: str(b.artworkUrl, 1000) };
      return { event: "track", input, shazamId: str(b.shazamId, 100), isrc: str(b.isrc, 20) };
    }
    case "gap":
    case "unmatched":
    case "stopped":
    case "alive":
      return { event: b.event };
    case "status":
      // "off": the listener isn't recognising songs at all (Phase 4a, before Shazam). Honest,
      // and unlike "failing" it puts no notice on the idle screen.
      if (!(okOrBad(b.recognizer, "ok", "failing") || b.recognizer === "off") || !okOrBad(b.receiver, "ok", "unreachable") || !okOrBad(b.appleTv, "ok", "unreachable")) return null;
      return {
        event: "status",
        recognizer: b.recognizer as "ok" | "failing" | "off",
        receiver: b.receiver as "ok" | "unreachable",
        appleTv: b.appleTv as "ok" | "unreachable",
        version: str(b.version, 40) ?? "unknown",
      };
    default:
      return null;
  }
}

export async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (env.MEDIA_BASE_URL && url.origin === new URL(env.MEDIA_BASE_URL).origin) return redirectRecap(req, env, path.slice(1));
  if (path !== BASE && !path.startsWith(`${BASE}/`)) return json({ error: "not found" }, 404);

  // Fail closed until both secrets exist.
  const ingestToken = env.NOW_SPINNING_INGEST_TOKEN;
  const displayToken = env.NOW_SPINNING_DISPLAY_TOKEN;
  // Two tokens only mean something if they differ: a display must not be able to write.
  if (!ingestToken || !displayToken || ingestToken === displayToken) return json({ error: "not configured" }, 503);

  const token = tokenOf(req);

  if (path === BASE && req.method === "POST") {
    if (!sameToken(token, ingestToken)) return json({ error: "unauthorized" }, 401);
    const length = Number(req.headers.get("Content-Length") ?? 0);
    if (length > MAX_BODY) return json({ error: "body too large" }, 413);
    const text = await req.text();
    // In bytes, not UTF-16 code units: the limit is 2 KB.
    if (new TextEncoder().encode(text).length > MAX_BODY) return json({ error: "body too large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }
    const parsed = parseEvent(body);
    if (!parsed) return json({ error: "invalid event" }, 400);

    let ev: RoomEvent;
    if (parsed.event === "track") {
      // A track always produces a state. If the lookup itself fails, say nothing about the archive.
      let track;
      try {
        track = await lookup(parsed.input, makeLoader(env), {
          names: { me: env.NOW_SPINNING_NAME_ME, wife: env.NOW_SPINNING_NAME_WIFE },
          today: localDate(Date.now(), env.DISPLAY_TZ || "America/Los_Angeles"),
        });
      } catch {
        track = unknownTrack(parsed.input);
      }
      const key = parsed.shazamId || `${actKey(parsed.input.artist)}|${foldSongTitle(parsed.input.title)}`;
      const tz = env.DISPLAY_TZ || "America/Los_Angeles";
      ev = { event: "track", track, key, play: playRow({ ...parsed.input, isrc: parsed.isrc }, parsed.shazamId, track, Date.now(), tz) };
    } else {
      ev = parsed;
    }
    const res = await room(env).fetch(roomUrl("/ingest"), { method: "POST", body: JSON.stringify(ev) });
    return json(await res.json());
  }

  // This month's totals: counts and top names only, no times or full play list. Open on purpose, since a
  // Home Screen widget can't hold a token (play-log.ts, monthSummary). Kept in the edge cache for two
  // minutes, so repeated requests don't reach the Durable Object.
  if (path === `${BASE}/month` && req.method === "GET") return monthTotals(env, url);

  if (path.startsWith(`${BASE}/recaps/`) && req.method === "PUT") return putRecap(req, env, path.slice(`${BASE}/recaps/`.length), token);

  if (path === `${BASE}/shelf/answer` && req.method === "POST") return shelfAnswer(req, env, token);

  if (req.method !== "GET") return json({ error: "method not allowed" }, 405);

  if (path === `${BASE}/relay`) {
    if (!sameToken(token, ingestToken)) return json({ error: "unauthorized" }, 401);
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return json({ error: "expected a WebSocket upgrade" }, 426);
    return room(env).fetch(roomUrl("/relay"), { headers: req.headers });
  }

  if (path.startsWith(`${BASE}/release/`)) {
    if (!sameToken(token, ingestToken)) return json({ error: "unauthorized" }, 401);
    if (!env.DISCOGS_TOKEN) return json({ error: "not configured" }, 503);
    const id = path.slice(`${BASE}/release/`.length);
    if (!/^[1-9]\d{0,11}$/.test(id)) return json({ error: "invalid release" }, 400);
    const { status, body } = await release(env.DISCOGS_TOKEN, throughPi(env), Number(id));
    return json(body, status);
  }

  if (path === `${BASE}/plays`) {
    const exportToken = env.NOW_SPINNING_EXPORT_TOKEN;
    if (!exportToken || exportToken === ingestToken || exportToken === displayToken) return json({ error: "not configured" }, 503);
    if (!sameToken(token, exportToken)) return json({ error: "unauthorized" }, 401);
    const year = url.searchParams.get("year") ?? "";
    if (!/^\d{4}$/.test(year)) return json({ error: "year must be four digits" }, 400);
    const q = new URLSearchParams({ year });
    for (const k of ["afterPlay", "afterSession"]) {
      const v = url.searchParams.get(k);
      if (v !== null) {
        if (!/^\d{1,12}$/.test(v)) return json({ error: `${k} must be a whole number` }, 400);
        q.set(k, v);
      }
    }
    return json(await (await room(env).fetch(roomUrl(`/plays?${q}`))).json());
  }
  if (!sameToken(token, displayToken)) return json({ error: "unauthorized" }, 401);

  if (path === BASE) return json(await (await room(env).fetch(roomUrl("/state"))).json());
  if (path === `${BASE}/recaps`) {
    if (!env.MEDIA_BUCKET || !env.MEDIA_BASE_URL) return json({ recaps: [] });
    const listed = await env.MEDIA_BUCKET.list({ prefix: RECAP_PREFIX, include: ["customMetadata"] } as R2ListOptions);
    return json({ recaps: recapList(listed.objects, env.MEDIA_BASE_URL) });
  }
  if (path === `${BASE}/library`) {
    if (!env.DISCOGS_TOKEN) return json({ records: [], picks: [] });
    const [rows, shows] = await Promise.all([callRoom(env)("/shelf/library") as Promise<ShelfRows>, loadShows(env)]);
    return json(
      buildLibrary(rows, shows, {
        today: localDate(Date.now(), env.DISPLAY_TZ || "America/Los_Angeles"),
        names: { me: env.NOW_SPINNING_NAME_ME, wife: env.NOW_SPINNING_NAME_WIFE },
      }),
    );
  }
  if (path === `${BASE}/health`) return json(await (await room(env).fetch(roomUrl("/health"))).json());
  if (path === `${BASE}/ws`) {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return json({ error: "expected a WebSocket upgrade" }, 426);
    // Hand the upgrade to the room, telling it whether to name our subprotocol in its answer.
    return room(env).fetch(roomUrl(`/ws?subprotocol=${wantsSubprotocol(req) ? 1 : 0}`), { headers: req.headers });
  }
  return json({ error: "not found" }, 404);
}

const MONTH_CACHE_S = 120;

/** GET /month, through the Cache API where the runtime has one (not in tests). */
async function monthTotals(env: Env, url: URL): Promise<Response> {
  const cache = typeof caches === "undefined" ? null : (caches as unknown as { default: Cache }).default;
  const key = new Request(`${url.origin}${BASE}/month`);
  const hit = cache ? await cache.match(key) : undefined;
  if (hit) return hit;
  const res = await room(env).fetch(roomUrl("/month"));
  const out = json(await res.json(), res.status);
  out.headers.set("Cache-Control", res.ok ? `public, max-age=${MONTH_CACHE_S}` : "no-store");
  if (cache && res.ok) await cache.put(key, out.clone());
  return out;
}

/** An address with digits in its name leads to the month's plain one, once that is there. */
async function redirectRecap(req: Request, env: Env, key: string): Promise<Response> {
  const parsed = parseRecapKey(key);
  const plain = parsed && `${RECAP_PREFIX}${parsed.month}.${parsed.kind}`;
  if (plain && plain !== key && (await env.MEDIA_BUCKET?.head(plain))) return Response.redirect(new URL(`/${plain}`, req.url).href, 302);
  // Otherwise the bucket answers, as if this Worker weren't here.
  return fetch(req);
}

/**
 * A recap upload. Fails closed on its own token, like the export, without affecting anything else.
 * `expect/<name>` names one file by its hash; that exact file may then be sent once without the token.
 */
async function putRecap(req: Request, env: Env, path: string, token: string | null): Promise<Response> {
  const recapToken = env.NOW_SPINNING_RECAP_TOKEN;
  const others = [env.NOW_SPINNING_INGEST_TOKEN, env.NOW_SPINNING_DISPLAY_TOKEN, env.NOW_SPINNING_EXPORT_TOKEN];
  if (!recapToken || others.includes(recapToken) || !env.MEDIA_BUCKET) return json({ error: "not configured" }, 503);
  const expecting = path.startsWith("expect/");
  const name = expecting ? path.slice("expect/".length) : path;
  const parsed = parseRecapName(name);
  const noteKey = await expectKey(name, recapToken);
  const trusted = sameToken(token, recapToken);
  let expected: Expected | null = null;
  if (!trusted) {
    // Only a request with no token at all may rely on an expected file.
    if (token || expecting || !parsed) return json({ error: "unauthorized" }, 401);
    expected = ((await (await env.MEDIA_BUCKET.get(noteKey))?.json()) as Expected | undefined) ?? null;
    if (!expected || expected.until < Date.now()) return json({ error: "unauthorized" }, 401);
  }
  if (!parsed) return json({ error: "name must be YYYY-MM.mp4 or YYYY-MM.jpg" }, 400);
  const max = parsed.kind === "mp4" ? MAX_VIDEO_BYTES : MAX_POSTER_BYTES;
  if (expecting) {
    const coming = parseExpected(await req.json().catch(() => null), max, Date.now());
    if (!coming) return json({ error: "needs { sha256, bytes, seconds? }" }, 400);
    await env.MEDIA_BUCKET.put(noteKey, JSON.stringify(coming), { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } });
    return json({ ok: true, until: new Date(coming.until).toISOString() });
  }
  // R2 needs the length up front, and it bounds the upload.
  const length = Number(req.headers.get("Content-Length") ?? NaN);
  if (!Number.isInteger(length) || length <= 0) return json({ error: "Content-Length required" }, 411);
  if (length > max) return json({ error: "body too large" }, 413);
  if (expected && length !== expected.bytes) return json({ error: "not the expected file" }, 400);
  if (!req.body) return json({ error: "empty body" }, 400);
  const seconds = parsed.kind !== "mp4" ? undefined : expected ? expected.seconds : parseSeconds(req.headers.get("X-Recap-Seconds"));
  const key = `${RECAP_PREFIX}${name}`;
  const { objects: before } = await env.MEDIA_BUCKET.list({ prefix: `${RECAP_PREFIX}${parsed.month}` });
  try {
    await env.MEDIA_BUCKET.put(key, req.body, {
      httpMetadata: {
        contentType: parsed.kind === "mp4" ? "video/mp4" : "image/jpeg",
        // The TV asks with ?v=<upload time>, so a re-render is a new URL; a plain URL may be an hour stale.
        cacheControl: "public, max-age=3600",
      },
      customMetadata: seconds ? { seconds } : undefined,
      // R2 keeps nothing, and leaves the earlier copy alone, when the body doesn't match.
      ...(expected ? { sha256: expected.sha256 } : {}),
    });
  } catch (err) {
    if (!expected) throw err;
    // R2 doesn't say which it was in a way to rely on. What was expected is kept, so it can be sent again.
    return json({ error: "not stored: either not the expected file, or try again" }, 400);
  }
  // A copy under another name (from 2027-01-01) goes only once this name has been there for an hour:
  // a TV rereads the list hourly, and may hold the other address until then.
  const had = before.some((o) => o.key === key && Date.now() - o.uploaded.getTime() > 60 * 60 * 1000);
  const old = had ? before.map((o) => o.key).filter((k) => k !== key && parseRecapKey(k)?.kind === parsed.kind) : [];
  await env.MEDIA_BUCKET.delete([...old, noteKey]);
  return json({ ok: true, month: parsed.month, kind: parsed.kind, url: `${(env.MEDIA_BASE_URL ?? "").replace(/\/+$/, "")}/${key}` });
}

/** Validate an answer from the TV, or null. */
export function parseAnswer(body: unknown): Answer | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  const small = (x: unknown): x is number => Number.isInteger(x) && Number(x) >= 0 && Number(x) < 10;
  const id = b.id;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
  if (b.answer === "add") {
    const choice = b.choice ?? 0;
    if (!small(choice) || !(b.option === undefined || small(b.option))) return null;
    return { id, answer: "add", choice, option: b.option as number | undefined };
  }
  return b.answer === "later" || b.answer === "wrong" || b.answer === "never" || b.answer === "undo" ? { id, answer: b.answer } : null;
}

/** An answer about a record to add. Fails closed on its own token, like the recaps. */
async function shelfAnswer(req: Request, env: Env, token: string | null): Promise<Response> {
  const shelfToken = shelfTokenOf(env);
  if (!shelfToken || !env.DISCOGS_TOKEN) return json({ error: "not configured" }, 503);
  if (!sameToken(token, shelfToken)) return json({ error: "unauthorized" }, 401);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: "body too large" }, 413);
  let parsed: Answer | null = null;
  try {
    parsed = parseAnswer(JSON.parse(text));
  } catch {
    // Not JSON: the same answer as any other bad body.
  }
  if (!parsed) return json({ error: "invalid answer" }, 400);
  const { status, body } = await answer(env.DISCOGS_TOKEN, callRoom(env), throughPi(env), parsed);
  return json(body, status);
}

const callRoom =
  (env: Env): RoomCall =>
  async (path, body) => {
    const res = await room(env).fetch(roomUrl(path), body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`the room answered ${res.status}`);
    return res.json();
  };

/** A request to Discogs, made by the Pi. */
const throughPi =
  (env: Env): Send =>
  async (req) =>
    fromResponse(await room(env).fetch(roomUrl("/relay"), { method: "POST", body: JSON.stringify(req) }));

/** The schedule: keep the shelf in step with Discogs, and look for records to add (discogs.ts). */
export const refresh = (env: Env, sleep?: (ms: number) => Promise<void>): Promise<void> =>
  refreshShelf(env.DISCOGS_TOKEN, callRoom(env), throughPi(env), !!shelfTokenOf(env), Date.now(), sleep);

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
  scheduled: (_: ScheduledController, env: Env) => refresh(env),
} satisfies ExportedHandler<Env>;
