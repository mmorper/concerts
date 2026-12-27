#!/usr/bin/env tsx
/**
 * One video to Instagram, by hand. Nothing schedules this.
 *
 *   npm run reel -- now-spinning                            # dry run: print what would be sent
 *   npm run reel -- now-spinning --upload film.mp4 cover.jpg  # host the files (owner's Mac)
 *   npm run reel -- now-spinning --post                     # post it
 *
 * The post lives in `data/reels/<slug>.json`. `approvedOn` is set by hand on the owner's
 * word for that video and that caption, never by a model's own judgment, and `--post`
 * refuses without it. Instagram's API has refused every delete, so a bad post has to be
 * removed in the app: the dry run is the default for that reason.
 *
 * Both files are pinned by SHA-256. What was approved is what goes out, or nothing does.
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
import { CHANNEL_LIMITS } from "./budgets.ts";
import { hostConfigFromEnv, R2Host } from "./host.ts";
import { findEntry, LEDGER_PATH, loadLedger, recordPost, REEL_PREFIX, saveLedger } from "./ledger.ts";
import { isChannelPaused, PAUSE_PATH, readPause } from "./pause.ts";
import { ROOT } from "./payload.ts";

export interface HostedFile {
  url: string;
  sha256: string;
}

export interface ReelFile {
  caption: string;
  /** YYYY-MM-DD the owner approved this video with this caption. Absent = not approved. */
  approvedOn?: string;
  video?: HostedFile;
  cover?: HostedFile;
}

/** Instagram's published limits for a Reel and its cover. */
const MAX_VIDEO_BYTES = 300_000_000;
const MAX_COVER_BYTES = 8_000_000;
const MAX_HASHTAGS = 30;

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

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
  const ledgerSlug = `${REEL_PREFIX}${slug}`;
  const ledger = loadLedger(ledgerPath);

  const [video, cover] = await Promise.all([
    checkHosted("video", reel.video, videoProblems, fetchImpl),
    checkHosted("cover", reel.cover, coverProblems, fetchImpl),
  ]);
  const blockers = [...captionProblems(reel.caption), ...video.found, ...cover.found];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reel.approvedOn ?? "")) blockers.push("the owner has not approved it (no approvedOn date)");
  const row = findEntry(ledger, ledgerSlug, "instagram");
  if (row) blockers.push(`it is already in the ledger as ${row.status}`);
  const pause = readPause(pausePath);
  if (isChannelPaused("instagram", pause)) blockers.push(`posting is paused: ${pause.detail || pause.channels.instagram}`);

  const request: ReelPost = {
    videoUrl: reel.video?.url ?? "",
    coverUrl: reel.cover?.url ?? "",
    caption: reel.caption,
  };
  log(`Instagram Reel: ${slug}\n`);
  for (const [name, text] of Object.entries(reelFields(request))) {
    log(name === "caption" ? `caption (${text.length} characters):\n---\n${text}\n---` : `${name}: ${text || "(none yet)"}`);
  }
  log(`\nvideo ${(video.bytes / 1e6).toFixed(1)} MB, cover ${(cover.bytes / 1e6).toFixed(1)} MB`);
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
  // A new file is a new post to approve.
  const next: ReelFile = {
    caption: reel.caption,
    video: await put(video, "mp4", "video/mp4"),
    cover: await put(cover, "jpg", "image/jpeg"),
  };
  writeFileSync(reelPath(slug), JSON.stringify(next, null, 2) + "\n");
  console.log(`Uploaded. Addresses written to data/reels/${slug}.json; approvedOn is cleared.`);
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
