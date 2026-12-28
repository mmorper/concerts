/** Posting one video to Instagram by hand. No network: hosting and Graph are fakes. */

import { createHash } from "crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InstagramAdapter, reelFields } from "../../scripts/syndication/adapters/instagram.ts";
import { loadLedger } from "../../scripts/syndication/ledger.ts";
import { ROOT } from "../../scripts/syndication/payload.ts";
import { approvalCode, captionProblems, reelPath, runReel, type ReelFile } from "../../scripts/syndication/reel.ts";

const box = (type: string) => {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(8, 0);
  b.write(type, 4, "latin1");
  return b;
};
const VIDEO = Buffer.concat([box("ftyp"), box("moov"), box("mdat")]);
const COVER = Buffer.from([0xff, 0xd8, 0xff]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const approved = (over: Partial<ReelFile> = {}): ReelFile => ({
  caption: "Three nights, one song.",
  approved: { on: "2026-12-28", of: approvalCode("Three nights, one song.", sha(VIDEO), sha(COVER)) },
  video: { url: "https://media.example/v.mp4", sha256: sha(VIDEO) },
  cover: { url: "https://media.example/c.jpg", sha256: sha(COVER) },
  ...over,
});

let dir: string;
let lines: string[];
const poster = { postReel: vi.fn(async () => ({ uri: "media-9", permalink: "https://instagram.com/reel/x" })) };
const deps = (files: Record<string, Buffer> = { "/v.mp4": VIDEO, "/c.jpg": COVER }) => ({
  poster,
  ledgerPath: join(dir, "ledger.json"),
  pausePath: join(dir, "pause.json"),
  heldForOnThisDay: () => false,
  log: (l: string) => void lines.push(l),
  fetchImpl: (async (url: string) => {
    const body = files[new URL(url).pathname];
    return body ? new Response(new Uint8Array(body)) : new Response("", { status: 404 });
  }) as unknown as typeof fetch,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "reel-"));
  lines = [];
  poster.postReel.mockClear();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("runReel", () => {
  it("prints every field and sends nothing by default", async () => {
    await runReel("now-spinning", approved(), false, deps());
    const out = lines.join("\n");
    for (const text of Object.values(reelFields({ videoUrl: "https://media.example/v.mp4", coverUrl: "https://media.example/c.jpg", caption: "Three nights, one song." }))) {
      expect(out).toContain(text);
    }
    expect(out).toContain("Ready to post.");
    expect(poster.postReel).not.toHaveBeenCalled();
    expect(loadLedger(join(dir, "ledger.json")).entries).toEqual([]);
  });

  it("passes on the owner's choice about a copyright match, and prints it", async () => {
    const reel = approved();
    // Adding the choice to an approval that didn't include it voids the approval.
    await expect(runReel("x", { ...reel, approved: { ...reel.approved!, evenIfFlagged: true } }, true, deps())).rejects.toThrow(/changed since/);
    const of = approvalCode(reel.caption, sha(VIDEO), sha(COVER), true);
    lines = [];
    await runReel("x", { ...reel, approved: { on: "2026-12-28", of, evenIfFlagged: true } }, true, deps());
    expect(poster.postReel).toHaveBeenCalledWith(expect.objectContaining({ evenIfFlagged: true }));
    expect(lines.join("\n")).toContain("publish anyway");
  });

  it("stops on a copyright match unless told otherwise, and prints that", async () => {
    await runReel("x", approved(), true, deps());
    expect(poster.postReel).toHaveBeenCalledWith({ videoUrl: "https://media.example/v.mp4", coverUrl: "https://media.example/c.jpg", caption: "Three nights, one song." });
    expect(lines.join("\n")).toContain("stop, publish nothing");
  });

  it("offers no approval code until both files are recorded", async () => {
    await runReel("now-spinning", approved({ cover: undefined }), false, deps());
    expect(lines.join("\n")).toContain("approval code: (none until both files are uploaded)");
  });

  it("posts once, records it, and refuses the second time", async () => {
    await runReel("now-spinning", approved(), true, deps());
    expect(loadLedger(join(dir, "ledger.json")).entries).toMatchObject([
      { slug: "reel-now-spinning", platform: "instagram", status: "posted", uri: "media-9" },
    ]);
    await expect(runReel("now-spinning", approved(), true, deps())).rejects.toThrow(/already in the ledger/);
    expect(poster.postReel).toHaveBeenCalledTimes(1);
  });

  const refusals: Array<[string, Partial<ReelFile>, Record<string, Buffer> | undefined, RegExp]> = [
    ["without the owner's approval", { approved: undefined }, undefined, /not approved/],
    ["when the approval has no real date", { approved: { on: "yes", of: approvalCode("Three nights, one song.", sha(VIDEO), sha(COVER)) } }, undefined, /not approved/],
    ["when the caption changed after approval", { caption: "Something else." }, undefined, /changed since the owner approved/],
    ["when a file changed after approval", { cover: { url: "https://media.example/c.jpg", sha256: sha(Buffer.concat([COVER, COVER])) } }, { "/v.mp4": VIDEO, "/c.jpg": Buffer.concat([COVER, COVER]) }, /changed since the owner approved/],
    ["before the files are uploaded", { video: undefined }, undefined, /not uploaded/],
    ["when the video online has changed", {}, { "/v.mp4": Buffer.concat([VIDEO, box("free")]), "/c.jpg": COVER }, /not the file that was recorded/],
    ["when a file is missing", {}, { "/v.mp4": VIDEO }, /cover answered 404/],
    ["when the cover is not a JPEG", {}, { "/v.mp4": VIDEO, "/c.jpg": VIDEO }, /not a JPEG/],
  ];
  for (const [name, over, files, message] of refusals) {
    it(`refuses ${name}`, async () => {
      await expect(runReel("x", approved(over), true, deps(files))).rejects.toThrow(message);
      expect(poster.postReel).not.toHaveBeenCalled();
    });
  }

  it("refuses on a day kept for On This Day, or that already had a post", async () => {
    await expect(runReel("x", approved(), true, { ...deps(), heldForOnThisDay: () => true })).rejects.toThrow(/On This Day/);
    // 23:30 on the 3rd in Los Angeles is already the 4th in UTC: the local day is what counts.
    const row = { slug: "a-note", platform: "bluesky", status: "posted", postedAt: "2026-12-04T07:30:00Z" };
    writeFileSync(join(dir, "ledger.json"), JSON.stringify({ version: 1, updatedAt: "", entries: [row] }));
    await expect(runReel("x", approved(), true, { ...deps(), now: new Date("2026-12-03T18:00:00Z") })).rejects.toThrow(/already posted today/);
    expect(poster.postReel).not.toHaveBeenCalled();
    await runReel("x", approved(), true, { ...deps(), now: new Date("2026-12-04T18:00:00Z") });
    expect(poster.postReel).toHaveBeenCalledTimes(1);
  });

  it("refuses while posting is paused, for every channel or only Instagram", async () => {
    for (const state of [{ paused: true }, { paused: false, channels: { instagram: { paused: true } } }]) {
      writeFileSync(join(dir, "pause.json"), JSON.stringify(state));
      await expect(runReel("x", approved(), true, deps())).rejects.toThrow(/paused/);
    }
    expect(poster.postReel).not.toHaveBeenCalled();
  });
});

describe("the committed posts", () => {
  it("are approved exactly as committed: this file is public, so no drafts", () => {
    if (!existsSync(join(ROOT, "data/reels"))) return;
    for (const name of readdirSync(join(ROOT, "data/reels"))) {
      const reel = JSON.parse(readFileSync(join(ROOT, "data/reels", name), "utf8")) as ReelFile;
      expect(captionProblems(reel.caption), name).toEqual([]);
      expect(reel.approved?.on, name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("are looked up by slug only, never by path", () => {
    expect(() => reelPath("../syndication-log")).toThrow(/not a video slug/);
  });
});

describe("InstagramAdapter.postReel", () => {
  const reel = { videoUrl: "https://media.example/v.mp4", coverUrl: "https://media.example/c.jpg", caption: "Hello" };
  function graph(opts: { recent?: unknown[]; status?: string; checks?: unknown[] } = {}) {
    const calls: Array<{ method: string; path: string; body: URLSearchParams }> = [];
    const checks = [...(opts.checks ?? [{ status: "completed", matches_found: false }])];
    const impl = (async (input: URL, init: RequestInit) => {
      const path = new URL(String(input)).pathname.replace(/^\/v[\d.]+/, "");
      calls.push({ method: init.method!, path, body: new URLSearchParams(String(init.body ?? "")) });
      if (path === "/123/media") return Response.json(init.method === "GET" ? { data: opts.recent ?? [] } : { id: "box-1" });
      if (path === "/box-1" && new URL(String(input)).searchParams.get("fields") === "copyright_check_status") {
        return Response.json({ copyright_check_status: checks.length > 1 ? checks.shift() : checks[0] });
      }
      if (path === "/box-1") return Response.json({ status_code: opts.status ?? "FINISHED", status: "Error: 2207026" });
      if (path === "/123/media_publish") return Response.json({ id: "media-9" });
      return Response.json({ permalink: "https://instagram.com/reel/x" });
    }) as unknown as typeof fetch;
    vi.stubEnv("INSTAGRAM_USER_ID", "123");
    vi.stubEnv("INSTAGRAM_ACCESS_TOKEN", "tok");
    return { calls, adapter: new InstagramAdapter({ fetchImpl: impl, sleep: async () => {} }) };
  }

  it("sends exactly the fields the dry run prints, then publishes", async () => {
    const { calls, adapter } = graph();
    expect(await adapter.postReel(reel)).toEqual({ uri: "media-9", permalink: "https://instagram.com/reel/x" });
    const create = calls.find((c) => c.method === "POST" && c.path === "/123/media")!;
    expect(Object.fromEntries(create.body)).toEqual(reelFields(reel));
    expect(calls.find((c) => c.path === "/123/media_publish")!.body.get("creation_id")).toBe("box-1");
  });

  it("does not post again when the account already has this caption", async () => {
    const { calls, adapter } = graph({ recent: [{ id: "old", caption: "Hello" }] });
    expect((await adapter.postReel(reel)).uri).toBe("old");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  // Meta's docs use both spellings; the live API answered "complete".
  for (const status of ["complete", "completed"]) {
    it(`waits for the copyright check to be "${status}", then publishes`, async () => {
      const { calls, adapter } = graph({
        checks: [{ status: "not_started" }, { status: "in_progress", matches_found: false }, { status, matches_found: false }],
      });
      await adapter.postReel(reel);
      expect(calls.some((c) => c.path === "/123/media_publish")).toBe(true);
    });
  }

  const unclear: Array<[string, unknown]> = [
    ["finds a match", { status: "completed", matches_found: true }],
    ["finds a match (live spelling)", { status: "complete", matches_found: true }],
    ["fails", { status: "error" }],
    ["finishes without saying", { status: "completed" }],
    ["finishes without saying (live spelling)", { status: "complete" }],
    ["never finishes", { status: "in_progress" }],
    ["shows no match yet but never finishes", { status: "in_progress", matches_found: false }],
    ["fails without a match", { status: "error", matches_found: false }],
    ["is missing from the answer", undefined],
  ];
  for (const [name, check] of unclear) {
    it(`publishes nothing when the copyright check ${name}, unless the owner said to`, async () => {
      const stopped = graph({ checks: [check] });
      await expect(stopped.adapter.postReel(reel)).rejects.toThrow(/copyright.*Nothing was published/);
      expect(stopped.calls.some((c) => c.path === "/123/media_publish")).toBe(false);

      const told = graph({ checks: [check] });
      await told.adapter.postReel({ ...reel, evenIfFlagged: true });
      expect(told.calls.some((c) => c.path === "/123/media_publish")).toBe(true);
      const create = told.calls.find((c) => c.method === "POST" && c.path === "/123/media")!;
      expect(Object.fromEntries(create.body)).toEqual(reelFields(reel));
    });
  }

  it("publishes nothing, and says why, when Instagram rejects the video", async () => {
    const { calls, adapter } = graph({ status: "ERROR" });
    await expect(adapter.postReel(reel)).rejects.toThrow(/2207026/);
    expect(calls.some((c) => c.path === "/123/media_publish")).toBe(false);
  });
});
