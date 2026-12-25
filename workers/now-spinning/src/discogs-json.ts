/** Reading Discogs' answers: anything may be missing, so nothing here throws. */

import type { ListedTrack } from "./shelf.js";

export const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
export const arr = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.map(obj) : []);
export const text = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

export const names = (artists: unknown): string[] => [...new Set(arr(artists).map((a) => text(a.name)))].filter(Boolean);

/** A release's or master's tracks, with a medley's parts as tracks of their own. Headings aren't songs. */
export function trackList(release: unknown): ListedTrack[] {
  const flat = (list: unknown): ListedTrack[] =>
    arr(list).flatMap((t) => [
      ...(text(t.type_) === "heading" || !text(t.title) ? [] : [{ position: text(t.position), title: text(t.title), artists: names(t.artists) }]),
      ...flat(t.sub_tracks),
    ]);
  return flat(obj(release).tracklist);
}
