import type { ArtistAliasData } from "./aliases.js";
import type { MediaIndexFile } from "./media.js";
import type {
  AlbumEras,
  Concert,
  SongAlbums,
  ArtistsMetadata,
  ArtistsTopTracks,
  ConcertData,
  Env,
  MostPlayedSongs,
  Narration,
  NarrationKind,
  NarrationRecord,
  QueryUsageRecord,
  SetlistsCache,
  VenuesMetadata,
} from "./types.js";
import { QUERY_DAILY_CALL_CAP, QUERY_DAILY_TOKEN_CAP } from "./types.js";
import { sendOwnerEmail } from "./alert-email.js";
import {
  buildArtistInputs,
  buildVenueInputs,
  type Entity,
  type NarrationAliases,
  type NarrationVenueMeta,
} from "../../../scripts/narrations/inputs.js";
import { attendedEras, attendedMedia, attendedVenues, splitByAttendance, todayIn } from "./attendance.js";

// Mirrors workers/meta-injector/worker.js cachedJsonFetch — same caches.default + 300s TTL pattern
// from W1 (PR #118). Uses ctx.waitUntil so the cache write doesn't block the response.
export async function cachedJsonFetch<T>(
  url: string,
  ctx: ExecutionContext,
): Promise<T | null> {
  const cache = caches.default;
  const cacheKey = new Request(url, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) {
    try {
      return (await cached.json()) as T;
    } catch (e) {
      console.error(`Cached response malformed for ${url}`, e);
      return null;
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    console.error(`Data fetch failed ${response.status} for ${url}`);
    return null;
  }

  const cacheable = new Response(response.body, response);
  cacheable.headers.set("Cache-Control", "public, max-age=300");
  ctx.waitUntil(cache.put(cacheKey, cacheable.clone()));

  try {
    return (await cacheable.json()) as T;
  } catch (e) {
    console.error(`Malformed JSON at ${url}`, e);
    return null;
  }
}

// ---------- Data file registry ----------
// Spec §"Data Flow". LOAD = eager (warmed on cold start, ~215K total). LAZY = fetched
// on first tool use that needs them.
//
// SKIP files (geocode, venue-photos, liner-notes, discography) are intentionally
// absent. For discography.json specifically that judgment still holds and got
// sharper in v5.4: 4.6 MB, 11,359 releases, 3,887 of them singles, median 38 per
// artist. Enumerating an artist's catalogue is a commodity every other service
// does better. What ships instead is album-eras.json — the *join* against 40
// years of attendance, which is the only thing here nobody else has.
// See docs/specs/future/global-discography-trajectory.md §"Ship the join, not the catalogue".

const LOAD_FILES = [
  "concerts.json",
  "artists-metadata.json",
] as const;

const LAZY_FILES = [
  "venues-metadata.json",
  "setlists-cache.json",
  "artists-top-tracks.json",
  "most-played-songs.json",
  "album-eras.json",
  "song-albums.json",
  "media-index.json",
] as const;

function dataUrl(env: Env, file: string): string {
  return `${env.DATA_BASE_URL}/${file}`;
}

// ---------- LOAD (eager) helpers ----------

/**
 * The shows the owner went to that are over (`concerts`), and the ones he is down
 * for that have not happened (`upcoming`). Never the raw sheet: see attendance.ts.
 * Every tool reads concerts through here, so none can count a show he was not at.
 */
export async function getConcerts(
  env: Env,
  ctx: ExecutionContext,
  today: string = todayIn(),
): Promise<(ConcertData & { upcoming: Concert[] }) | null> {
  const data = await cachedJsonFetch<ConcertData>(dataUrl(env, "concerts.json"), ctx);
  if (!data) return null;
  const { attended, upcoming } = splitByAttendance(data.concerts, today);
  return { ...data, concerts: attended, upcoming };
}

export function getArtistAliases(
  env: Env,
  ctx: ExecutionContext,
): Promise<ArtistAliasData | null> {
  return cachedJsonFetch<ArtistAliasData>(dataUrl(env, "artist-aliases.json"), ctx);
}

export function getArtistsMetadata(
  env: Env,
  ctx: ExecutionContext,
): Promise<ArtistsMetadata | null> {
  return cachedJsonFetch<ArtistsMetadata>(
    dataUrl(env, "artists-metadata.json"),
    ctx,
  );
}

// ---------- LAZY helpers ----------
// First caller pays the fetch latency for the specific file their tool needs;
// background prefetch (below) warms the rest for subsequent callers.

export async function getVenuesMetadata(
  env: Env,
  ctx: ExecutionContext,
): Promise<VenuesMetadata | null> {
  const [venues, data] = await Promise.all([
    cachedJsonFetch<VenuesMetadata>(dataUrl(env, "venues-metadata.json"), ctx),
    getConcerts(env, ctx),
  ]);
  // Its show lists and counts cover the whole sheet; cut them to the owner's shows.
  return venues && data ? attendedVenues(venues, data.concerts) : null;
}

export function getSetlistsCache(
  env: Env,
  ctx: ExecutionContext,
): Promise<SetlistsCache | null> {
  return cachedJsonFetch<SetlistsCache>(
    dataUrl(env, "setlists-cache.json"),
    ctx,
  );
}

export function getArtistsTopTracks(
  env: Env,
  ctx: ExecutionContext,
): Promise<ArtistsTopTracks | null> {
  return cachedJsonFetch<ArtistsTopTracks>(
    dataUrl(env, "artists-top-tracks.json"),
    ctx,
  );
}

export async function getAlbumEras(
  env: Env,
  ctx: ExecutionContext,
): Promise<AlbumEras | null> {
  const [eras, data] = await Promise.all([
    cachedJsonFetch<AlbumEras>(dataUrl(env, "album-eras.json"), ctx),
    getConcerts(env, ctx),
  ]);
  return eras && data ? attendedEras(eras, data.concerts) : null;
}

// 340 KB. Lazy for the same reason album-eras.json is: only the setlist path
// needs it, and a null here degrades that path to its pre-v6.0 output rather
// than failing it.
export function getSongAlbums(
  env: Env,
  ctx: ExecutionContext,
): Promise<SongAlbums | null> {
  return cachedJsonFetch<SongAlbums>(dataUrl(env, "song-albums.json"), ctx);
}

// Lazy, and a null here says "I can't check" rather than "there are no photos" (media.ts).
export async function getMediaIndex(
  env: Env,
  ctx: ExecutionContext,
): Promise<MediaIndexFile | null> {
  const [media, data] = await Promise.all([
    cachedJsonFetch<MediaIndexFile>(dataUrl(env, "media-index.json"), ctx),
    getConcerts(env, ctx),
  ]);
  return media && data ? attendedMedia(media, data.concerts) : null;
}

export function getMostPlayedSongs(
  env: Env,
  ctx: ExecutionContext,
): Promise<MostPlayedSongs | null> {
  return cachedJsonFetch<MostPlayedSongs>(
    dataUrl(env, "most-played-songs.json"),
    ctx,
  );
}

// ---------- Background cache warming ----------
// Spec §"Lazy-Load UX: Background Prefetch on First Hot Path". Both helpers run under
// ctx.waitUntil so they warm caches.default without blocking the response — the LAZY
// files are never fetched synchronously on the cold-start path. cachedJsonFetch swallows
// and logs its own failures, so these never reject (Promise.allSettled belt-and-braces).

export async function prefetchLoadFiles(
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  await Promise.allSettled(
    LOAD_FILES.map((file) => cachedJsonFetch(dataUrl(env, file), ctx)),
  );
}

export async function prefetchLazyFiles(
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  await Promise.allSettled(
    LAZY_FILES.map((file) => cachedJsonFetch(dataUrl(env, file), ctx)),
  );
}

// Returns null on miss so callers can fall back to templated narration.
// See Addendum 2026-05-17 §"W2 (#105) scope changes" — getNarration is the
// hybrid-layer contract for get_artist_history and get_venue_history.
export async function getNarration(
  kind: NarrationKind,
  slug: string,
  env: Env,
  ctx: ExecutionContext,
): Promise<Narration | null> {
  const url = `${env.DATA_BASE_URL}/narrations/${kind}.json`;
  const all = await cachedJsonFetch<Record<string, NarrationRecord>>(url, ctx);
  const record = all?.[slug];
  if (!record) return null;
  // A narration is prose about a show list. Use it only when it was written from the
  // list the tools now show: the owner's shows (#762), split into past and upcoming as
  // of today. Otherwise it could state a count or a year the answer below it does not
  // have, and the templated line stands in until the next data refresh rewrites it.
  const expected = await narrationInputHash(kind, slug, record.promptVersion, env, ctx);
  return expected === record.inputHash ? record.narration : null;
}

/** The hash scripts/generate-narrations.ts would give this entity today, or null. */
export async function narrationInputHash(
  kind: NarrationKind,
  slug: string,
  promptVersion: number,
  env: Env,
  ctx: ExecutionContext,
  today: string = todayIn(),
): Promise<string | null> {
  const data = await getConcerts(env, ctx, today);
  if (!data) return null;
  const shows = [...data.concerts, ...data.upcoming];
  let entities: Entity[];
  if (kind === "artists") {
    const aliases = await cachedJsonFetch<NarrationAliases>(dataUrl(env, "artist-aliases.json"), ctx);
    entities = buildArtistInputs(shows, aliases ?? {}, today);
  } else {
    // The raw file: the narration names the venue as the sheet does, not as attendedVenues trims it.
    const venues = await cachedJsonFetch<Record<string, NarrationVenueMeta>>(dataUrl(env, "venues-metadata.json"), ctx);
    if (!venues) return null;
    entities = buildVenueInputs(venues, shows, today);
  }
  const entity = entities.find((e) => e.slug === slug);
  return entity ? hashNarrationInput(entity.input, promptVersion) : null;
}

/** sha256 of the canonical input, exactly as generate-narrations.ts `hashInput`. */
export async function hashNarrationInput(input: unknown, promptVersion: number): Promise<string> {
  const canonical = JSON.stringify(input) + `|v${promptVersion}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return "sha256:" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Query escape hatch usage tracking ----------
// Addendum 2026-05-17 §"Decision: runtime `query` escape hatch" — KV-backed daily caps.

function todayKey(now = new Date()): string {
  return `query-usage:${now.toISOString().slice(0, 10)}`;
}

export async function readQueryUsage(env: Env): Promise<QueryUsageRecord> {
  const raw = await env.MCP_QUERY_USAGE.get(todayKey(), "json");
  return (raw as QueryUsageRecord | null) ?? { tokens: 0, calls: 0 };
}

export function isQueryUsageOverCap(usage: QueryUsageRecord): boolean {
  return (
    usage.tokens >= QUERY_DAILY_TOKEN_CAP || usage.calls >= QUERY_DAILY_CALL_CAP
  );
}

// 48h TTL is self-cleaning — yesterday's record falls out before we need today's.
const QUERY_USAGE_TTL_SECONDS = 60 * 60 * 48;

export function recordQueryUsage(
  env: Env,
  ctx: ExecutionContext,
  previous: QueryUsageRecord,
  delta: { inputTokens: number; outputTokens: number },
): void {
  const next: QueryUsageRecord = {
    tokens: previous.tokens + delta.inputTokens + delta.outputTokens,
    calls: previous.calls + 1,
  };
  ctx.waitUntil(
    env.MCP_QUERY_USAGE.put(todayKey(), JSON.stringify(next), {
      expirationTtl: QUERY_USAGE_TTL_SECONDS,
    }),
  );
  ctx.waitUntil(maybeQueryTripwire(env, next));
}

// ---------- `query` daily-cap tripwire ----------
// The `query` escape hatch has its own small daily budget (tokens + calls). Email the owner once a
// day when it crosses 80% of EITHER ceiling, so a quiet line item never silently maxes out.
// The cap is denominated in TOKENS, not dollars, so it survived the move to Sonnet 5 intact —
// but the same 250K tokens/day now costs about twice what it did on Haiku 4.5: roughly $15/mo
// against the $10 this comment used to name. **The owner took that trade on 2026-09-06**: keep
// the call volume, accept the higher line item. So the ceiling below is a deliberate ~$15/mo,
// not a leftover from Haiku pricing — halve it only if that decision is revisited.
//
// The latch is written AFTER a successful send (owner email spec, docs/specs/future/
// global-owner-email.md). That is also why this checks every call at or over the line, not only
// the one that crosses it: a send that fails is tried again on the next call, not lost for the
// day. Latched in the same KV namespace the usage lives in.

export const QUERY_TRIP = 0.8;

export function queryUsageFraction(u: QueryUsageRecord): number {
  return Math.max(u.tokens / QUERY_DAILY_TOKEN_CAP, u.calls / QUERY_DAILY_CALL_CAP);
}

export function queryTripwireEmail(next: QueryUsageRecord): { subject: string; text: string } {
  const pct = Math.round(queryUsageFraction(next) * 100);
  return {
    subject: `Morperhaus Concerts: MCP query tool at ${pct}% of today's cap`,
    text: [
      `The MCP server's query tool has used ${pct}% of today's cap.`,
      "",
      `Calls: ${next.calls} of ${QUERY_DAILY_CALL_CAP}. Tokens: ${next.tokens} of ${QUERY_DAILY_TOKEN_CAP}.`,
      "At 100% the tool refuses until midnight UTC. Nothing needs doing unless that's a surprise.",
    ].join("\n"),
  };
}

/** Runs in the background (ctx.waitUntil). Never throws. */
export async function maybeQueryTripwire(
  env: Env,
  next: QueryUsageRecord,
  now: Date = new Date(),
): Promise<void> {
  if (queryUsageFraction(next) < QUERY_TRIP) return;

  const latchKey = `query-tripwire:${now.toISOString().slice(0, 10)}`;
  try {
    if (await env.MCP_QUERY_USAGE.get(latchKey)) return; // already sent today
  } catch (e) {
    console.error("query tripwire latch read failed", e);
    // fall through — better a duplicate than a miss
  }

  const { subject, text } = queryTripwireEmail(next);
  console.warn(`mcp query tripwire: ${subject}`);
  if (!(await sendOwnerEmail(env, subject, text))) return; // unlatched: the next call tries again

  try {
    await env.MCP_QUERY_USAGE.put(latchKey, "1", { expirationTtl: QUERY_USAGE_TTL_SECONDS });
  } catch (e) {
    console.error("query tripwire latch write failed", e);
  }
}
