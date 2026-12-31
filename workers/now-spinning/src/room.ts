/**
 * The room: one Durable Object instance ("living-room") holding the current state and the
 * listener's health, and every display's WebSocket.
 *
 * A thin shell around room-logic.ts and play-log.ts. It stores three keys ("state", "listener",
 * and "log", the play log's cursor), writes the play log's two tables and the shelf's, broadcasts changes, and
 * keeps one alarm set to the earliest of its deadlines. WebSockets use hibernation, so
 * an idle evening with a display connected costs nothing.
 *
 * Spec: docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md §Behaviour
 */

import { shelfTokenOf, SUBPROTOCOL } from "./auth.js";
import { apply as applyLog, emptyCursor, exportYear, logSummary, monthSummary, SCHEMA, step, type LogCursor, type LogEvent } from "./play-log.js";
import { Relay, toResponse, type RelayRequest } from "./relay.js";
import { emptyListener, initialRoom, reduce, type Listener, type RoomEvent, type RoomState } from "./room-logic.js";
import type { Guess } from "./guess.js";
import { getMeta, matchSession, missingArtists, missingTracks, putArtists, putList, putTracks, rematch, setMeta, shelfStatus, SHELF_SCHEMA, withRecords, type ListedRecord, type TrackList } from "./shelf.js";
import { COVER_SEND_MS, shelfRows } from "./library.js";
import { recordOn, withRecordOn } from "./record-on.js";
import { added, addedSince, claim, failed, lookAgain, putCovers, putGuess, refreshHeard, shelfState, staleCovers, SUGGEST_SCHEMA, tidy, undone, wanted, type Answer, type Wanted } from "./suggest.js";
import type { NowSpinningState } from "./types.js";

export interface RoomEnv {
  DISPLAY_TZ?: string;
  /** Read only by shelfTokenOf: unless records can be added, the state says nothing of the shelf. */
  DISCOGS_TOKEN?: string;
  NOW_SPINNING_SHELF_TOKEN?: string;
  NOW_SPINNING_INGEST_TOKEN?: string;
  NOW_SPINNING_DISPLAY_TOKEN?: string;
  NOW_SPINNING_EXPORT_TOKEN?: string;
  NOW_SPINNING_RECAP_TOKEN?: string;
}

/** A guess with no outcome after this long (the Worker died) may be made again. */
const GUESS_MS = 3 * 60_000;

export const ONLINE_MS = 15 * 60_000;

/**
 * The heartbeat. Displays send "ping" every 30 s; the runtime answers "pong" itself, without
 * waking the object, so it costs nothing. A display that hears no pong treats its socket as dead
 * and reconnects: a home network can drop an idle connection silently, which would otherwise
 * leave an old song on an OLED screen that is being kept awake.
 */
export const PING = "ping";
export const PONG = "pong";

