/** Posting one video to Instagram, by hand or on its approved day. No network: hosting and Graph are fakes. */

import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CopyrightStop, InstagramAdapter, reelFields } from "../../scripts/syndication/adapters/instagram.ts";
import { loadLedger } from "../../scripts/syndication/ledger.ts";
import { approvalCode, captionProblems, heldDays, loadReels, reelFindings, reelPath, runDueReel, runReel, type ReelFile } from "../../scripts/syndication/reel.ts";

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
    const of = approvalCode(reel.caption, sha(VIDEO), sha(COVER), { evenIfFlagged: true });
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

describe("a scheduled video", () => {
  const DAY = "2027-01-05";
  const at = (iso: string) => new Date(iso);
  const MORNING = at("2027-01-05T17:23:00Z"); // 09:23 in Los Angeles
  const queued = (postOn = DAY): ReelFile => ({
    ...approved(),
    approved: { on: "2026-12-28", of: approvalCode("Three nights, one song.", sha(VIDEO), sha(COVER), { postOn }), postOn },
  });
  const put = (slug: string, reel: ReelFile) => writeFileSync(join(dir, "reels", `${slug}.json`), JSON.stringify(reel));
  const due = (now: Date, over = {}) => runDueReel(true, { ...deps(), dir: join(dir, "reels"), now, ...over });
  const reels = () => loadReels(join(dir, "reels"));
  const ledger = () => loadLedger(join(dir, "ledger.json"));
  beforeEach(() => mkdirSync(join(dir, "reels")));

  it("posts once, on its day, from 09:00 local", async () => {
    put("clip", queued());
    for (const early of ["2027-01-04T20:00:00Z", "2027-01-05T10:00:00Z", "2027-01-05T16:59:00Z"]) await due(at(early));
    expect(poster.postReel).not.toHaveBeenCalled();
    await due(MORNING);
    await due(at("2027-01-05T18:52:00Z"));
    expect(poster.postReel).toHaveBeenCalledTimes(1);
    expect(ledger().entries).toMatchObject([{ slug: "reel-clip", status: "posted" }]);
  });

  it("never posts late, and never a video with no day", async () => {
    put("late", queued());
    put("by-hand", approved());
    await due(at("2027-01-06T18:00:00Z"));
    expect(poster.postReel).not.toHaveBeenCalled();
    await expect(runReel("late", queued(), true, { ...deps(), now: at("2027-01-06T18:00:00Z") })).rejects.toThrow(/has passed/);
  });

  it("can't be posted by hand before its day, or moved to another without approval", async () => {
    const now = at("2027-01-03T18:00:00Z");
    await runReel("clip", queued(), false, { ...deps(), now });
    expect(lines.join("\n")).toContain(`Ready, and waiting for ${DAY}`);
    await expect(runReel("clip", queued(), true, { ...deps(), now })).rejects.toThrow(/not today/);
    const moved = queued();
    moved.approved!.postOn = "2027-01-03";
    await expect(runReel("clip", moved, true, { ...deps(), now })).rejects.toThrow(/changed since the owner approved/);
    expect(poster.postReel).not.toHaveBeenCalled();
  });

  it("says ahead of time when its day is kept for On This Day", async () => {
    const held = { ...deps(), now: at("2027-01-03T18:00:00Z"), heldForOnThisDay: (d: string) => d === DAY };
    await runReel("clip", queued(), false, held);
    expect(lines.join("\n")).toContain(`${DAY} is kept for an On This Day post`);
  });

  it("still refuses while paused", async () => {
    put("clip", queued());
    writeFileSync(join(dir, "pause.json"), JSON.stringify({ paused: true }));
    await expect(due(MORNING)).rejects.toThrow(/paused/);
    expect(poster.postReel).not.toHaveBeenCalled();
  });

  it("tries again after a network failure, but not after a copyright stop", async () => {
    put("clip", queued());
    const failing = { postReel: vi.fn().mockRejectedValue(new Error("502")) };
    await expect(due(MORNING, { poster: failing })).rejects.toThrow("502");
    expect(reels().get("clip")!.stopped).toBeUndefined();

    const flagged = { postReel: vi.fn().mockRejectedValue(new CopyrightStop("a match")) };
    await expect(due(MORNING, { poster: flagged })).rejects.toThrow("a match");
    expect(reels().get("clip")!.stopped).toEqual({ on: DAY, why: "a match" });
    await due(MORNING, { poster: flagged });
    expect(flagged.postReel).toHaveBeenCalledTimes(1);
    await expect(runReel("clip", reels().get("clip")!, true, { ...deps(), now: MORNING })).rejects.toThrow(/stopped on/);
  });

  it("keeps its day free of notes, also after it has posted, unless it was stopped", async () => {
    put("clip", queued());
    put("by-hand", approved());
    expect([...heldDays([], MORNING, reels())]).toEqual([DAY]);
    await due(MORNING);
    expect([...heldDays([], MORNING, reels())]).toEqual([DAY]);
    expect([...heldDays([], MORNING, new Map([["clip", { ...queued(), stopped: { on: DAY, why: "x" } }]]))]).toEqual([]);
  });

  it("warns ahead of time when an added show turns its day into an On This Day one", () => {
    put("clip", queued());
    const now = at("2027-01-02T18:00:00Z");
    expect(reelFindings(reels(), ledger(), now, { onThisDay: ["2027-01-04"] })).toEqual([]);
    expect(reelFindings(reels(), ledger(), now, { onThisDay: [DAY] })).toMatchObject([{ key: "syndication:reel:clip:clash" }]);
  });

  it("reports a file it can't read or a day it can't use, and carries on with the rest", async () => {
    put("clip", queued());
    put("odd-day", queued("2027-1-5"));
    writeFileSync(join(dir, "reels", "broken.json"), '{ "caption": "x", }');
    writeFileSync(join(dir, "reels", "number-day.json"), JSON.stringify({ ...queued(), approved: { postOn: 20270105 } }));
    const unreadable: string[] = [];
    const found = loadReels(join(dir, "reels"), unreadable);
    expect(reelFindings(found, ledger(), MORNING, { unreadable }).map((f) => f.key)).toEqual([
      "syndication:reel:broken:unreadable",
      "syndication:reel:number-day:unreadable",
      "syndication:reel:odd-day:bad-day",
    ]);
    await due(MORNING);
    expect(poster.postReel).toHaveBeenCalledTimes(1);
  });

  it("tells the owner when it was missed or stopped, and stops telling once it posts", async () => {
    put("clip", queued());
    expect(reelFindings(reels(), ledger(), MORNING)).toEqual([]);
    expect(reelFindings(reels(), ledger(), at("2027-01-06T18:00:00Z"))).toMatchObject([{ key: "syndication:reel:clip:missed" }]);
    const stopped = new Map([["clip", { ...queued(), stopped: { on: DAY, why: "a match" } }]]);
    expect(reelFindings(stopped, ledger(), MORNING)).toMatchObject([{ key: "syndication:reel:clip:stopped" }]);
    await due(MORNING);
    expect(reelFindings(reels(), ledger(), at("2027-01-06T18:00:00Z"))).toEqual([]);
  });
});

describe("the committed posts", () => {
  it("are approved exactly as committed: this file is public, so no drafts", () => {
    const unreadable: string[] = [];
    const reels = loadReels(undefined, unreadable);
    expect(unreadable).toEqual([]);
    for (const [slug, { caption, approved: ok, video, cover }] of reels) {
      expect(captionProblems(caption), slug).toEqual([]);
      expect(ok?.on, slug).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(ok?.of, slug).toBe(approvalCode(caption, video!.sha256, cover!.sha256, ok));
    }
  });

  it("never put two videos on one day", () => {
    const days = [...loadReels().values()].flatMap((r) => r.approved?.postOn ?? []);
    expect(new Set(days).size).toBe(days.length);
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
      const err = await stopped.adapter.postReel(reel).catch((e: unknown) => e);
      expect(String(err)).toMatch(/copyright.*Nothing was published/);
      // Final unless the check is still running, which a later scheduled run may try again.
      expect(err instanceof CopyrightStop).toBe(!name.includes("never finishes"));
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
