/**
 * The 50/75/100% spend tripwire email (owner email spec, docs/specs/implemented/global-owner-email.md).
 * The rule that matters: a milestone's latch is written only after the email actually went. The
 * old order (latch, then push) lost the milestone for the day whenever the push failed.
 */

import { describe, it, expect, vi } from "vitest";
import { maybeTripwire, tripwireEmail, ADMIN_URL } from "./notify.js";
import { OWNER_ADDRESS } from "./alert-email.js";
import type { Env, SpendStatus } from "./types.js";

const DAY = "2026-12-03";
const CAP = 833_333; // micro-USD, ~$25/30

function status(fraction: number): SpendStatus {
  return { day: DAY, committedMicroUsd: Math.round(CAP * fraction), reservedMicroUsd: 0, capMicroUsd: CAP, fraction };
}

function setup(opts: { failSend?: boolean; noMail?: boolean; latched?: number[]; kvBroken?: boolean } = {}) {
  const store = new Map<string, string>((opts.latched ?? []).map((p) => [`tripwire:${DAY}:${p}`, "1"]));
  const kv = {
    get: vi.fn(async (k: string) => {
      if (opts.kvBroken) throw new Error("KV down");
      return store.get(k) ?? null;
    }),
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
    ASK_CONTROL: kv as unknown as KVNamespace,
    OWNER_EMAIL: opts.noMail ? undefined : (mail as unknown as SendEmail),
  } as unknown as Env;
  return { env, store, sent, mail };
}

describe("maybeTripwire", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("does nothing under 50%", async () => {
    const s = setup();
    await maybeTripwire(s.env, status(0.49));
    expect(s.mail.send).not.toHaveBeenCalled();
  });

  it.each([
    [0.5, 50],
    [0.8, 75],
    [1.0, 100],
  ])("at %s sends the %s%% milestone and latches it", async (fraction, pct) => {
    const s = setup();
    await maybeTripwire(s.env, status(fraction));
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].to).toBe(OWNER_ADDRESS);
    expect(s.store.get(`tripwire:${DAY}:${pct}`)).toBe("1");
  });

  it("sends only the highest milestone on a big jump", async () => {
    const s = setup();
    await maybeTripwire(s.env, status(1.0));
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].subject).toContain("spent today's budget");
    expect([...s.store.keys()]).toEqual([`tripwire:${DAY}:100`]);
  });

  it("sends each milestone once a day", async () => {
    const s = setup({ latched: [75] });
    await maybeTripwire(s.env, status(0.9));
    expect(s.mail.send).not.toHaveBeenCalled();
  });

  it("writes no latch when the send throws, so the next turn retries", async () => {
    const s = setup({ failSend: true });
    await maybeTripwire(s.env, status(0.76));
    expect(s.store.size).toBe(0);

    s.mail.send.mockImplementation(async (m) => void s.sent.push(m));
    await maybeTripwire(s.env, status(0.77));
    expect(s.sent).toHaveLength(1);
    expect(s.store.get(`tripwire:${DAY}:75`)).toBe("1");
  });

  it("writes no latch when the binding is missing", async () => {
    const s = setup({ noMail: true });
    await maybeTripwire(s.env, status(0.6));
    expect(s.store.size).toBe(0);
  });

  it("still sends when the latch can't be read", async () => {
    const s = setup({ kvBroken: true });
    await maybeTripwire(s.env, status(0.6));
    expect(s.sent).toHaveLength(1);
  });
});

describe("tripwireEmail", () => {
  it("links to the admin page and gives spend against the cap", () => {
    const { subject, text } = tripwireEmail(75, status(0.75));
    expect(subject).toBe("Morperhaus Concerts: Ask at 75% of today's budget ($0.63 of $0.83)");
    expect(text).toContain(ADMIN_URL);
  });
});
