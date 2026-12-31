/**
 * The owner's Discogs account: reads his collection for the shelf (shelf.ts), looks up records that
 * aren't in it (guess.ts), and adds one, or takes it back out, when he says so on the TV.
 *
 * The schedule runs every minute and does one job: list the collection if the last list is four
 * hours old (Discogs' terms: nothing shown may be over six hours behind); else read a few of the
 * track lists still missing; else guess at a record that was played and isn't on the shelf; else
 * read again the covers of offers still waiting; else ask which of the shelf's artists are people, to
 * file them by surname. Most runs ask Discogs for nothing.
 *
 * Every request goes out through the Raspberry Pi at home (relay.ts says why), so while the Pi isn't
 * connected the schedule waits and an answer from the TV fails.
 *
 * Without DISCOGS_TOKEN it does nothing. The token gives full access to the owner's Discogs account:
 * only the Pi is ever handed it, a request at a time, and it is never in a response, a log line or a
 * display. Only `answer` ever
 * changes anything there: it can add a release to his collection, and remove the very copy it added.
 */

import { arr, names, obj, text, trackList } from "./discogs-json.js";
import { coverOf, guess, type Guess } from "./guess.js";
import type { Send } from "./relay.js";
import type { ListedRecord, ShelfStatus, TrackList } from "./shelf.js";
import type { Answer, Claim, Wanted } from "./suggest.js";

export { trackList };

export const LIST_EVERY_MS = 4 * 60 * 60_000;
/** After a list that failed or was refused. */
const LIST_RETRY_MS = 15 * 60_000;
/** Discogs allows 60 requests a minute. */
const PACE_MS = 1100;
/** Keeps one run's parsing well inside the Worker's 100 ms of CPU. */
export const TRACKS_PER_RUN = 12;
const MAX_PAGES = 50;
/** Where Discogs puts a release added without choosing a folder: "Uncategorized". */
const FOLDER = 1;

/** The room, as this module needs it. */
export type RoomCall = (path: string, body?: unknown) => Promise<unknown>;

class DiscogsError extends Error {
  constructor(readonly status: number | string) {
    super(`Discogs answered ${status}`);
  }
}

/** The Pi isn't connected, so nothing was done. */
class OfflineError extends DiscogsError {
  constructor() {
    super("nothing: the Pi isn't connected");
  }
}

class RoomError extends Error {}

/** What went wrong, for the log: never a title, the username or the token. */
const why = (e: unknown) => (e instanceof DiscogsError || e instanceof RoomError ? e.message : "no answer from Discogs");

function client(token: string, send: Send) {
  return async (method: "GET" | "POST" | "DELETE", path: string, timeoutMs = 20_000): Promise<Record<string, unknown>> => {
    const res = await send({ method, path, auth: `Discogs token=${token}`, timeoutMs });
    if (res === "offline") throw new OfflineError();
    if (res === "lost") throw new Error("no answer");
    if (res.status > 299) throw new DiscogsError(res.status);
    return res.status === 204 ? {} : obj(JSON.parse(res.body));
  };
}

const guarded =
  (room: RoomCall): RoomCall =>
  async (path, body) => {
    try {
      return await room(path, body);
    } catch {
      throw new RoomError("the room failed");
    }
  };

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
    artistId: Number(arr(b.artists)[0]?.id) || null,
    cover: /^https:/.test(text(b.cover_image)) ? text(b.cover_image) : null,
  };
}

/** Whether Discogs' page for an artist is about one person, who is filed by surname. */
export const isPerson = (artist: unknown): boolean => {
  const a = obj(artist);
  return !arr(a.members).length && (!!text(a.realname) || arr(a.groups).length > 0);
};

