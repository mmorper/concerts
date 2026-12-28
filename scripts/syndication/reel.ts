#!/usr/bin/env tsx
/**
 * One approved video to Instagram, by hand or on the day the owner approved for it.
 *
 *   npm run reel -- now-spinning                            # dry run: print what would be sent
 *   npm run reel -- now-spinning --upload film.mp4 cover.jpg  # host the files (owner's Mac)
 *   npm run reel -- now-spinning --post                     # post it now
 *   npm run reel -- --due --post                            # post today's scheduled video, if any
 *
 * The post lives in `data/reels/<slug>.json`, which is public, so a caption is written there
 * only once the owner has approved that exact text. `approved` is set by hand on his word,
 * never by a model's own judgment, and `--post` refuses without it. Instagram's API has
 * refused every delete, so a bad post has to be removed in the app: the dry run is the
 * default for that reason.
 *
 * `approved.of` is a code made from the caption and both files. Change any of them and the
 * approval no longer matches: what was approved is what goes out, or nothing does.
 *
 * `approved.postOn` puts the video in the queue: the Syndicate schedule posts it that day and
 * no other. The day is part of the code too. No note goes out on it (`heldDays`), and
 * a day that passes without the post becomes an email to the owner (`reelFindings`).
 */

import { config } from "dotenv";
config({ quiet: true });

import { createHash } from "crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";

import { isFaststart } from "../media/web-video.ts";
import { CopyrightStop, InstagramAdapter, reelFields, type ReelPost } from "./adapters/instagram.ts";
import type { PostResult } from "./adapters/types.ts";
import type { SyndicationLedger } from "./types.ts";
import type { Concert } from "../../src/types/concert.ts";
import type { Finding } from "../utils/owner-alert.ts";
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
    /** The local day (America/Los_Angeles) it posts itself, YYYY-MM-DD. Absent: by hand only. */
    postOn?: string;
  };
  /** Set by a scheduled run when Instagram's copyright check stopped it, so later runs don't retry. */
  stopped?: { on: string; why: string };
  video?: HostedFile;
  cover?: HostedFile;
}

/** Instagram's published limits for a Reel and its cover. */
const MAX_VIDEO_BYTES = 300_000_000;
const MAX_COVER_BYTES = 8_000_000;
const MAX_HASHTAGS = 30;
/** A scheduled video leaves on the first run at or after this local time: 09:00. */
const SCHEDULE_FROM_MINUTE = 9 * 60;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const REELS_DIR = join(ROOT, "data", "reels");

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Identifies one caption with one video and one cover. The dry run prints it. */
export function approvalCode(
  caption: string,
  videoSha: string,
  coverSha: string,
  choices: { evenIfFlagged?: boolean; postOn?: string } = {}
): string {
  // Both choices are part of what he approves, so neither can be added or changed afterwards.
  const parts = [
    caption,
    videoSha,
    coverSha,
    ...(choices.evenIfFlagged ? ["even-if-flagged"] : []),
    ...(choices.postOn ? [`post-on:${choices.postOn}`] : []),
  ];
  return sha256(Buffer.from(JSON.stringify(parts))).slice(0, 16);
}

export function reelPath(slug: string): string {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`"${slug}" is not a video slug, such as now-spinning`);
  return join(REELS_DIR, `${slug}.json`);
}

/**
 * Every committed video post, by slug. A file that can't be read is left out and named in
 * `unreadable`: these are edited by hand, and one bad comma must not stop the notes or a retraction.
 */
export function loadReels(dir: string = REELS_DIR, unreadable: string[] = []): Map<string, ReelFile> {
  const reels = new Map<string, ReelFile>();
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")).sort() : [];
  for (const name of names) {
    const slug = name.slice(0, -5);
    try {
      const reel = JSON.parse(readFileSync(join(dir, name), "utf8")) as ReelFile;
      if (typeof reel?.caption !== "string") throw new Error("no caption");
      if (typeof (reel.approved?.postOn ?? "") !== "string") throw new Error("the day is not text");
      reels.set(slug, reel);
    } catch {
      unreadable.push(slug);
    }
  }
  return reels;
}

