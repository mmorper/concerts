/**
 * The monthly recap videos, for the TV.
 *
 *   PUT /api/now-spinning/recaps/YYYY-MM.mp4   recap token    the video (sends X-Recap-Seconds)
 *   PUT /api/now-spinning/recaps/YYYY-MM.jpg   recap token    its poster still
 *   GET /api/now-spinning/recaps               display token  every recap, newest first
 *
 * The private repository's monthly workflow uploads them; they are kept in the media bucket
 * under `now-spinning/recaps/` and served from its public domain. A re-render overwrites the month,
 * so the list's URLs carry the upload time and a new copy isn't hidden by the CDN's cache.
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

/** `2026-12.mp4` → its month and kind, or null. Months 01 to 12 only. */
export function parseRecapName(name: string): { month: string; kind: "mp4" | "jpg" } | null {
  const m = /^(\d{4}-(0[1-9]|1[0-2]))\.(mp4|jpg)$/.exec(name);
  return m ? { month: m[1], kind: m[3] as "mp4" | "jpg" } : null;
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
    const parsed = parseRecapName(o.key.slice(RECAP_PREFIX.length));
    if (!o.key.startsWith(RECAP_PREFIX) || !parsed) continue;
    const entry = byMonth.get(parsed.month) ?? {};
    if (parsed.kind === "mp4") entry.video = o;
    else entry.poster = o;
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
