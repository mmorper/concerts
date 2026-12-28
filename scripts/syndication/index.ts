#!/usr/bin/env tsx
/**
 * Social Syndication — CLI entry point.
 *
 * Usage:
 *   npm run syndicate                        # post the new notes
 *   npm run syndicate -- --dry-run           # build payloads, print, post nothing
 *   npm run syndicate -- --seed-ledger       # suppress the back catalogue (run this FIRST)
 *   npm run syndicate -- --retract <slug>    # delete from every channel it posted to
 *   npm run syndicate -- --pause "reason"    # STOP all posting until resumed
 *   npm run syndicate -- --resume            # allow posting again
 *   npm run syndicate -- --status            # is posting on or off?
 *   npm run syndicate -- --channels bluesky  # restrict the fan-out
 *   npm run syndicate -- --drip              # one archived note, if the spacing plan says it is due
 *   npm run syndicate -- --backlog 1         # one archived note now, ignoring the spacing
 *   npm run syndicate -- --limit 2 --no-jitter
 *
 * Seeding is not optional on a fresh ledger: 57 notes are already published,
 * and an unseeded first run fires all of them at once.
 */

import { config } from "dotenv";
config({ override: true });

import { existsSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { join } from "path";

import { run, loadArchive, DEFAULT_OPTIONS, type RunOptions, type RunSummary } from "./run.ts";
import { deriveDesk, type DraftLite } from "./desk.ts";
import { BlueskyAdapter } from "./adapters/bluesky.ts";
import { MastodonAdapter } from "./adapters/mastodon.ts";
import { InstagramAdapter } from "./adapters/instagram.ts";
import { latestShowOf, localTime } from "./drip.ts";
import { attendedShows } from "../on-this-day/brief.ts";
import { publishableDays } from "../on-this-day/detect.ts";
import type { Concert } from "../../src/types/concert.ts";
import { deriveHealth, reportHealthAlerts, type SyndicationHealth } from "./health.ts";
import { loadLedger } from "./ledger.ts";
import { ROOT, buildPayload } from "./payload.ts";
import { loadReels, reelFindings, scheduledReelDays } from "./reel.ts";
import { CHANNELS, IMPLEMENTED_CHANNELS, type Channel } from "./types.ts";
import { isChannelPaused, pause, pauseChannel, resume, resumeChannel, readPause, PAUSE_PATH } from "./pause.ts";

const args = process.argv.slice(2);

function fail(message: string): never {
  console.error(`❌ ${message}`);
  process.exit(1);
}

function flag(name: string): boolean {
  return args.includes(`--${name}`);
}

/**
 * A flag present with no value returns undefined, not the next flag: `--retract
 * --dry-run` must be an error, never a run that quietly falls through to
 * posting because `retract` looked absent.
 */
function value(name: string): string | undefined {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  const next = args[idx + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`--${name} requires a value`);
  }
  return next;
}

function parseChannels(raw: string | undefined): Channel[] {
  if (!raw) return [...DEFAULT_OPTIONS.channels];
  const requested = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = requested.filter((c) => !CHANNELS.includes(c as Channel));
  if (unknown.length) {
    throw new Error(`Unknown channel(s): ${unknown.join(", ")}. Known: ${CHANNELS.join(", ")}`);
  }
  return requested as Channel[];
}

