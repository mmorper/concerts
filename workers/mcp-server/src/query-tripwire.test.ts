/**
 * The `query` tool's 80% daily-cap email (owner email spec, docs/specs/implemented/global-owner-email.md).
 * The rule that matters: the day's latch is written only after the email actually went, so a
 * failed send is retried on the next call instead of being lost until tomorrow.
 */

import { describe, it, expect, vi } from "vitest";
import { maybeQueryTripwire, queryTripwireEmail, QUERY_TRIP } from "./data.js";
import { OWNER_ADDRESS } from "./alert-email.js";
import { QUERY_DAILY_CALL_CAP, type Env } from "./types.js";

const NOW = new Date("2026-12-03T15:00:00Z");
const LATCH = "query-tripwire:2026-12-03";

function setup(opts: { failSend?: boolean; noMail?: boolean; latched?: boolean } = {}) {
  const store = new Map<string, string>(opts.latched ? [[LATCH, "1"]] : []);
  const kv = {
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    put: vi.fn(async (k: string, v: string) => void store.set(k, v)),
  };
  const sent: Array<{ to: unknown; subject: string; text: string }> = [];
  const mail = {
    send: vi.fn(async (m: { to: unknown; subject: string; text: string }) => {
      if (opts.failSend) throw new Error("E_DELIVERY_FAILED");
      sent.push(m);
    }),
  };
  const env = {
    DATA_BASE_URL: "https://x.test/data",
    MCP_QUERY_USAGE: kv as unknown as KVNamespace,
    OWNER_EMAIL: opts.noMail ? undefined : (mail as unknown as SendEmail),
  } as Env;
  return { env, store, sent, mail };
}

// 7 of 8 calls is 87.5%: over the line. 6 of 8 is 75%: under it.
const over = { tokens: 1000, calls: 7 };
const under = { tokens: 1000, calls: 6 };

describe("maybeQueryTripwire", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("does nothing under 80%", async () => {
    expect(under.calls / QUERY_DAILY_CALL_CAP).toBeLessThan(QUERY_TRIP);
    const s = setup();
    await maybeQueryTripwire(s.env, under, NOW);
    expect(s.mail.send).not.toHaveBeenCalled();
    expect(s.store.size).toBe(0);
  });

  it("emails the owner at 80%+ and latches the day", async () => {
    const s = setup();
    await maybeQueryTripwire(s.env, over, NOW);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].to).toBe(OWNER_ADDRESS);
    expect(s.sent[0].subject).toContain("88%");
    expect(s.store.get(LATCH)).toBe("1");
  });

  it("sends once a day", async () => {
    const s = setup({ latched: true });
    await maybeQueryTripwire(s.env, over, NOW);
    expect(s.mail.send).not.toHaveBeenCalled();
  });

  it("writes no latch when the send throws, so the next call retries", async () => {
    const s = setup({ failSend: true });
    await maybeQueryTripwire(s.env, over, NOW);
    expect(s.store.has(LATCH)).toBe(false);
  });

  it("writes no latch when the binding is missing", async () => {
    const s = setup({ noMail: true });
    await maybeQueryTripwire(s.env, over, NOW);
    expect(s.store.has(LATCH)).toBe(false);
  });

  it("retries on a later call over the line, not only the crossing one", async () => {
    const s = setup({ failSend: true });
    await maybeQueryTripwire(s.env, over, NOW);
    s.mail.send.mockImplementation(async (m) => void s.sent.push(m));
    await maybeQueryTripwire(s.env, { tokens: 2000, calls: 8 }, NOW);
    expect(s.sent).toHaveLength(1);
    expect(s.store.get(LATCH)).toBe("1");
  });
});

describe("queryTripwireEmail", () => {
  it("names calls and tokens against their caps, on one subject line", () => {
    const { subject, text } = queryTripwireEmail(over);
    expect(subject).not.toMatch(/\n/);
    expect(text).toContain(`Calls: 7 of ${QUERY_DAILY_CALL_CAP}`);
  });
});
