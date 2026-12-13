import { describe, it, expect, vi, afterEach } from "vitest";
import {
  NOW_SPINNING_HEALTH_URL,
  SYNDICATION_PAUSE_URL,
  fetchSyndicationPaused,
  probeListener,
  runWatchdog,
  watchdogFindings,
  type ListenerProbe,
  type WatchdogInputs,
} from "./watchdog.js";
import type { DashboardSnapshot } from "./index.js";
import worker from "./index.js";

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse("2026-12-04T06:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const allOk: DashboardSnapshot["sourceStatus"] = {
  cloudflare: "ok", spend: "ok", ask: "ok", ga: "ok", mcp: "ok", archiveHealth: "ok",
  topics: "ok", trends: "ok", github: "ok", monitoring: "ok", syndication: "ok",
};

function snap(over: {
  syndicationAt?: number | null;
  syndicationPaused?: boolean;
  lastBuildAt?: number | null;
  status?: Partial<DashboardSnapshot["sourceStatus"]>;
  fetchErrors?: string[];
} = {}): DashboardSnapshot {
  const syAt = over.syndicationAt === undefined ? NOW - 10 * H : over.syndicationAt;
  const buildAt = over.lastBuildAt === undefined ? NOW - 3 * D : over.lastBuildAt;
  return {
    refreshedAt: iso(NOW),
    sourceStatus: { ...allOk, ...over.status },
    fetchErrors: over.fetchErrors ?? [],
    syndication: syAt === null ? null : {
      generatedAt: iso(syAt), paused: over.syndicationPaused ?? false,
      ledger: { total: 0, posted: 0, seeded: 0, retracted: 0 }, channels: [], daysSinceLastPost: {},
    },
    archiveHealth: buildAt === null ? null : { lastBuildAt: iso(buildAt) },
  } as unknown as DashboardSnapshot;
}

const online: ListenerProbe = { kind: "ok", lastSeenAt: iso(NOW - 5 * 60_000), recognizer: "ok" };

function inputs(over: Partial<WatchdogInputs> = {}): WatchdogInputs {
  return { snapshot: snap(), yesterday: snap(), syndicationPaused: false, listener: online, ...over };
}
const keys = (i: WatchdogInputs) => watchdogFindings(i, NOW).map((f) => f.key);