function parsePositive(name: string, fallback: number): number {
  const raw = value(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative integer, got "${raw}"`);
  }
  return parsed;
}

function parseArgs(): RunOptions {
  return {
    ...DEFAULT_OPTIONS,
    dryRun: flag("dry-run"),
    seedLedger: flag("seed-ledger"),
    retract: value("retract"),
    correct: value("correct"),
    channels: parseChannels(value("channels")),
    limit: parsePositive("limit", DEFAULT_OPTIONS.limit),
    backlog: parsePositive("backlog", 0),
    drip: flag("drip"),
    jitterMinutes: flag("no-jitter") ? 0 : parsePositive("jitter", DEFAULT_OPTIONS.jitterMinutes),
  };
}

// A bad flag is an operator mistake, not a bug: say what is wrong on one line
// rather than printing a stack trace over it.
let options: RunOptions;
try {
  options = parseArgs();
} catch (err) {
  fail((err as Error).message);
}

// ── Kill switch, handled before anything else ────────────────────────────────
//
// These write or read one small file and exit. They deliberately do not load
// the archive, touch the ledger, or need credentials — "stop everything" must
// work even when something else is broken.
if (flag("status")) {
  const verdict = readPause();
  console.log(
    verdict.paused
      ? `⛔ Syndication is PAUSED\n   ${verdict.detail}\n   Resume with: npm run syndicate -- --resume`
      : "✅ Syndication is ACTIVE — posts will go out."
  );
  // Shown even when the global switch is on, so "what is engaged" is one
  // question with one answer rather than a thing you discover after resuming.
  const stopped = Object.entries(verdict.channels);
  if (stopped.length) {
    console.log(verdict.paused ? "\n   Also stopped individually:" : "\n   Stopped channels:");
    for (const [channel, why] of stopped) console.log(`     ⛔ ${channel} — ${why}`);
    console.log(`   Resume one with: npm run syndicate -- --resume --channels <name>`);
  } else if (!verdict.paused) {
    console.log("   Every channel is live.");
  }
  console.log(`   Switch: ${PAUSE_PATH}`);
  process.exit(0);
}

/**
 * `--channels` on a pause or resume scopes it. Parsed leniently on purpose: an
 * unknown channel name must not stop somebody stopping a channel.
 */
function pauseTargets(): Channel[] {
  let raw: string | undefined;
  try {
    raw = value("channels");
  } catch {
    raw = undefined;
  }
  if (!raw) return [];
  return raw
    .split(",")
    .map((c) => c.trim())
    .filter((c): c is Channel => CHANNELS.includes(c as Channel));
}

if (args.includes("--pause")) {
  let reason: string;
  try {
    reason = value("pause") ?? "";
  } catch {
    // A pause must never fail for want of a reason — take it, then complain.
    reason = "";
  }
  reason = reason || "paused from the CLI, no reason given";
  const targets = pauseTargets();

  if (targets.length) {
    for (const channel of targets) pauseChannel(channel, reason);
    console.log(`⛔ PAUSED: ${targets.join(", ")}. Every other channel keeps posting.`);
  } else {
    const state = pause(reason);
    console.log("⛔ Syndication PAUSED. Nothing will post until it is resumed.");
    console.log(`   Reason: ${state.reason}`);
  }
  console.log(`   Written: ${PAUSE_PATH}`);
  console.log("\n   ⚠️  COMMIT AND PUSH THIS FILE — the scheduled workflow reads it");
  console.log("       from the repository, not from your machine.\n");
  process.exit(0);
}

if (flag("resume")) {
  const targets = pauseTargets();
  if (targets.length) {
    for (const channel of targets) resumeChannel(channel);
    console.log(`✅ RESUMED: ${targets.join(", ")}.`);
    // Said plainly, because resuming a channel while everything is stopped
    // looks like it worked and posts nothing.
    if (readPause().paused) {
      console.log("   ⚠️  The GLOBAL switch is still engaged, so this posts nothing yet.");
      console.log("       Lift it with: npm run syndicate -- --resume");
    }
  } else {
    resume();
    console.log("✅ Syndication RESUMED. Posts will go out on the next run.");
    const stopped = Object.keys(readPause().channels);
    if (stopped.length) {
      console.log(`   Still stopped individually: ${stopped.join(", ")}`);
    }
  }
  console.log(`   Written: ${PAUSE_PATH}`);
  console.log("\n   Remember to commit and push.\n");
  process.exit(0);
}

console.log("📡 Social Syndication\n");
if (options.dryRun) console.log("   Mode: dry-run (nothing posted, ledger untouched)");
if (options.seedLedger) console.log("   Mode: seed-ledger");
if (options.retract) console.log(`   Mode: retract ${options.retract}`);
if (options.correct) console.log(`   Mode: correct ${options.correct}`);
console.log(`   Channels: ${options.channels.join(", ")}`);
console.log();

/**
 * Write `public/data/syndication-health.json` and report its alerts to the owner.
 *
 * Published under `public/` rather than kept in `data/` so the operator
 * dashboard can read it the same way it reads every other archive file — over
 * HTTPS, with no token and no GitHub API call. It holds timestamps and counts
 * that are already public in a public repo.
 *
 * The file going STALE is itself the signal. If the workflow stops being
 * scheduled — which has happened twice — nothing here updates, and the
 * dashboard's freshness check is what notices.
 */
async function writeHealth(options: RunOptions, summary: RunSummary): Promise<void> {
  const healthPath = join(ROOT, "public/data/syndication-health.json");
  const ledger = loadLedger();
  const pause = readPause();

  let previous: SyndicationHealth | undefined;
  try {
    if (existsSync(healthPath)) previous = JSON.parse(readFileSync(healthPath, "utf8"));
  } catch {
    // A corrupt health file must not stop a run or poison the new one. Unlike
    // the ledger — where corruption throws, because starting fresh there would
    // re-post the archive — starting fresh here costs one failure's history.
    previous = undefined;
  }

  const now = new Date().toISOString();
  const health = deriveHealth(ledger, {
    channels: options.channels,
    previous,
    run: {
      posted: summary.posted,
      failed: summary.failed,
      blocked: summary.skipped.filter((s) => s.reason.startsWith("claim check")).length,
    },
    paused: { paused: Boolean(pause.paused), reason: pause.detail || undefined },
    now,
  });

  writeFileSync(healthPath, JSON.stringify(health, null, 2) + "\n");
  console.log(`   ✓ health written: ${healthPath.replace(ROOT + "/", "")}`);

  await reportHealthAlerts(health, {
    now,
    run: options,
    allChannels: DEFAULT_OPTIONS.channels,
    pausedChannels: Object.keys(pause.channels),
    extra: reelFindings(loadReels(), ledger, new Date(now)),
  });
}

/** Every draft in a folder. One unreadable file is skipped, not fatal. */
function readDrafts(dir: string): DraftLite[] {
  const path = join(ROOT, dir);
  if (!existsSync(path)) return [];
  const out: DraftLite[] = [];
  for (const name of readdirSync(path).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const d = JSON.parse(readFileSync(join(path, name), "utf8")) as DraftLite;
      if (typeof d.id === "string") out.push(d);
    } catch {
      console.warn(`   ⚠️  unreadable draft skipped: ${dir}/${name}`);
    }
  }
  return out;
}

/**
 * The days ahead that are kept for an On This Day post or a scheduled video, so no note is
 * sent or planned on one.
 * Two hundred days covers the whole planned queue with room to spare.
 */
function heldDays(concerts: Concert[], now: Date): Set<string> {
  const today = localTime(now).day;
  return new Set([
    ...publishableDays(attendedShows(concerts, today), today, 200),
    ...scheduledReelDays(loadReels(), loadLedger()),
  ]);
}

/** Write `public/data/posting-desk.json`: the queue, the drafts awaiting approval, what went out. */
function writeDesk(): void {
  const deskPath = join(ROOT, "public/data/posting-desk.json");
  const { posts, sources, onThisDay } = loadArchive();
  const cardSources = {
    ...sources,
    // Cards are drawn at post time, so a missing one says nothing here (as in the run's own selection).
    cardExists: (p: string) => (p.startsWith(".renditions/") ? true : existsSync(join(ROOT, p))),
  };
  const verdict = readPause();
  const desk = deriveDesk({
    posts,
    ledger: loadLedger(),
    eligible: (post) => buildPayload(post, cardSources).eligible,
    latestShow: (post) => latestShowOf(post, sources.concerts),
    noteDrafts: readDrafts("data/note-drafts"),
    socialDrafts: readDrafts("data/social-drafts"),
    publishedOnThisDay: onThisDay.map((p) => p.slug),
    heldDays: heldDays(sources.concerts, new Date()),
    // The same adapters the run builds, asked only whether their credentials are present.
    channels: [new BlueskyAdapter(), new MastodonAdapter(), new InstagramAdapter()]
      .filter((a) => IMPLEMENTED_CHANNELS.includes(a.channel))
      .map((a) => ({ channel: a.channel, paused: isChannelPaused(a.channel, verdict), configured: a.configured() })),
    now: new Date(),
  });
  writeFileSync(deskPath, JSON.stringify(desk, null, 2) + "\n");
  console.log(`   ✓ posting desk written: ${desk.queue.length} queued, ${desk.waiting.length} awaiting approval`);
}

// On This Day has its day, and so has a scheduled video. Worked out here, from the archive, so `run` stays a function of its inputs.
options.heldDays = heldDays(loadArchive().sources.concerts, new Date());

run(options)
  .then(async (summary) => {
    // Health is written on EVERY completed run, including a dry run's sibling
    // cases and a paused one — "the job ran and did nothing" and "the job did
    // not run" are different facts, and only one of them is a fault. A dry run
    // is excluded because it must touch no state at all.
    if (!options.dryRun) {
      try {
        await writeHealth(options, summary);
      } catch (e) {
        // Never fail a run over its own telemetry. A posted note is the point;
        // the health file is how we find out later.
        console.warn("   ⚠️  health file not written:", (e as Error).message);
      }
      try {
        writeDesk();
      } catch (e) {
        console.warn("   ⚠️  posting desk not written:", (e as Error).message);
      }
    }

    console.log();
    if (summary.posted.length) console.log(`✅ Posted ${summary.posted.length}`);
    if (summary.retracted.length) console.log(`🗑  Retracted ${summary.retracted.length}`);
    if (summary.skipped.length) console.log(`⏭  Skipped ${summary.skipped.length} ineligible`);
    if (summary.failed.length) {
      // Loud, not silent (#337). A silent partial failure is how a channel
      // quietly stops posting for a month without anyone noticing.
      console.error(`\n❌ ${summary.failed.length} failure(s):`);
      for (const f of summary.failed) console.error(`   ${f.channel} ← ${f.slug}: ${f.error}`);
      process.exit(1);
    }
    console.log();
  })
  .catch((err) => {
    console.error("\n❌ Syndication failed:", err.message ?? err);
    process.exit(1);
  });
