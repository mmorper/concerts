/**
 * Reads the owner's Discogs collection for the shelf (shelf.ts). Only ever GETs.
 *
 * Runs on the Worker's schedule. A run lists the collection if the last list is four hours old
 * (Discogs' terms: nothing shown may be over six hours behind), then reads a few of the track lists
 * still missing, then has the room match older plays against the fuller shelf. The first fill takes
 * a few hours; after that a run usually asks Discogs for nothing.
 *
 * Without DISCOGS_TOKEN it does nothing. The token gives full access to the owner's Discogs account,
 * so it stays in this Worker: never in a response, a log line or a display.
 */

import type { ListedRecord, ShelfStatus, TrackList } from "./shelf.js";

export const LIST_EVERY_MS = 4 * 60 * 60_000;
/** Discogs allows 60 requests a minute. */
const PACE_MS = 1100;
/** Keeps one run's parsing well inside the Worker's 100 ms of CPU. */
export const TRACKS_PER_RUN = 12;
const MAX_PAGES = 50;

/** The room, as this module needs it. */
export type RoomCall = (path: string, body?: unknown) => Promise<unknown>;

class DiscogsError extends Error {
  constructor(readonly status: number) {
    super(`Discogs answered ${status}`);
  }
}

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const arr = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.map(obj) : []);
const text = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/** One item of the collection's list, or null if it isn't vinyl (all the listener ever hears). */
export function listed(item: unknown): ListedRecord | null {
  const b = obj(obj(item).basic_information);
  const id = Number(b.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (!arr(b.formats).some((f) => /^(vinyl|lathe cut|flexi-disc)$/i.test(text(f.name)))) return null;
  return {
    id,
    master: Number(b.master_id) || null,
    title: text(b.title),
    artists: arr(b.artists).map((a) => text(a.name)).filter(Boolean),
    year: Number(b.year) || null,
  };
}

/** A release's tracks, with a medley's parts as tracks of their own. Headings aren't songs. */
export function trackList(release: unknown): { position: string; title: string }[] {
  const flat = (list: unknown): { position: string; title: string }[] =>
    arr(list).flatMap((t) => [
      ...(text(t.type_) === "heading" || !text(t.title) ? [] : [{ position: text(t.position), title: text(t.title) }]),
      ...flat(t.sub_tracks),
    ]);
  return flat(obj(release).tracklist);
}

export async function refreshShelf(
  token: string | undefined,
  room: RoomCall,
  nowMs = Date.now(),
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): Promise<void> {
  if (!token) return;
  let asked = false;
  const get = async (path: string): Promise<Record<string, unknown>> => {
    if (asked) await sleep(PACE_MS);
    asked = true;
    const res = await fetch(`https://api.discogs.com${path}`, {
      headers: { Authorization: `Discogs token=${token}`, "User-Agent": "NowSpinningShelf/1.0" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new DiscogsError(res.status);
    return obj(await res.json());
  };

  try {
    const status = (await room("/shelf")) as ShelfStatus;
    if (!status.listedAt || nowMs - Date.parse(status.listedAt) >= LIST_EVERY_MS) {
      const user = encodeURIComponent(text((await get("/oauth/identity")).username));
      const items: unknown[] = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        const body = await get(`/users/${user}/collection/folders/0/releases?per_page=100&page=${page}`);
        pages = Math.min(MAX_PAGES, Number(obj(body.pagination).pages) || 1);
        items.push(...arr(body.releases));
      }
      const records = items.map(listed).filter((r): r is ListedRecord => !!r);
      const { ok } = (await room("/shelf/list", records)) as { ok: boolean };
      if (!ok) console.error("now-spinning: the Discogs list had lost over half the shelf; kept the old one");
    }

    const lists: TrackList[] = [];
    let stopped: unknown = null;
    for (const id of (await room(`/shelf/missing?limit=${TRACKS_PER_RUN}`)) as number[]) {
      try {
        lists.push({ id, tracks: trackList(await get(`/releases/${id}`)) });
      } catch (e) {
        // Only an answer about this one release counts against it. Anything else ends the run.
        if (!(e instanceof DiscogsError && e.status === 404)) {
          stopped = e;
          break;
        }
        lists.push({ id, tracks: null });
      }
    }
    if (lists.length) await room("/shelf/tracks", lists);
    await room("/shelf/rematch", {});
    if (stopped) throw stopped;
  } catch (e) {
    // The status only: never a title, the username or the token.
    console.error(`now-spinning: shelf refresh stopped (${e instanceof DiscogsError ? e.message : "no answer"})`);
  }
}
