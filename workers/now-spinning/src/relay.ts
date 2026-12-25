/**
 * Discogs, asked through the Raspberry Pi at home.
 *
 * Discogs counts requests by IP address, and every Cloudflare Worker reaches it from one shared
 * address whose allowance other people's Workers use up: it answers this Worker 429, token or not
 * (measured 2026-12-25). So the listener on the Pi keeps a WebSocket open to the room, and makes the
 * requests from the house. The room hands it one request at a time by id; it hands back the answer.
 *
 *   to the Pi     {"id", "method", "path", "auth", "timeoutMs"}
 *   from the Pi   {"id", "status"} + newline + the body as Discogs sent it; status 0: no answer
 *
 * The body isn't inside the JSON, so the room passes it on without parsing it.
 * The Pi's side: now-spinning/pi/now_spinning/relay.py.
 */

/** Marks the Pi's socket among the displays'. */
export const RELAY = "relay";
/** For the answer to travel, on top of the time Discogs gets. */
const GRACE_MS = 3_000;
const OPEN = 1;

export interface RelayRequest {
  method: "GET" | "POST" | "DELETE";
  path: string;
  auth: string;
  timeoutMs: number;
}

/** `offline`: never sent, or a read the Pi dropped off during. `lost`: sent, and no answer came, so Discogs may have acted on it. */
export type RelayAnswer = { status: number; body: string } | "offline" | "lost";
export type Send = (req: RelayRequest) => Promise<RelayAnswer>;

/** The room's end: the Pi's socket, and the requests still waiting for an answer. */
export class Relay {
  private readonly waiting = new Map<string, { ws: WebSocket; method: string; done: (a: RelayAnswer) => void }>();

  constructor(private readonly ctx: DurableObjectState) {}

  private socket(): WebSocket | undefined {
    return this.ctx.getWebSockets(RELAY).find((ws) => ws.readyState === OPEN);
  }

  get online(): boolean {
    return !!this.socket();
  }

  /** The Pi connected. An older socket is one it has given up on. */
  accept(server: WebSocket): void {
    for (const old of this.ctx.getWebSockets(RELAY)) {
      try {
        old.close(1000, "replaced");
      } catch {
        // Already closed.
      }
    }
    this.ctx.acceptWebSocket(server, [RELAY]);
  }

  owns(ws: WebSocket): boolean {
    return this.ctx.getTags(ws).includes(RELAY);
  }

  send(req: RelayRequest): Promise<RelayAnswer> {
    const ws = this.socket();
    if (!ws) return Promise.resolve("offline");
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const done = (a: RelayAnswer) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(a);
      };
      const timer = setTimeout(() => done("lost"), req.timeoutMs + GRACE_MS);
      this.waiting.set(id, { ws, method: req.method, done });
      try {
        ws.send(JSON.stringify({ id, ...req }));
      } catch {
        done("offline");
      }
    });
  }

  /** A socket ended: what it was asked won't be answered. A read may as well never have been sent. */
  closed(ws: WebSocket): void {
    for (const w of [...this.waiting.values()]) if (w.ws === ws) w.done(w.method === "GET" ? "offline" : "lost");
  }

  message(data: string | ArrayBuffer): void {
    if (typeof data !== "string") return;
    const end = data.indexOf("\n");
    if (end < 0) return;
    let head: { id?: unknown; status?: unknown } | null;
    try {
      head = JSON.parse(data.slice(0, end));
    } catch {
      return;
    }
    const done = this.waiting.get(String(head?.id))?.done;
    if (!done) return; // Too late.
    const status = Number(head?.status);
    done(status >= 200 && status <= 599 ? { status, body: data.slice(end + 1) } : "lost");
  }
}

/** How the room's answer reaches the rest of the Worker: the body untouched, the rest in headers. */
const HEADER = "X-Relay";

export const toResponse = (a: RelayAnswer): Response =>
  typeof a === "string" ? new Response(null, { headers: { [HEADER]: a } }) : new Response(a.body, { headers: { [HEADER]: String(a.status) } });

export async function fromResponse(res: Response): Promise<RelayAnswer> {
  const said = res.headers.get(HEADER);
  if (said === "offline") return "offline";
  return res.ok && Number(said) ? { status: Number(said), body: await res.text() } : "lost";
}
