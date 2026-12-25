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

import type { ListedRecord, ListedTrack, ShelfStatus, TrackList } from "./shelf.js";

export const LIST_EVERY_MS = 4 * 60 * 60_000;
/** Discogs allows 60 requests a minute. */
const PACE_MS = 1100;
/** Keeps one run's parsing well inside the Worker's 100 ms of CPU. */
export const TRACKS_PER_RUN = 12;
const MAX_PAGES = 50;

/** The room, as this module needs it. */
export type RoomCall = (path: string, body?: unknown) => Promise<unknown>;

class DiscogsError extends Error {
  constructor(readonly status: number | string) {
    super(`Discogs answered ${status}`);
  }
}

class RoomError extends Error {}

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
    artists: names(b.artists),
    year: Number(b.year) || null,
  };
}

const names = (artists: unknown): string[] => arr(artists).map((a) => text(a.name)).filter(Boolean);

/** A release's tracks, with a medley's parts as tracks of their own. Headings aren't songs. */
export function trackList(release: unknown): ListedTrack[] {
  const flat = (list: unknown): ListedTrack[] =>
    arr(list).flatMap((t) => [
      ...(text(t.type_) === "heading" || !text(t.title) ? [] : [{ position: text(t.position), title: text(t.title), artists: names(t.artists) }]),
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

  const inRoom: RoomCall = async (path, body) => {
    try {
      return await room(path, body);
    } catch {
      throw new RoomError("the room failed");
    }
  };

  try {
    const status = (await inRoom("/shelf")) as ShelfStatus;
    if (!status.listedAt || nowMs - Date.parse(status.listedAt) >= LIST_EVERY_MS) {
      const user = encodeURIComponent(text((await get("/oauth/identity")).username));
      const items: unknown[] = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        const body = await get(`/users/${user}/collection/folders/0/releases?per_page=100&page=${page}`);
        const { pages: of, items: total } = obj(body.pagination);
        items.push(...arr(body.releases));
        pages = Math.min(MAX_PAGES, Number(of));
        // A short list would mark the rest of the shelf as gone.
        if (!(page < pages) && items.length !== total) throw new DiscogsError("with an incomplete list");
      }
      const records = items.map(listed).filter((r): r is ListedRecord => !!r);
      const { ok } = (await inRoom("/shelf/list", records)) as { ok: boolean };
      if (!ok) console.error("now-spinning: the Discogs list had lost over half the shelf; kept the old one");
    }

    const lists: TrackList[] = [];
    let stopped: unknown = null;
    let failed = 0;
    for (const id of (await inRoom(`/shelf/missing?limit=${TRACKS_PER_RUN}`)) as number[]) {
      try {
        lists.push({ id, tracks: trackList(await get(`/releases/${id}`)) });
      } catch (e) {
        // Too fast, or a refused token: nothing to do with this release, so it doesn't count
        // against it. Otherwise it does, and it goes to the back of the queue. Two in one run looks
        // like an outage.
        const about = !(e instanceof DiscogsError && [401, 403, 429].includes(Number(e.status)));
        if (about) lists.push({ id, tracks: null });
        if (!about || ++failed === 2) {
          stopped = e;
          break;
        }
      }
    }
    if (lists.length) await inRoom("/shelf/tracks", lists);
    await inRoom("/shelf/rematch", {});
    if (stopped) throw stopped;
  } catch (e) {
    // The status only: never a title, the username or the token.
    console.error(`now-spinning: shelf refresh stopped (${e instanceof DiscogsError || e instanceof RoomError ? e.message : "no answer from Discogs"})`);
  }
}
