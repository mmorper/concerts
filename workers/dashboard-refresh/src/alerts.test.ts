import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DAILY_CAP,
  composeAlertEmail,
  diffFindings,
  handleAlertPost,
  parseReport,
  report,
  sameSecret,
  type AlertEnv,
  type OpenFinding,
} from "./alerts.js";
import { OWNER_ADDRESS } from "./alert-email.js";
import worker from "./index.js";

// ── fakes ─────────────────────────────────────────────────────────────────────────────────────

function fakeKv() {
  const store = new Map<string, string>();
  const kv = {
    store,
    get: vi.fn(async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    }),
    put: vi.fn(async (key: string, value: string) => void store.set(key, value)),
    delete: vi.fn(async (key: string) => void store.delete(key)),
  };
  return kv;
}

function fakeMail(fail = false) {
  const sent: Array<{ subject: string; text: string; to: unknown; from: unknown }> = [];
  return {
    sent,
    binding: {
      send: vi.fn(async (m: { subject: string; text: string; to: unknown; from: unknown }) => {
        if (fail) throw new Error("E_DELIVERY_FAILED");
        sent.push(m);
        return { messageId: `m${sent.length}` };
      }),
    },
  };
}

function makeEnv(opts: { failSend?: boolean; key?: string; noMail?: boolean } = {}) {
  const kv = fakeKv();
  const mail = fakeMail(opts.failSend);
  const env = {
    CONCERTS_DASHBOARD: kv as unknown as KVNamespace,
    OWNER_EMAIL: opts.noMail ? undefined : (mail.binding as unknown as SendEmail),
    OWNER_ALERT_KEY: opts.key,
  } satisfies AlertEnv;
  return { env, kv, mail };
}

const T0 = Date.parse("2026-12-02T10:00:00Z");
const T1 = Date.parse("2026-12-03T10:00:00Z");
const failing = { key: "syndication:bluesky:failing", text: "bluesky: 1 failed run(s) in a row — 401" };
const quiet = { key: "syndication:mastodon:quiet", text: "mastodon: nothing posted for 10 days" };

// ── diffFindings ──────────────────────────────────────────────────────────────────────────────

describe("diffFindings", () => {
  it("splits new, gone and unchanged, keeping the original start time", () => {
    const open: OpenFinding[] = [{ ...failing, since: "2026-12-01T00:00:00Z" }];
    const { started, cleared, next } = diffFindings(open, [{ ...failing, text: "bluesky: 2 failed" }, quiet], "NOW");
    expect(started.map((f) => f.key)).toEqual([quiet.key]);
    expect(cleared).toEqual([]);
    expect(next).toEqual([
      { key: failing.key, text: "bluesky: 2 failed", since: "2026-12-01T00:00:00Z" },
      { ...quiet, since: "NOW" },
    ]);
  });

  it("treats a missing key as cleared", () => {
    const open: OpenFinding[] = [{ ...failing, since: "S" }];
    const { started, cleared, next } = diffFindings(open, [], "NOW");
    expect(started).toEqual([]);
    expect(cleared).toEqual(open);
    expect(next).toEqual([]);
  });

  it("collapses a repeated key to one finding", () => {
    const { started } = diffFindings([], [failing, { ...failing, text: "later" }], "NOW");
    expect(started).toEqual([{ ...failing, text: "later" }]);
  });
});

// ── composeAlertEmail ─────────────────────────────────────────────────────────────────────────

describe("composeAlertEmail", () => {
  it("puts a single new problem in the subject", () => {
    const { subject, text } = composeAlertEmail("syndication", [failing], []);
    expect(subject).toBe(`Morperhaus Concerts: Syndication: ${failing.text}`);
    expect(text).toContain("STARTED\n- bluesky");
    expect(text).not.toContain("CLEARED");
    expect(text).toContain("https://concerts.morperhaus.org/dashboard");
  });

  it("says when a cleared problem began", () => {
    const { subject, text } = composeAlertEmail("syndication", [], [{ ...failing, since: "2026-12-02T10:00:00Z" }]);
    expect(subject).toBe(`Morperhaus Concerts: Syndication cleared: ${failing.text}`);
    expect(text).toContain("(since Wed 2 Dec)");
  });

  it("counts when several things change at once", () => {
    const { subject } = composeAlertEmail("watchdog", [failing, quiet], [{ ...quiet, key: "x", since: "2026-12-01T00:00:00Z" }]);
    expect(subject).toBe("Morperhaus Concerts: Daily check: 2 new, 1 cleared");
  });

  it("never sends a line break in a subject, whatever the caller passed", async () => {
    const { env, mail } = makeEnv();
    await report(env, "syndication", [{ key: "k", text: "first\r\nBcc: x@y.z" }], T0);
    expect(mail.sent[0].subject).not.toMatch(/[\r\n]/);
    expect(mail.sent[0].subject).toContain("first Bcc: x@y.z");
  });

  it("keeps the subject to a sane length", () => {
    const { subject } = composeAlertEmail("syndication", [{ key: "k", text: "x".repeat(400) }], []);
    expect(subject.length).toBeLessThanOrEqual(150);
  });
});