describe("watchdogFindings", () => {
  it("is quiet when everything is healthy", () => {
    expect(watchdogFindings(inputs(), NOW)).toEqual([]);
  });

  describe("syndication health stale (72 h)", () => {
    it("stays quiet at 71 h and fires at 73 h", () => {
      expect(keys(inputs({ snapshot: snap({ syndicationAt: NOW - 71 * H }) }))).toEqual([]);
      expect(keys(inputs({ snapshot: snap({ syndicationAt: NOW - 73 * H }) }))).toEqual(["watchdog:syndication-stale"]);
    });

    it("stays quiet while the repo's kill switch is engaged", () => {
      expect(keys(inputs({ snapshot: snap({ syndicationAt: NOW - 10 * D }), syndicationPaused: true }))).toEqual([]);
    });

    it("stays quiet while the health file itself says paused", () => {
      expect(keys(inputs({ snapshot: snap({ syndicationAt: NOW - 10 * D, syndicationPaused: true }) }))).toEqual([]);
    });

    /** An unreadable switch must never silence a real alert. */
    it("still fires when the switch couldn't be read", () => {
      expect(keys(inputs({ snapshot: snap({ syndicationAt: NOW - 4 * D }), syndicationPaused: null })))
        .toEqual(["watchdog:syndication-stale"]);
    });

    it("says nothing when there is no health file (the source rule covers a failed fetch)", () => {
      expect(keys(inputs({ snapshot: snap({ syndicationAt: null }) }))).toEqual([]);
    });
  });

  describe("data refresh stale (9 days)", () => {
    it("stays quiet at 8 days and fires at 10", () => {
      expect(keys(inputs({ snapshot: snap({ lastBuildAt: NOW - 8 * D }) }))).toEqual([]);
      const f = watchdogFindings(inputs({ snapshot: snap({ lastBuildAt: NOW - 10 * D }) }), NOW);
      expect(f.map((x) => x.key)).toEqual(["watchdog:data-stale"]);
      expect(f[0].text).toContain("10 days");
    });

    it("keeps the key while the day count climbs", () => {
      const k = (days: number) => watchdogFindings(inputs({ snapshot: snap({ lastBuildAt: NOW - days * D }) }), NOW)[0];
      expect(k(10).key).toBe(k(14).key);
      expect(k(10).text).not.toBe(k(14).text);
    });
  });

  describe("Now Spinning listener", () => {
    const seen = (agoMs: number, recognizer: string | null = "ok"): ListenerProbe =>
      ({ kind: "ok", lastSeenAt: iso(NOW - agoMs), recognizer });

    it("stays quiet at 23 h offline and fires at 25 h", () => {
      expect(keys(inputs({ listener: seen(23 * H) }))).toEqual([]);
      expect(keys(inputs({ listener: seen(25 * H) }))).toEqual(["watchdog:listener-offline"]);
    });

    it("never fires for a listener never seen", () => {
      expect(keys(inputs({ listener: { kind: "ok", lastSeenAt: null, recognizer: null } }))).toEqual([]);
    });

    it("never fires when no display token is configured", () => {
      expect(keys(inputs({ listener: { kind: "not_configured" } }))).toEqual([]);
    });

    it("fires when the recognizer reports failing", () => {
      expect(keys(inputs({ listener: seen(5 * 60_000, "failing") }))).toEqual(["watchdog:recognizer-failing"]);
    });

    it("reports only offline when an offline listener last said failing", () => {
      expect(keys(inputs({ listener: seen(2 * D, "failing") }))).toEqual(["watchdog:listener-offline"]);
    });

    it("makes a failed health fetch a finding", () => {
      const f = watchdogFindings(inputs({ listener: { kind: "error", error: "HTTP 503" } }), NOW);
      expect(f).toEqual([{ key: "watchdog:listener-health-unreadable", text: expect.stringContaining("HTTP 503") }]);
    });
  });

  describe("dashboard sources (two days running)", () => {
    const ghDown = snap({ status: { github: "error" }, fetchErrors: ["GitHub unavailable — GitHub 401"] });

    it("does not fire on one day of errors", () => {
      expect(keys(inputs({ snapshot: ghDown, yesterday: snap() }))).toEqual([]);
    });

    it("fires on two days running, with today's error", () => {
      const f = watchdogFindings(inputs({ snapshot: ghDown, yesterday: snap({ status: { github: "error" } }) }), NOW);
      expect(f).toEqual([{ key: "watchdog:source:github", text: expect.stringContaining("GitHub 401") }]);
    });

    it("does not fire without yesterday's snapshot", () => {
      expect(keys(inputs({ snapshot: ghDown, yesterday: null }))).toEqual([]);
    });

    it("does not double-report spend, which fails with ask", () => {
      const both = { ask: "error", spend: "error" } as const;
      expect(keys(inputs({ snapshot: snap({ status: both }), yesterday: snap({ status: both }) })))
        .toEqual(["watchdog:source:ask"]);
    });

    it("ignores not_configured", () => {
      const off = { ga: "not_configured" } as const;
      expect(keys(inputs({ snapshot: snap({ status: off }), yesterday: snap({ status: off }) }))).toEqual([]);
    });
  });
});

// ── the fetches and the report ─────────────────────────────────────────────────────────────────

function fakeKv(seed: Record<string, unknown> = {}) {
  const store = new Map<string, string>(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    get: vi.fn(async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    }),
    put: vi.fn(async (key: string, value: string) => void store.set(key, value)),
    delete: vi.fn(async (key: string) => void store.delete(key)),
  };
}

