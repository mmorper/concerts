/**
 * The monthly recap videos, for the TV.
 *
 *   PUT /api/now-spinning/recaps/YYYY-MM.mp4   recap token    the video (sends X-Recap-Seconds)
 *   PUT /api/now-spinning/recaps/YYYY-MM.jpg   recap token    its poster still
 *   PUT /api/now-spinning/recaps/expect/<name> recap token    { sha256, bytes, seconds? }: that one file may
 *                                                            then be sent without a token, for an hour
 *   GET /api/now-spinning/recaps               display token  every recap, newest first
 *
 * The private repository's monthly workflow uploads them; they are kept in the media bucket
 * under `now-spinning/recaps/` by the same name, so an address is simply the month. The bucket's
 * domain is public, so anyone with the address can watch (the owner's choice, 2027-01-01).
 * A re-render overwrites the month, so the list's URLs carry the upload time and a new copy isn't
 * hidden by the CDN's cache.
 *
 * Spec: docs/specs/implemented/global-now-spinning-recap.md §Phase 4
 */

export const RECAP_PREFIX = "now-spinning/recaps/";
/** Under the 100 MB request body limit of the zone's plan. A month is about 70 s of video. */
export const MAX_VIDEO_BYTES = 95 * 1024 * 1024;
export const MAX_POSTER_BYTES = 5 * 1024 * 1024;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export interface Recap {
  month: string;
  title: string;
  seconds: number | null;
  video: string;
  poster: string | null;
  updated: string;
}

/** One file that may be sent without the token: a video made somewhere that doesn't hold it. */
export interface Expected {
  sha256: string;
  bytes: number;
  seconds?: string;
  until: number;
}
export const EXPECT_MS = 60 * 60 * 1000;

/** Validate what the workflow says is coming, or null. */
export function parseExpected(body: unknown, maxBytes: number, now: number): Expected | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  const { sha256, bytes, seconds } = b;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes <= 0 || bytes > maxBytes) return null;
  const s = parseSeconds(seconds === undefined ? null : String(seconds));
  return { sha256, bytes, ...(s ? { seconds: s } : {}), until: now + EXPECT_MS };
}

/** `2026-12.mp4` → its month and kind, or null. Months 01 to 12 only. */
export function parseRecapName(name: string): { month: string; kind: "mp4" | "jpg" } | null {
  const m = /^(\d{4}-(0[1-9]|1[0-2]))\.(mp4|jpg)$/.exec(name);
  return m ? { month: m[1], kind: m[3] as "mp4" | "jpg" } : null;
}

/**
 * Where what is coming is noted, by file name: `…/recaps/expect/2026-12-<32 hex digits>.mp4`. The
 * digits are made from the token, because the bucket is public and nobody else needs to read it.
 */
export async function expectKey(name: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`recap file expect/${name}`)));
  const code = [...mac.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${RECAP_PREFIX}expect/${name.replace(".", `-${code}.`)}`;
}

/** A kept file's key → its month and kind, or null. A few files of 2027-01-01 have such digits in their name. */
export function parseRecapKey(key: string): { month: string; kind: "mp4" | "jpg" } | null {
  return key.startsWith(RECAP_PREFIX) ? parseRecapName(key.slice(RECAP_PREFIX.length).replace(/-[0-9a-f]{32}\./, ".")) : null;
}

export function monthTitle(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** Seconds of video, as the uploader sent them, or undefined when absent or nonsense. */
export function parseSeconds(v: string | null): string | undefined {
  if (v === null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 3600 ? String(Math.round(n * 10) / 10) : undefined;
}

/** The bucket's objects, turned into the TV's list: one entry per month that has a video. */
export function recapList(
  objects: { key: string; uploaded: Date; customMetadata?: Record<string, string> }[],
  mediaBase: string,
): Recap[] {
  const byMonth = new Map<string, { video?: (typeof objects)[number]; poster?: (typeof objects)[number] }>();
  for (const o of objects) {
    const parsed = parseRecapKey(o.key);
    if (!parsed) continue;
    const entry = byMonth.get(parsed.month) ?? {};
    const slot = parsed.kind === "mp4" ? "video" : "poster";
    // A month can have two copies for a while (see putRecap): the newer wins.
    const had = entry[slot];
    if (!had || o.uploaded > had.uploaded) entry[slot] = o;
    byMonth.set(parsed.month, entry);
  }
  const base = mediaBase.replace(/\/+$/, "");
  const url = (o: (typeof objects)[number]) => `${base}/${o.key}?v=${o.uploaded.getTime()}`;
  const out: Recap[] = [];
  for (const [month, { video, poster }] of byMonth) {
    if (!video) continue;
    const s = Number(video.customMetadata?.seconds);
    out.push({
      month,
      title: monthTitle(month),
      seconds: Number.isFinite(s) && s > 0 ? s : null,
      video: url(video),
      poster: poster ? url(poster) : null,
      updated: video.uploaded.toISOString(),
    });
  }
  return out.sort((a, b) => (a.month < b.month ? 1 : -1));
}