export class NowSpinningRoom {
  private readonly relay: Relay;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: RoomEnv,
  ) {
    this.relay = new Relay(ctx);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    // The play log's tables. Like every play log write, a failure here must not take the room down.
    try {
      ctx.storage.sql.exec(SCHEMA);
    } catch {
      console.error("now-spinning: play log setup failed");
    }
    // The shelf's tables, apart from the log's: a failure here must not touch the log either.
    try {
      ctx.storage.sql.exec(SHELF_SCHEMA);
      ctx.storage.sql.exec(SUGGEST_SCHEMA);
    } catch {
      console.error("now-spinning: shelf setup failed");
    }
  }

  private tz(): string {
    return this.env.DISPLAY_TZ || "America/Los_Angeles";
  }

  private async load(nowMs: number): Promise<{ room: RoomState; listener: Listener }> {
    const room = (await this.ctx.storage.get<RoomState>("state")) ?? initialRoom(new Date(nowMs).toISOString());
    const listener = (await this.ctx.storage.get<Listener>("listener")) ?? emptyListener();
    return { room, listener };
  }

  private message(room: RoomState, nowMs: number): NowSpinningState {
    const msg: NowSpinningState = { ...this.onRecord(room, nowMs), now: new Date(nowMs).toISOString() };
    if (!shelfTokenOf(this.env)) return msg;
    try {
      return { ...msg, shelf: shelfState(this.ctx.storage.sql, nowMs) };
    } catch {
      // The song matters more than the shelf.
      console.error("now-spinning: reading the shelf failed");
      return msg;
    }
  }

  /** The state, with the record that is on. */
  private onRecord(room: RoomState, nowMs: number): RoomState["state"] {
    if (room.state.kind === "idle") return room.state;
    try {
      return withRecordOn(room, recordOn(this.ctx.storage.sql, nowMs, COVER_SEND_MS));
    } catch {
      // The song goes out as it was looked up.
      console.error("now-spinning: naming the record failed");
      return room.state;
    }
  }

  /** The shelf changed: send the displays the state again. */
  private async pushShelf(): Promise<void> {
    const nowMs = Date.now();
    this.broadcast(this.message((await this.load(nowMs)).room, nowMs));
  }

  private async apply(ev: RoomEvent, nowMs = Date.now()): Promise<NowSpinningState> {
    const { room, listener } = await this.load(nowMs);
    const out = reduce(room, listener, ev, nowMs, this.tz());
    await this.ctx.storage.put({ state: out.room, listener: out.listener });
    await this.log(ev, room, out.room, nowMs);
    if (out.alarmAt) await this.ctx.storage.setAlarm(out.alarmAt);
    else await this.ctx.storage.deleteAlarm();
    const msg = this.message(out.room, nowMs);
    if (out.push) this.broadcast(msg);
    return msg;
  }

  /**
   * Record the event in the play log. A failure here must never cost the screen its update, so
   * it's caught, and the log says only that it failed: never a song.
   */
  private async log(ev: RoomEvent, before: RoomState, after: RoomState, nowMs: number): Promise<void> {
    let le: LogEvent | null = null;
    if (ev.event === "track") le = ev.play ? { event: "track", key: ev.key, play: ev.play } : null;
    else if (ev.event === "gap" || ev.event === "unmatched" || ev.event === "stopped") le = { event: ev.event };
    else if (ev.event === "alarm" && before.state.kind !== "idle" && after.state.kind === "idle") {
      le = { event: "lapsed", at: before.lastIngestAt ?? new Date(nowMs).toISOString() };
    }
    if (!le) return;
    try {
      const cursor = (await this.ctx.storage.get<LogCursor>("log")) ?? emptyCursor();
      const out = step(cursor, le, new Date(nowMs).toISOString());
      if (!out.ops.length && JSON.stringify(out.cursor) === JSON.stringify(cursor)) return;
      this.ctx.storage.transactionSync(() => applyLog(this.ctx.storage.sql, out.ops, this.tz()));
      await this.ctx.storage.put("log", out.cursor);
      if (out.ops.some((o) => o.op === "openPlay" || o.op === "improvePlay")) this.matchLatest();
      if (out.ops.length) this.lookLater();
    } catch {
      console.error("now-spinning: play log write failed");
    }
  }

  /** Say which records this session's plays came from. The log is already saved; this may fail. */
  private matchLatest(): void {
    try {
      this.ctx.storage.transactionSync(() => matchSession(this.ctx.storage.sql));
    } catch {
      console.error("now-spinning: matching a play to the shelf failed");
    }
  }

  /** Have the schedule look for a record that isn't on the shelf. */
  private lookLater(): void {
    try {
      lookAgain(this.ctx.storage.sql);
      refreshHeard(this.ctx.storage.sql);
    } catch {
      console.error("now-spinning: noting a new song for the shelf failed");
    }
  }

  /** The schedule's calls, and the TV's answers (discogs.ts). index.ts never routes a request from outside to these. */
  private async shelf(req: Request, url: URL): Promise<Response> {
    const sql = this.ctx.storage.sql;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const write = <T>(fn: () => T): T => this.ctx.storage.transactionSync(fn);
    if (req.method === "GET") {
      switch (url.pathname) {
        case "/shelf":
          if (write(() => tidy(sql, nowMs))) await this.pushShelf();
          return json({ ...shelfStatus(sql), listTriedAt: getMeta(sql, "list_tried_at"), relay: this.relay.online });
        case "/shelf/missing":
          return json(missingTracks(sql, Number(url.searchParams.get("limit")) || 1));
        case "/shelf/artists":
          return json(missingArtists(sql, Number(url.searchParams.get("limit")) || 1));
        case "/shelf/library":
          return json(shelfRows(sql, nowMs));
        case "/shelf/wanted":
          // One guess at a time: a slow one may still be going when the next run starts.
          if (nowMs - Date.parse(getMeta(sql, "guessing_since") ?? "") < GUESS_MS) return json(null);
          return json(
            write(() => {
              const w = wanted(sql, nowMs);
              if (w) setMeta(sql, "guessing_since", nowIso);
              return w;
            }),
          );
        case "/shelf/stale":
          return json(staleCovers(sql, nowMs));
      }
      return new Response("Not found", { status: 404 });
    }

    const body = await req.json();
    const { id } = body as { id: number };
    switch (url.pathname) {
      case "/shelf/listing":
        write(() => setMeta(sql, "list_tried_at", nowIso));
        return json({ ok: true });
      case "/shelf/list": {
        const { records, startedAt } = body as { records: ListedRecord[]; startedAt: string };
        const before = shelfStatus(sql).records;
        const ok = write(() => putList(sql, records, nowIso, addedSince(sql, startedAt)));
        if (shelfStatus(sql).records !== before) await this.pushShelf();
        return json({ ok });
      }
      case "/shelf/tracks":
        write(() => (putTracks(sql, body as TrackList[]), lookAgain(sql)));
        return json({ ok: true });
      case "/shelf/artists":
        write(() => putArtists(sql, (body as { artists: { id: number; person: boolean | null }[] }).artists));
        return json({ ok: true });
      case "/shelf/rematch":
        return json({ more: write(() => rematch(sql)) });
      case "/shelf/guess": {
        const { want, guess } = body as { want: Wanted; guess: Guess | null | "failed" | "unasked" };
        // "unasked": the Pi dropped off, so this guess is still to be made.
        const news = write(() => (setMeta(sql, "guessing_since", null), guess !== "unasked" && putGuess(sql, want, guess, nowIso)));
        if (news) await this.pushShelf();
        return json({ ok: true });
      }
      case "/shelf/covers":
        write(() => putCovers(sql, id, (body as { covers: (string | null)[] }).covers, nowIso));
        await this.pushShelf();
        return json({ ok: true });
      case "/shelf/claim": {
        const c = write(() => claim(sql, body as Answer, nowMs));
        if (c.do === "nothing" && c.status === 200) await this.pushShelf();
        return json(c.do === "nothing" && c.undo !== undefined ? { ...c, count: shelfState(sql, nowMs).count } : c);
      }
      case "/shelf/added":
        write(() => added(sql, id, (body as { instance: number | null }).instance, nowIso));
        await this.pushShelf();
        return json({ count: shelfState(sql, nowMs).count });
      case "/shelf/undone":
        write(() => undone(sql, id));
        await this.pushShelf();
        return json({ count: shelfState(sql, nowMs).count });
      case "/shelf/failed":
        write(() => failed(sql, id));
        return json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }

  private broadcast(msg: NowSpinningState): void {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (this.relay.owns(ws)) continue;
      try {
        ws.send(text);
      } catch {
        // A socket that's gone away; the runtime tidies it up.
      }
    }
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const nowMs = Date.now();

    if (url.pathname === "/ingest" && req.method === "POST") {
      const ev = (await req.json()) as RoomEvent;
      return json(await this.apply(ev, nowMs));
    }

    if (url.pathname === "/state") {
      const { room } = await this.load(nowMs);
      return json(this.message(room, nowMs));
    }

    if (url.pathname === "/health") {
      const { listener } = await this.load(nowMs);
      const online = !!listener.lastSeenAt && nowMs - Date.parse(listener.lastSeenAt) < ONLINE_MS;
      let log: ReturnType<typeof logSummary> | null = null;
      try {
        log = logSummary(this.ctx.storage.sql, nowMs, this.tz());
      } catch {
        // The play log is unreadable: say so with null, and keep the listener's health.
      }
      let shelf: ReturnType<typeof shelfStatus> | null = null;
      try {
        shelf = shelfStatus(this.ctx.storage.sql);
      } catch {
        // Counts and a time only, like the log's; null if unreadable.
      }
      // relay: the Pi is connected to ask Discogs for the shelf (relay.ts).
      return json({ online, ...listener, log, shelf, relay: this.relay.online });
    }

    if (url.pathname === "/month") {
      try {
        return json(monthSummary(this.ctx.storage.sql, nowMs, this.tz()));
      } catch {
        return json({ error: "play log unavailable" }, 503);
      }
    }

    if (url.pathname === "/plays") {
      const year = url.searchParams.get("year") ?? "";
      const n = (k: string) => Math.max(0, Number.parseInt(url.searchParams.get(k) ?? "0", 10) || 0);
      try {
        const page = exportYear(this.ctx.storage.sql, year, n("afterPlay"), n("afterSession"));
        try {
          page.plays = withRecords(this.ctx.storage.sql, page.plays);
        } catch {
          console.error("now-spinning: exporting without records");
        }
        return json(page);
      } catch {
        return json({ error: "play log unavailable" }, 503);
      }
    }

    // Waits for the Pi, and answers with what Discogs said.
    if (url.pathname === "/relay" && req.method === "POST") return toResponse(await this.relay.send((await req.json()) as RelayRequest));

    if (url.pathname === "/relay" && req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      this.relay.accept(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/shelf" || url.pathname.startsWith("/shelf/")) return this.shelf(req, url);

    if (url.pathname === "/ws" && req.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      const { room } = await this.load(nowMs);
      server.send(JSON.stringify(this.message(room, nowMs)));
      const headers: Record<string, string> = {};
      if (url.searchParams.get("subprotocol") === "1") headers["Sec-WebSocket-Protocol"] = SUBPROTOCOL;
      return new Response(null, { status: 101, webSocket: client, headers });
    }

    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    await this.apply({ event: "alarm" });
  }

  // Displays only listen. Anything they send is ignored; what the Pi sends is Discogs' answers.
  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (this.relay.owns(ws)) this.relay.message(data);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.relay.closed(ws);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.relay.closed(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