function fakeMail() {
  const sent: Array<{ subject: string; text: string }> = [];
  return { sent, binding: { send: vi.fn(async (m: { subject: string; text: string }) => void sent.push(m)) } };
}

function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route();
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchSyndicationPaused", () => {
  it("reads paused: true", async () => {
    stubFetch({ [SYNDICATION_PAUSE_URL]: () => Response.json({ paused: true, reason: "x" }) });
    expect(await fetchSyndicationPaused()).toBe(true);
  });
  it("treats a missing file as active", async () => {
    stubFetch({ [SYNDICATION_PAUSE_URL]: () => new Response("", { status: 404 }) });
    expect(await fetchSyndicationPaused()).toBe(false);
  });
  it("is null (unknown) on an error, so it never silences an alert", async () => {
    stubFetch({ [SYNDICATION_PAUSE_URL]: () => new Response("", { status: 500 }) });
    expect(await fetchSyndicationPaused()).toBeNull();
    stubFetch({ [SYNDICATION_PAUSE_URL]: () => { throw new Error("down"); } });
    expect(await fetchSyndicationPaused()).toBeNull();
  });
});

describe("probeListener", () => {
  it("sends the display token and reads lastSeenAt and recognizer", async () => {
    const f = stubFetch({ [NOW_SPINNING_HEALTH_URL]: () => Response.json({ online: true, lastSeenAt: "2026-12-04T05:59:00Z", recognizer: "ok" }) });
    const out = await probeListener({ NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never);
    expect(out).toEqual({ kind: "ok", lastSeenAt: "2026-12-04T05:59:00Z", recognizer: "ok" });
    const init = f.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer disp");
  });
  it("reads the play log's count when the Worker sends one", async () => {
    stubFetch({ [NOW_SPINNING_HEALTH_URL]: () => Response.json({ lastSeenAt: null, recognizer: "ok", log: { playsThisMonth: 3, lastPlayDate: "2026-12-12" } }) });
    expect(await probeListener({ NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never)).toMatchObject({ log: { playsThisMonth: 3, lastPlayDate: "2026-12-12" } });
    stubFetch({ [NOW_SPINNING_HEALTH_URL]: () => Response.json({ lastSeenAt: null, recognizer: "ok", log: null }) });
    expect(await probeListener({ NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never)).toMatchObject({ log: null });
    // A count that isn't a whole number is unreadable; a date that isn't one is dropped.
    stubFetch({ [NOW_SPINNING_HEALTH_URL]: () => Response.json({ lastSeenAt: null, recognizer: "ok", log: { playsThisMonth: 2.5, lastPlayDate: "2026-12-12" } }) });
    expect(await probeListener({ NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never)).toMatchObject({ log: null });
    stubFetch({ [NOW_SPINNING_HEALTH_URL]: () => Response.json({ lastSeenAt: null, recognizer: "ok", log: { playsThisMonth: 2, lastPlayDate: "garbage" } }) });
    expect(await probeListener({ NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never)).toMatchObject({ log: { playsThisMonth: 2, lastPlayDate: null } });
  });
  it("turns a refusal into an error, not a throw", async () => {
    stubFetch({ [NOW_SPINNING_HEALTH_URL]: () => new Response("", { status: 401 }) });
    expect(await probeListener({ NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never)).toEqual({ kind: "error", error: "HTTP 401" });
  });
  it("is not_configured with no token, and fetches nothing", async () => {
    const f = stubFetch({});
    expect(await probeListener({} as never)).toEqual({ kind: "not_configured" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("runWatchdog", () => {
  function env(seed: Record<string, unknown> = {}) {
    const kv = fakeKv(seed);
    const mail = fakeMail();
    return {
      kv, mail,
      env: {
        CONCERTS_DASHBOARD: kv as unknown as KVNamespace,
        OWNER_EMAIL: mail.binding as unknown as SendEmail,
        NOW_SPINNING_DISPLAY_TOKEN: "disp",
      },
    };
  }
  const healthy = () => stubFetch({
    [SYNDICATION_PAUSE_URL]: () => Response.json({ paused: false }),
    [NOW_SPINNING_HEALTH_URL]: () => Response.json({ lastSeenAt: iso(NOW - 60_000), recognizer: "ok" }),
  });

  it("starts an alert, then clears it, through report()", async () => {
    healthy();
    const e = env();
    const stale = snap({ lastBuildAt: NOW - 10 * D });

    const first = await runWatchdog(e.env, stale, NOW);
    expect(first.result.status).toBe("sent");
    expect(e.mail.sent[0].subject).toContain("Daily check");
    expect(e.mail.sent[0].text).toContain("data refresh hasn't run for 10 days");
    expect(e.kv.store.has("alerts:open:watchdog")).toBe(true);

    const again = await runWatchdog(e.env, snap({ lastBuildAt: NOW - 11 * D }), NOW);
    expect(again.result.status).toBe("unchanged");
    expect(e.mail.sent).toHaveLength(1);

    const cleared = await runWatchdog(e.env, snap(), NOW);
    expect(cleared.result.status).toBe("sent");
    expect(e.mail.sent[1].subject).toContain("cleared");
    expect(e.kv.store.has("alerts:open:watchdog")).toBe(false);
  });

  it("reads yesterday's history snapshot for the two-day source rule", async () => {
    healthy();
    const e = env({ "dashboard:history:2026-12-03": snap({ status: { github: "error" } }) });
    const out = await runWatchdog(e.env, snap({ status: { github: "error" }, fetchErrors: ["GitHub unavailable — 401"] }), NOW);
    expect(out.findings.map((f) => f.key)).toEqual(["watchdog:source:github"]);
  });
});

describe("scheduled()", () => {
  it("writes the snapshot even when the watchdog throws", async () => {
    // Every external call fails: the snapshot is built from errors, and the watchdog's report()
    // throws on a KV get. The snapshot must still be written.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const kv = fakeKv();
    let gets = 0;
    kv.get.mockImplementation(async () => {
      gets++;
      throw new Error("KV read failed");
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await worker.scheduled({} as ScheduledController, {
      CONCERTS_DASHBOARD: kv as unknown as KVNamespace, CF_API_TOKEN: "t", CF_ACCOUNT_ID: "a",
    } as never, {} as ExecutionContext);
    expect(kv.put.mock.calls.map((c) => c[0])).toContain("dashboard:snapshot");
    expect(gets).toBeGreaterThan(0);
    expect(err).toHaveBeenCalledWith("watchdog failed", expect.any(Error));
    err.mockRestore();
  });
});

describe("GET ?alert=watchdog", () => {
  it("runs the check against the stored snapshot", async () => {
    // The snapshot is dated at NOW. On the real clock it ages into a finding a few days later.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    stubFetch({
      [SYNDICATION_PAUSE_URL]: () => Response.json({ paused: false }),
    });
    const kv = fakeKv({ "dashboard:snapshot": snap() });
    const mail = fakeMail();
    const res = await worker.fetch(new Request("https://w.test/?key=rk&alert=watchdog"), {
      CONCERTS_DASHBOARD: kv as unknown as KVNamespace, REFRESH_KEY: "rk",
      OWNER_EMAIL: mail.binding as unknown as SendEmail,
    } as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { findings: unknown[]; result: { status: string } };
    expect(body.result.status).toBe("unchanged");
  });

  it("answers 409 before the first snapshot exists", async () => {
    const res = await worker.fetch(new Request("https://w.test/?key=rk&alert=watchdog"), {
      CONCERTS_DASHBOARD: fakeKv() as unknown as KVNamespace, REFRESH_KEY: "rk",
    } as never);
    expect(res.status).toBe(409);
  });
});
