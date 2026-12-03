/**
 * reportAlerts must never fail a run that otherwise worked. A note that posted is the
 * point; the alert is how we hear about the ones that didn't. So every failure mode here
 * resolves to a status and a log line, never a throw.
 */

import { describe, it, expect, vi } from "vitest";
import { reportAlerts } from "../../scripts/utils/owner-alert.ts";

const URL = "https://concerts-dashboard-refresh.example.workers.dev/alert";
const env = { OWNER_ALERT_URL: URL, OWNER_ALERT_KEY: "k".repeat(64) };
const quietLog = { log: vi.fn(), warn: vi.fn() };
const finding = { key: "syndication:bluesky:failing", text: "bluesky: 1 failed run(s) in a row — 401" };

describe("reportAlerts", () => {
  it("posts the full list with the bearer key", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ status: "sent" }), { status: 200 }));
    const out = await reportAlerts("syndication", [finding], { env, fetchImpl, log: quietLog });

    expect(out).toEqual({ status: "ok", result: { status: "sent" } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${env.OWNER_ALERT_KEY}`);
    expect(JSON.parse(init.body as string)).toEqual({ source: "syndication", findings: [finding] });
  });

  /** An empty list is the "all clear". It must be sent, not skipped, or nothing ever clears. */
  it("sends an empty list too", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await reportAlerts("liner-notes", [], { env, fetchImpl, log: quietLog });
    expect(JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string))
      .toEqual({ source: "liner-notes", findings: [] });
  });

  it.each([
    ["both unset", {}],
    ["no key", { OWNER_ALERT_URL: URL }],
    ["no url", { OWNER_ALERT_KEY: "k" }],
    ["blank values", { OWNER_ALERT_URL: " ", OWNER_ALERT_KEY: "" }],
  ])("is a logged no-op when %s", async (_label, partial) => {
    const fetchImpl = vi.fn();
    const out = await reportAlerts("syndication", [finding], { env: partial, fetchImpl, log: quietLog });
    expect(out).toEqual({ status: "not_configured" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not throw on a network error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(reportAlerts("syndication", [finding], { env, fetchImpl, log: quietLog }))
      .resolves.toEqual({ status: "network_error", error: "fetch failed" });
  });

  it("does not throw on a 502 (the Worker couldn't send)", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"status":"send_failed"}', { status: 502 }));
    await expect(reportAlerts("syndication", [finding], { env, fetchImpl, log: quietLog }))
      .resolves.toMatchObject({ status: "refused", httpStatus: 502 });
  });

  it("does not throw on a 401 (a wrong key)", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":"unauthorized"}', { status: 401 }));
    await expect(reportAlerts("syndication", [finding], { env, fetchImpl, log: quietLog }))
      .resolves.toMatchObject({ status: "refused", httpStatus: 401 });
  });

  it("does not throw when the body can't be read", async () => {
    const res = new Response("x", { status: 200 });
    vi.spyOn(res, "text").mockRejectedValue(new Error("stream broke"));
    const fetchImpl = vi.fn(async () => res);
    await expect(reportAlerts("syndication", [], { env, fetchImpl, log: quietLog }))
      .resolves.toMatchObject({ status: "ok" });
  });
});