// ── report ────────────────────────────────────────────────────────────────────────────────────

describe("report", () => {
  it("emails once when a problem starts, not again while it lasts", async () => {
    const { env, mail } = makeEnv();
    expect(await report(env, "syndication", [failing], T0)).toMatchObject({ status: "sent", started: 1 });
    expect(await report(env, "syndication", [failing], T0 + 60_000)).toEqual({ status: "unchanged", open: 1 });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(OWNER_ADDRESS);
  });

  it("emails when a problem clears, then forgets it", async () => {
    const { env, kv, mail } = makeEnv();
    await report(env, "syndication", [failing], T0);
    expect(await report(env, "syndication", [], T1)).toMatchObject({ status: "sent", cleared: 1, open: 0 });
    expect(mail.sent[1].subject).toContain("cleared");
    expect(kv.store.has("alerts:open:syndication")).toBe(false);
  });

  it("puts starts and clears in one email", async () => {
    const { env, mail } = makeEnv();
    await report(env, "syndication", [failing], T0);
    await report(env, "syndication", [quiet], T1);
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1].text).toContain("STARTED");
    expect(mail.sent[1].text).toContain("CLEARED");
  });

  it("keeps the newest wording without emailing", async () => {
    const { env, kv, mail } = makeEnv();
    await report(env, "syndication", [quiet], T0);
    await report(env, "syndication", [{ ...quiet, text: "mastodon: nothing posted for 11 days" }], T1);
    expect(mail.sent).toHaveLength(1);
    expect(JSON.parse(kv.store.get("alerts:open:syndication")!)[0].text).toContain("11 days");
  });

  it("keeps sources apart", async () => {
    const { env, mail } = makeEnv();
    await report(env, "syndication", [failing], T0);
    await report(env, "liner-notes", [], T0); // nothing open for liner notes → nothing to say
    expect(mail.sent).toHaveLength(1);
  });

  it("writes nothing when the send fails, so the next report retries", async () => {
    const { env, kv } = makeEnv({ failSend: true });
    expect(await report(env, "syndication", [failing], T0)).toEqual({ status: "send_failed" });
    expect(kv.store.size).toBe(0);
  });

  it("writes nothing when there is no binding", async () => {
    const { env, kv } = makeEnv({ noMail: true });
    expect(await report(env, "syndication", [failing], T0)).toEqual({ status: "send_failed" });
    expect(kv.store.size).toBe(0);
  });

  it(`holds alerts past ${DAILY_CAP} a day and says so once`, async () => {
    const { env, kv, mail } = makeEnv();
    kv.store.set("alerts:sent:2026-12-02", String(DAILY_CAP));
    expect(await report(env, "syndication", [failing], T0)).toEqual({ status: "capped" });
    expect(await report(env, "liner-notes", [{ key: "liner-notes:empty", text: "nothing" }], T0)).toEqual({
      status: "capped",
    });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toContain("alert limit");
    expect(kv.store.has("alerts:open:syndication")).toBe(false); // held, so retried tomorrow
  });

  it("starts a fresh count the next day", async () => {
    const { env, kv } = makeEnv();
    kv.store.set("alerts:sent:2026-12-02", String(DAILY_CAP + 1));
    expect(await report(env, "syndication", [failing], T1)).toMatchObject({ status: "sent" });
    expect(kv.store.get("alerts:sent:2026-12-03")).toBe("1");
  });
});

// ── parseReport ───────────────────────────────────────────────────────────────────────────────

describe("parseReport", () => {
  it("accepts a well-formed report, including an empty one", () => {
    expect(parseReport({ source: "syndication", findings: [failing] })).toEqual({ source: "syndication", findings: [failing] });
    expect(parseReport({ source: "liner-notes", findings: [] })).toEqual({ source: "liner-notes", findings: [] });
  });

  it.each([
    ["not an object", "nope"],
    ["unknown source", { source: "evil", findings: [] }],
    ["watchdog is internal only", { source: "watchdog", findings: [] }],
    ["findings missing", { source: "syndication" }],
    ["finding without key", { source: "syndication", findings: [{ text: "x" }] }],
    ["finding without text", { source: "syndication", findings: [{ key: "k" }] }],
    ["key too long", { source: "syndication", findings: [{ key: "k".repeat(201), text: "x" }] }],
    ["too many findings", { source: "syndication", findings: Array.from({ length: 51 }, (_, i) => ({ key: `k${i}`, text: "x" })) }],
  ])("refuses %s", (_label, body) => {
    expect(parseReport(body)).toHaveProperty("error");
  });

  it("folds line breaks in a text to spaces", () => {
    const r = parseReport({ source: "syndication", findings: [{ key: "k", text: "a\r\nBcc: x@y.z\n\nCLEARED" }] });
    expect("findings" in r && r.findings[0].text).toBe("a Bcc: x@y.z CLEARED");
  });

  it("refuses a text that is only whitespace", () => {
    expect(parseReport({ source: "syndication", findings: [{ key: "k", text: " \r\n " }] })).toHaveProperty("error");
  });

  it("trims an over-long text rather than refusing it", () => {
    const r = parseReport({ source: "syndication", findings: [{ key: "k", text: "x".repeat(900) }] });
    expect("findings" in r && r.findings[0].text.length).toBe(500);
  });
});