/** One run of the schedule. `offers`: also look for records to add (the shelf token is set). */
export async function refreshShelf(
  token: string | undefined,
  room: RoomCall,
  send: Send,
  offers = false,
  nowMs = Date.now(),
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): Promise<void> {
  if (!token) return;
  const call = client(token, send);
  let asked = false;
  const get = async (path: string): Promise<Record<string, unknown>> => {
    if (asked) await sleep(PACE_MS);
    asked = true;
    return call("GET", path);
  };
  const inRoom = guarded(room);

  try {
    const status = (await inRoom("/shelf")) as ShelfStatus & { listTriedAt?: string | null; relay: boolean };
    if (!status.relay) {
      // Matching plays to the records already here needs nothing from Discogs.
      await inRoom("/shelf/rematch", {});
      return;
    }
    const since = (iso: string | null | undefined) => (iso ? nowMs - Date.parse(iso) : Infinity);
    if (since(status.listedAt) >= LIST_EVERY_MS && since(status.listTriedAt) >= LIST_RETRY_MS) {
      await inRoom("/shelf/listing", {});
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
      const { ok } = (await inRoom("/shelf/list", { records, startedAt: new Date(nowMs).toISOString() })) as { ok: boolean };
      if (!ok) console.error("now-spinning: the Discogs list had lost over half the shelf; kept the old one");
      return;
    }

    /** Read these pages one at a time. A page that can't be read is null. */
    const readAll = async <T>(ids: number[], path: (id: number) => string, read: (page: unknown) => T) => {
      const got: { id: number; is: T | null }[] = [];
      let failed = 0;
      for (const id of ids) {
        try {
          got.push({ id, is: read(await get(path(id))) });
        } catch (e) {
          // Too fast, a refused token, or the Pi gone: nothing to do with this page, so it doesn't count
          // against it. Otherwise it does, and it goes to the back of the queue. Two in one run looks
          // like an outage.
          const about = !(e instanceof OfflineError || (e instanceof DiscogsError && [401, 403, 429].includes(Number(e.status))));
          if (about) got.push({ id, is: null });
          if (!about || ++failed === 2) return { got, stopped: e };
        }
      }
      return { got, stopped: null };
    };

    const missing = (await inRoom(`/shelf/missing?limit=${TRACKS_PER_RUN}`)) as number[];
    const { got, stopped } = await readAll(missing, (id) => `/releases/${id}`, trackList);
    if (got.length) await inRoom("/shelf/tracks", got.map(({ id, is }): TrackList => ({ id, tracks: is })));
    const { more } = (await inRoom("/shelf/rematch", {})) as { more: boolean };
    if (stopped) throw stopped;
    if (asked || more) return;
    if (offers && (await lookForOffers(inRoom, get))) return;

    const unknown = (await inRoom(`/shelf/artists?limit=${TRACKS_PER_RUN}`)) as number[];
    const people = await readAll(unknown, (id) => `/artists/${id}`, isPerson);
    if (people.got.length) await inRoom("/shelf/artists", { artists: people.got.map(({ id, is }) => ({ id, person: is })) });
    if (people.stopped) throw people.stopped;
  } catch (e) {
    console.error(`now-spinning: shelf refresh stopped (${why(e)})`);
  }
}

/** Guess at one record to add, or read one offer's covers again. Returns whether there was either to do. */
async function lookForOffers(inRoom: RoomCall, get: (path: string) => Promise<Record<string, unknown>>): Promise<boolean> {
  const want = (await inRoom("/shelf/wanted")) as Wanted | null;
  if (want) {
    let found: Guess | null | "failed" | "unasked" = "failed";
    let error: unknown = null;
    try {
      found = await guess(get, want.artist, want.songs, want.owned, want.skip);
    } catch (e) {
      error = e;
      if (e instanceof OfflineError) found = "unasked";
    }
    await inRoom("/shelf/guess", { want, guess: found });
    if (error) throw error;
    return true;
  }
  const stale = (await inRoom("/shelf/stale")) as { id: number; paths: string[] } | null;
  if (stale) {
    const covers: (string | null)[] = [];
    for (const path of stale.paths) {
      covers.push(
        await get(path).then(coverOf, (e) => {
          // A cover that can't be read is dropped: the TV draws a sleeve instead. If the Pi has
          // gone, the ones showing stay until they're too old.
          if (e instanceof OfflineError) throw e;
          return null;
        }),
      );
    }
    await inRoom("/shelf/covers", { id: stale.id, covers });
  }
  return !!stale;
}