/** Scheduled videos that have no ledger row yet, soonest first. */
function scheduled(reels: Map<string, ReelFile>, ledger: SyndicationLedger): Array<{ slug: string; day: string; reel: ReelFile }> {
  return [...reels]
    .flatMap(([slug, reel]) => (reel.approved?.postOn ? [{ slug, day: reel.approved.postOn, reel }] : []))
    .filter(({ slug }) => !findEntry(ledger, `${REEL_PREFIX}${slug}`, "instagram"))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * The days ahead that are kept for an On This Day post or a scheduled video, so no note is
 * sent or planned on one. Two hundred days covers the whole planned queue with room to spare.
 * A video keeps its day after it has posted: a later run must not add a note to it.
 */
export function heldDays(concerts: Concert[], now: Date, reels: Map<string, ReelFile>): Set<string> {
  return new Set([...onThisDayDays(concerts, now), ...videoDays(reels)]);
}

/** The next two hundred days' On This Day days. */
export function onThisDayDays(concerts: Concert[], now: Date): string[] {
  const today = localTime(now).day;
  return publishableDays(attendedShows(concerts, today), today, 200);
}

/** The days of scheduled videos alone. */
export function videoDays(reels: Map<string, ReelFile>): Set<string> {
  return new Set([...reels.values()].flatMap((r) => (r.approved?.postOn && !r.stopped ? [r.approved.postOn] : [])));
}

/** Scheduled videos that did not go out, for the owner's email. Each clears once it posts or its file changes. */
export function reelFindings(
  reels: Map<string, ReelFile>,
  ledger: SyndicationLedger,
  now: Date,
  { unreadable = [], onThisDay = [] }: { unreadable?: readonly string[]; onThisDay?: readonly string[] } = {}
): Finding[] {
  const today = localTime(now).day;
  const bad = unreadable.map((slug) => ({
    key: `syndication:reel:${slug}:unreadable`,
    text: `the file for the video "${slug}" can't be read, so it will not post`,
  }));
  const late = scheduled(reels, ledger).flatMap(({ slug, day, reel }) => {
    if (reel.stopped) return [{ key: `syndication:reel:${slug}:stopped`, text: `the video "${slug}" was not posted: ${reel.stopped.why}` }];
    if (!DAY.test(day)) return [{ key: `syndication:reel:${slug}:bad-day`, text: `the video "${slug}" has no valid day ("${day}"), so it will not post` }];
    if (day < today) return [{ key: `syndication:reel:${slug}:missed`, text: `the video "${slug}" was due on ${day} and did not go out` }];
    // A show added later can turn a video's day into an On This Day one. That post can only go
    // out that day, so it keeps the day and the video needs a new one: say so while there's time.
    if (onThisDay.includes(day)) return [{ key: `syndication:reel:${slug}:clash`, text: `the video "${slug}" is planned for ${day}, which is now kept for an On This Day post, so it needs a new day` }];
    return [];
  });
  return [...bad, ...late];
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
  const postOn = reel.approved?.postOn;
  // A video waiting for its day is checked against that day, so a clash shows before it arrives.
  const day = postOn && postOn > today ? postOn : today;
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
    reel.video && reel.cover && approvalCode(reel.caption, reel.video.sha256, reel.cover.sha256, { evenIfFlagged, postOn });
  if (!DAY.test(reel.approved?.on ?? "")) blockers.push("the owner has not approved it");
  else if (reel.approved?.of !== code) blockers.push("the caption, a file, the day or the copyright choice has changed since the owner approved it");
  if (postOn !== undefined && !DAY.test(postOn)) blockers.push(`"${postOn}" is not a day to post on`);
  else if (postOn && postOn < today) blockers.push(`it was approved for ${postOn}, which has passed`);
  if (reel.stopped) blockers.push(`it was stopped on ${reel.stopped.on}: ${reel.stopped.why}`);
  const row = findEntry(ledger, ledgerSlug, "instagram");
  if (row) blockers.push(`it is already in the ledger as ${row.status}`);
  // A day gets one post, and On This Day has the day when both could go: a Reel would
  // make Syndicate skip that day's post, which then expires.
  if (ledger.entries.some((e) => e.status === "posted" && e.postedAt && localTime(new Date(e.postedAt)).day === day)) {
    blockers.push("something else was already posted today, and a day gets one post");
  }
  if ((deps.heldForOnThisDay ?? heldForOnThisDay)(day)) blockers.push(`${day === today ? "today" : day} is kept for an On This Day post`);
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
  const early = day > today;
  if (postOn) log(`posts itself on: ${postOn}`);
  log(
    blockers.length
      ? `\nNot ready to post:\n${blockers.map((b) => `  - ${b}`).join("\n")}`
      : early
        ? `\nReady, and waiting for ${postOn}.`
        : "\nReady to post."
  );

  if (!post) {
    log("\nDry run. Nothing was sent to Instagram.");
    return undefined;
  }
  if (early) blockers.push(`it was approved for ${postOn}, not today`);
  if (blockers.length) throw new Error(`${slug} was not posted: ${blockers.join("; ")}`);

  const result = await (deps.poster ?? new InstagramAdapter()).postReel(request);
  recordPost(ledger, { slug: ledgerSlug, platform: "instagram", uri: result.uri });
  saveLedger(ledger, ledgerPath);
  log(`\nPosted: ${result.permalink ?? result.uri}`);
  return result;
}

/**
 * Post today's scheduled video, if there is one and it is late enough in the day. The schedule
 * runs about hourly, so a network failure is simply tried again. A copyright stop is not: it
 * is written into the file, which ends the attempts and reaches the owner by email.
 */
export async function runDueReel(post: boolean, deps: ReelDeps & { dir?: string } = {}): Promise<PostResult | undefined> {
  const { log = console.log, dir = REELS_DIR } = deps;
  const now = deps.now ?? new Date();
  const { day, minute } = localTime(now);
  const due = scheduled(loadReels(dir), loadLedger(deps.ledgerPath ?? LEDGER_PATH)).find((r) => r.day === day && !r.reel.stopped);
  if (!due) {
    log("No video is due today.");
    return undefined;
  }
  if (minute < SCHEDULE_FROM_MINUTE) {
    log(`${due.slug} is due today, from 09:00 America/Los_Angeles.`);
    return undefined;
  }
  try {
    return await runReel(due.slug, due.reel, post, { ...deps, now });
  } catch (err) {
    if (err instanceof CopyrightStop) {
      const stopped = { on: day, why: err.message };
      writeFileSync(join(dir, `${due.slug}.json`), JSON.stringify({ ...due.reel, stopped }, null, 2) + "\n");
    }
    throw err;
  }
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
  if (args[0] === "--due") {
    if (args.length > 2 || (args[1] !== undefined && args[1] !== "--post")) throw new Error("usage: npm run reel -- --due [--post]");
    await runDueReel(args[1] === "--post");
    return;
  }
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