describe("sameSecret", () => {
  it("matches only the same string", async () => {
    expect(await sameSecret("abc", "abc")).toBe(true);
    expect(await sameSecret("abc", "abd")).toBe(false);
    expect(await sameSecret("abc", "abcd")).toBe(false);
    expect(await sameSecret("", "abc")).toBe(false);
  });
});

// ── POST /alert ───────────────────────────────────────────────────────────────────────────────

const KEY = "k".repeat(64);
function post(body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${KEY}` }) {
  return new Request("https://x.workers.dev/alert", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /alert", () => {
  let ctx: ReturnType<typeof makeEnv>;
  beforeEach(() => {
    ctx = makeEnv({ key: KEY });
  });

  it("reports and emails with the right key", async () => {
    const res = await handleAlertPost(post({ source: "syndication", findings: [failing] }), ctx.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "sent", started: 1 });
    expect(ctx.mail.sent).toHaveLength(1);
  });

  it("refuses everyone when no key is configured", async () => {
    const { env, mail } = makeEnv();
    const res = await handleAlertPost(post({ source: "syndication", findings: [failing] }), env);
    expect(res.status).toBe(503);
    expect(mail.sent).toHaveLength(0);
  });

  it.each([
    ["no header", {}],
    ["wrong key", { Authorization: "Bearer nope" }],
    ["not a bearer", { Authorization: KEY }],
    ["empty bearer", { Authorization: "Bearer " }],
  ])("401 with %s", async (_label, headers) => {
    const res = await handleAlertPost(post({ source: "syndication", findings: [failing] }, headers), ctx.env);
    expect(res.status).toBe(401);
    expect(ctx.mail.sent).toHaveLength(0);
  });

  it("405 for anything but POST", async () => {
    const res = await handleAlertPost(new Request("https://x.workers.dev/alert"), ctx.env);
    expect(res.status).toBe(405);
  });

  it("400 for malformed JSON or a bad report", async () => {
    expect((await handleAlertPost(post("{not json"), ctx.env)).status).toBe(400);
  });

  it.each(["evil", "watchdog"])("400 for source %s, even with the right key", async (source) => {
    const res = await handleAlertPost(post({ source, findings: [failing] }), ctx.env);
    expect(res.status).toBe(400);
    expect(ctx.mail.sent).toHaveLength(0);
    expect(ctx.kv.put).not.toHaveBeenCalled();
  });

  it("413 for an oversize body", async () => {
    const res = await handleAlertPost(post({ source: "syndication", findings: [], pad: "x".repeat(40_000) }), ctx.env);
    expect(res.status).toBe(413);
  });

  it("502 when the email can't be sent", async () => {
    const { env } = makeEnv({ key: KEY, failSend: true });
    const res = await handleAlertPost(post({ source: "syndication", findings: [failing] }), env);
    expect(res.status).toBe(502);
  });
});

// ── the Worker's fetch: routing and ?alert=test ───────────────────────────────────────────────

describe("Worker fetch", () => {
  const fetchWith = (url: string, env: Record<string, unknown>) =>
    worker.fetch(new Request(url), env as never);

  it("routes /alert before the refresh-key check", async () => {
    const { env } = makeEnv({ key: KEY });
    const res = await fetchWith("https://x.workers.dev/alert", { ...env, REFRESH_KEY: "r" });
    expect(res.status).toBe(405); // reached the alert handler, not the 403 of the refresh gate
  });

  it("?alert=test sends a test email behind REFRESH_KEY", async () => {
    const { env, mail } = makeEnv();
    const res = await fetchWith("https://x.workers.dev/?key=r&alert=test", { ...env, REFRESH_KEY: "r" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true });
    expect(mail.sent[0].subject).toBe("Morperhaus Concerts: test alert");
  });

  it("?alert=test needs the refresh key", async () => {
    const { env, mail } = makeEnv();
    const res = await fetchWith("https://x.workers.dev/?key=wrong&alert=test", { ...env, REFRESH_KEY: "r" });
    expect(res.status).toBe(403);
    expect(mail.sent).toHaveLength(0);
  });

  it("?alert=test answers 502 when the binding is missing", async () => {
    const { env } = makeEnv({ noMail: true });
    const res = await fetchWith("https://x.workers.dev/?key=r&alert=test", { ...env, REFRESH_KEY: "r" });
    expect(res.status).toBe(502);
  });

  it("an unknown alert action is refused, not treated as a refresh", async () => {
    const { env } = makeEnv();
    const res = await fetchWith("https://x.workers.dev/?key=r&alert=nope", { ...env, REFRESH_KEY: "r" });
    expect(res.status).toBe(400);
  });
});
