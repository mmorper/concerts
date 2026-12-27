#!/usr/bin/env tsx
/**
 * One video to Instagram, by hand. Nothing schedules this.
 *
 *   npm run reel -- now-spinning                            # dry run: print what would be sent
 *   npm run reel -- now-spinning --upload film.mp4 cover.jpg  # host the files (owner's Mac)
 *   npm run reel -- now-spinning --post                     # post it
 *
 * The post lives in `data/reels/<slug>.json`, which is public, so a caption is written there
 * only once the owner has approved that exact text. `approved` is set by hand on his word,
 * never by a model's own judgment, and `--post` refuses without it. Instagram's API has
 * refused every delete, so a bad post has to be removed in the app: the dry run is the
 * default for that reason.
 *
 * `approved.of` is a code made from the caption and both files. Change any of them and the
 * approval no longer matches: what was approved is what goes out, or nothing does.
 */

import { config } from "dotenv";
config({ quiet: true });

import { createHash } from "crypto";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";

import { isFaststart } from "../media/web-video.ts";
import { InstagramAdapter, reelFields, type ReelPost } from "./adapters/instagram.ts";
import type { PostResult } from "./adapters/types.ts";
import { attendedShows } from "../on-this-day/brief.ts";
import { publishableDays } from "../on-this-day/detect.ts";
import { CHANNEL_LIMITS } from "./budgets.ts";
import { localTime } from "./drip.ts";
import { hostConfigFromEnv, R2Host } from "./host.ts";
import { findEntry, LEDGER_PATH, loadLedger, recordPost, REEL_PREFIX, saveLedger } from "./ledger.ts";
import { isChannelPaused, PAUSE_PATH, readPause } from "./pause.ts";
import { ROOT } from "./payload.ts";
import { loadArchive } from "./run.ts";

export interface HostedFile {
  url: string;
  sha256: string;
}

export interface ReelFile {
  caption: string;
  /** The day the owner approved it, and the `approvalCode` of what he approved. */
  approved?: {
    on: string;
    of: string;
    /** He also said to publish if Instagram's copyright check finds a match or can't tell. */
    evenIfFlagged?: true;
  };
  video?: HostedFile;
  cover?: HostedFile;
}

/** Instagram's published limits for a Reel and its cover. */
const MAX_VIDEO_BYTES = 300_000_000;
const MAX_COVER_BYTES = 8_000_000;
const MAX_HASHTAGS = 30;

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Identifies one caption with one video and one cover. The dry run prints it. */
export function approvalCode(caption: string, videoSha: string, coverSha: string, evenIfFlagged = false): string {
  // "Publish even if flagged" is part of what he approves, so it can't carry over to another video.
  const parts = [caption, videoSha, coverSha, ...(evenIfFlagged ? ["even-if-flagged"] : [])];
  return sha256(Buffer.from(JSON.stringify(parts))).slice(0, 16);
}

export function reelPath(slug: string): string {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`"${slug}" is not a video slug, such as now-spinning`);
  return join(ROOT, "data", "reels", `${slug}.json`);
}