/**
 * A release's title, act and track list as Discogs has them, for the listener to learn its sides by
 * (now-spinning/pi/now_spinning/learn.py). It comes through here because Discogs answers nobody without
 * a token, and the Pi doesn't keep one.
 */
export async function release(token: string, send: Send, id: number): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const { title, artists, tracklist } = await client(token, send)("GET", `/releases/${id}`, ANSWER_TIMEOUT_MS);
    return { status: 200, body: { title, artists, tracklist } };
  } catch (e) {
    if (e instanceof DiscogsError && e.status === 404) return { status: 404, body: { error: "no such release" } };
    console.error(`now-spinning: reading a release failed (${why(e)})`);
    return { status: 502, body: { error: "discogs" } };
  }
}

/** Seconds matter here: he's looking at the TV. */
const ANSWER_TIMEOUT_MS = 10_000;

/**
 * Carry out his answer. The room decides whether it may happen, and reserves it; Discogs is told;
 * the room records it. If Discogs doesn't do it, the offer goes back to where it was. An add first
 * checks for the release, so trying again after a lost reply can't add it twice.
 */
export async function answer(token: string, room: RoomCall, send: Send, a: Answer): Promise<{ status: number; body: Record<string, unknown> }> {
  const inRoom = guarded(room);
  const say = (status: number, body: Record<string, unknown>) => ({ status, body });
  let c: Claim & { count?: number };
  try {
    c = (await inRoom("/shelf/claim", a)) as Claim;
  } catch {
    return say(502, { error: "room" });
  }
  if (c.do === "nothing") return say(c.status, c.error ? { error: c.error } : { ok: true, undo: c.undo, count: c.count });

  const call = client(token, send);
  try {
    const user = encodeURIComponent(text((await call("GET", "/oauth/identity", ANSWER_TIMEOUT_MS)).username));
    if (!user) throw new DiscogsError("with no username");
    if (c.do === "undo") {
      await call("DELETE", `/users/${user}/collection/folders/${FOLDER}/releases/${c.release}/instances/${c.instance}`, ANSWER_TIMEOUT_MS).catch((e) => {
        // Already gone is what he wanted.
        if (!(e instanceof DiscogsError && e.status === 404)) throw e;
      });
      return say(200, { ok: true, ...obj(await inRoom("/shelf/undone", { id: a.id })) });
    }
    const { release } = c;
    const copies = async () => arr((await call("GET", `/users/${user}/collection/releases/${release}`, ANSWER_TIMEOUT_MS)).releases);
    let instance: number | null = null;
    if (!(await copies()).length) {
      const made = await call("POST", `/users/${user}/collection/folders/${FOLDER}/releases/${release}`, ANSWER_TIMEOUT_MS).catch(async (e) => {
        // No reply isn't a no: there was no copy a moment ago, so one there now is this add's.
        const [copy] = e instanceof DiscogsError ? [] : await copies().catch(() => []);
        if (!copy) throw e;
        return copy;
      });
      instance = Number(made.instance_id) || null;
    }
    return say(200, { ok: true, undo: instance !== null, ...obj(await inRoom("/shelf/added", { id: a.id, instance })) });
  } catch (e) {
    console.error(`now-spinning: a shelf ${c.do} failed (${why(e)})`);
    // If the room is what failed, its reservation runs out by itself.
    if (!(e instanceof RoomError)) await room("/shelf/failed", { id: a.id }).catch(() => {});
    return say(502, { error: "discogs" });
  }
}
