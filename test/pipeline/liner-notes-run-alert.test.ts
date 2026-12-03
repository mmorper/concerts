/**
 * Every liner-notes exit path reports through reportRun, so one test of it covers them:
 * an empty run starts the alert, a run that publishes clears it, and the workflow still
 * gets its `published=` line so an empty run goes red (GitHub's own email, kept as backup).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { findingsFor, reportRun, NOTHING_PUBLISHED_KEY } from "../../scripts/liner-notes/run-alert.ts";

const quietLog = { log: vi.fn(), warn: vi.fn() };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function outputFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "liner-notes-run-alert-"));
  dirs.push(dir);
  const path = join(dir, "output");
  writeFileSync(path, "");
  return path;
}

describe("findingsFor", () => {
  it("is one finding when nothing was published", () => {
    expect(findingsFor(0, "every candidate failed voice/claim checks")).toEqual([
      { key: NOTHING_PUBLISHED_KEY, text: "nothing published this run — every candidate failed voice/claim checks" },
    ]);
  });

  it("is empty when something was published, which clears the alert", () => {
    expect(findingsFor(2)).toEqual([]);
  });

  it("keeps the key while the reason changes", () => {
    expect(findingsFor(0, "a")[0].key).toBe(findingsFor(0, "the run crashed: boom")[0].key);
  });
});

describe("reportRun", () => {
  it("starts the alert and writes published=0 on an empty run", async () => {
    const GITHUB_OUTPUT = outputFile();
    const fetchImpl = vi.fn(async () => new Response('{"status":"sent"}', { status: 200 }));
    await reportRun(0, "no candidates were selected", {
      env: { GITHUB_OUTPUT, OWNER_ALERT_URL: "https://x.test/alert", OWNER_ALERT_KEY: "k" },
      fetchImpl,
      log: quietLog,
    });
    expect(readFileSync(GITHUB_OUTPUT, "utf8")).toBe("published=0\n");
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toEqual({
      source: "liner-notes",
      findings: [{ key: NOTHING_PUBLISHED_KEY, text: "nothing published this run — no candidates were selected" }],
    });
  });

  it("clears the alert and writes the count on a run that publishes", async () => {
    const GITHUB_OUTPUT = outputFile();
    const fetchImpl = vi.fn(async () => new Response('{"status":"sent"}', { status: 200 }));
    await reportRun(2, undefined, {
      env: { GITHUB_OUTPUT, OWNER_ALERT_URL: "https://x.test/alert", OWNER_ALERT_KEY: "k" },
      fetchImpl,
      log: quietLog,
    });
    expect(readFileSync(GITHUB_OUTPUT, "utf8")).toBe("published=2\n");
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.findings).toEqual([]);
  });

  it("never throws, even when the alert endpoint is down", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(
      reportRun(0, "x", { env: { OWNER_ALERT_URL: "https://x.test/alert", OWNER_ALERT_KEY: "k" }, fetchImpl, log: quietLog }),
    ).resolves.toBeUndefined();
  });
});