export function captionProblems(caption: string): string[] {
  const out: string[] = [];
  if (!caption.trim()) out.push("the caption is empty");
  // The duplicate check compares captions, and Instagram trims the ends.
  if (caption !== caption.trim()) out.push("the caption starts or ends with a space or blank line");
  if (caption.length > CHANNEL_LIMITS.instagram) {
    out.push(`the caption is ${caption.length} characters (max ${CHANNEL_LIMITS.instagram})`);
  }
  if ((caption.match(/#\w+/g) ?? []).length > MAX_HASHTAGS) out.push(`more than ${MAX_HASHTAGS} hashtags`);
  return out;
}

export function videoProblems(bytes: Buffer): string[] {
  const out: string[] = [];
  if (bytes.length > MAX_VIDEO_BYTES) out.push("the video is over 300 MB");
  if (!isFaststart(bytes)) out.push("the video is not an MP4 with its index at the front");
  return out;
}

export function coverProblems(bytes: Buffer): string[] {
  const out: string[] = [];
  if (bytes.length > MAX_COVER_BYTES) out.push("the cover is over 8 MB");
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) out.push("the cover is not a JPEG");
  return out;
}

export interface ReelDeps {
  fetchImpl?: typeof fetch;
  poster?: { postReel(reel: ReelPost): Promise<PostResult> };
  ledgerPath?: string;
  pausePath?: string;
  log?: (line: string) => void;
  now?: Date;
  /** Whether a local day is kept for an On This Day post. */
  heldForOnThisDay?: (day: string) => boolean;
}

function heldForOnThisDay(day: string): boolean {
  return publishableDays(attendedShows(loadArchive().sources.concerts, day), day, 1).length > 0;
}

async function checkHosted(
  what: string,
  file: HostedFile | undefined,
  problems: (b: Buffer) => string[],
  fetchImpl: typeof fetch
): Promise<{ found: string[]; bytes: number }> {
  if (!file?.url) return { found: [`the ${what} is not uploaded yet`], bytes: 0 };
  if (!file.url.startsWith("https://")) return { found: [`the ${what} address is not https`], bytes: 0 };
  const res = await fetchImpl(file.url);
  if (!res.ok) return { found: [`the ${what} answered ${res.status} at ${file.url}`], bytes: 0 };
  const bytes = Buffer.from(await res.arrayBuffer());
  const found = problems(bytes);
  if (sha256(bytes) !== file.sha256) found.push(`the ${what} online is not the file that was recorded`);
  return { found, bytes: bytes.length };
}

/** Print the post, then send it if `post` is set and nothing stands in the way. */
export async function runReel(slug: string, reel: ReelFile, post: boolean, deps: ReelDeps = {}): Promise<PostResult | undefined> {
  const { fetchImpl = fetch, ledgerPath = LEDGER_PATH, pausePath = PAUSE_PATH, log = console.log } = deps;
  const today = localTime(deps.now ?? new Date()).day;
  const ledgerSlug = `${REEL_PREFIX}${slug}`;
  const ledger = loadLedger(ledgerPath);

  const [video, cover] = await Promise.all([
    checkHosted("video", reel.video, videoProblems, fetchImpl),
    checkHosted("cover", reel.cover, coverProblems, fetchImpl),
  ]);
  const blockers = [...captionProblems(reel.caption), ...video.found, ...cover.found];
  // No code until both files are recorded: one made from a gap would never match later.
  const evenIfFlagged = reel.approved?.evenIfFlagged === true;
  const code =
    reel.video && reel.cover && approvalCode(reel.caption, reel.video.sha256, reel.cover.sha256, evenIfFlagged);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reel.approved?.on ?? "")) blockers.push("the owner has not approved it");
  else if (reel.approved?.of !== code) blockers.push("the caption, a file or the copyright choice has changed since the owner approved it");
  const row = findEntry(ledger, ledgerSlug, "instagram");
  if (row) blockers.push(`it is already in the ledger as ${row.status}`);
  // A day gets one post, and On This Day has the day when both could go: a Reel would
  // make Syndicate skip that day's post, which then expires.
  if (ledger.entries.some((e) => e.status === "posted" && e.postedAt && localTime(new Date(e.postedAt)).day === today)) {
    blockers.push("something else was already posted today, and a day gets one post");
  }
  if ((deps.heldForOnThisDay ?? heldForOnThisDay)(today)) blockers.push("today is kept for an On This Day post");
  const pause = readPause(pausePath);
  if (isChannelPaused("instagram", pause)) blockers.push(`posting is paused: ${pause.detail || pause.channels.instagram}`);

  const request: ReelPost = {
    videoUrl: reel.video?.url ?? "",
    coverUrl: reel.cover?.url ?? "",
    caption: reel.caption,
    ...(evenIfFlagged ? { evenIfFlagged } : {}),
  };
  log(`Instagram Reel: ${slug}\n`);
  for (const [name, text] of Object.entries(reelFields(request))) {
    log(name === "caption" ? `caption (${text.length} characters):\n---\n${text}\n---` : `${name}: ${text || "(none yet)"}`);
  }
  log(
    `\nIf Instagram's copyright check finds a match or can't tell: ${evenIfFlagged ? "publish anyway" : "stop, publish nothing"}`
  );
  log(`video ${(video.bytes / 1e6).toFixed(1)} MB, cover ${(cover.bytes / 1e6).toFixed(1)} MB\napproval code: ${code ?? "(none until both files are uploaded)"}`);
  log(blockers.length ? `\nNot ready to post:\n${blockers.map((b) => `  - ${b}`).join("\n")}` : "\nReady to post.");

  if (!post) {
    log("\nDry run. Nothing was sent to Instagram.");
    return undefined;
  }
  if (blockers.length) throw new Error(`${slug} was not posted: ${blockers.join("; ")}`);

  const result = await (deps.poster ?? new InstagramAdapter()).postReel(request);
  recordPost(ledger, { slug: ledgerSlug, platform: "instagram", uri: result.uri });
  saveLedger(ledger, ledgerPath);
  log(`\nPosted: ${result.permalink ?? result.uri}`);
  return result;
}

/** Put both files on the public media bucket and record their addresses. Mac only: its `.env` holds the keys. */
async function upload(slug: string, reel: ReelFile, videoFile: string, coverFile: string): Promise<void> {
  const video = readFileSync(videoFile);
  const cover = readFileSync(coverFile);
  const problems = [...videoProblems(video), ...coverProblems(cover)];
  if (problems.length) throw new Error(problems.join("; "));
  const hosting = hostConfigFromEnv(process.env, "R2_MEDIA");
  if (!hosting) throw new Error("the R2_MEDIA_ values are missing from .env (docs/SECRETS.md)");
  const host = new R2Host(hosting);

  const put = async (bytes: Buffer, ext: string, type: string): Promise<HostedFile> => {
    const hash = sha256(bytes);
    const key = `social/${slug}-${hash.slice(0, 12)}.${ext}`;
    await host.put(key, bytes, type);
    return { url: `${hosting.publicUrl}/${key}`, sha256: hash };
  };
  const next: ReelFile = {
    ...reel,
    video: await put(video, "mp4", "video/mp4"),
    cover: await put(cover, "jpg", "image/jpeg"),
  };
  writeFileSync(reelPath(slug), JSON.stringify(next, null, 2) + "\n");
  console.log(`Uploaded. Addresses written to data/reels/${slug}.json.`);
}

async function main(args: string[]): Promise<void> {
  const [slug, flag, ...files] = args;
  const known = flag === undefined || (flag === "--post" && files.length === 0) || (flag === "--upload" && files.length === 2);
  if (!slug || !known) throw new Error("usage: npm run reel -- <slug> [--post | --upload <video.mp4> <cover.jpg>]");
  const reel = JSON.parse(readFileSync(reelPath(slug), "utf8")) as ReelFile;
  if (flag === "--upload") return upload(slug, reel, files[0], files[1]);
  await runReel(slug, reel, flag === "--post");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`❌ ${(err as Error).message}`);
    process.exit(1);
  });
}
