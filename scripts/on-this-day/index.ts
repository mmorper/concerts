#!/usr/bin/env tsx
/**
 * On This Day — CLI (#333).
 *
 * Writes a DRAFT of today's On This Day post to data/social-drafts/ and stops.
 * It renders no card, changes nothing in public/data and posts nothing. With
 * --publish it writes no draft: it takes the draft the owner approved for
 * today, renders its card and adds it to on-this-day.json (see publish.ts). The
 * text is written by the social writer (scripts/liner-notes/write-social.ts):
 * brief, writer, code gates, then a judge on a different model.
 *
 * Usage:
 *   npm run generate:on-this-day                    # today, by the date in California
 *   npm run generate:on-this-day -- --date 2026-06-04
 *   npm run generate:on-this-day -- --brief         # print the brief; no model call, no file
 *   npm run generate:on-this-day -- --dry-run       # score and print; no model call, no file
 *   npm run generate:on-this-day -- --survey        # a year of supply, no writes
 *   npm run generate:on-this-day -- --publish       # put today's APPROVED draft on file: card and on-this-day.json
 *   npm run generate:on-this-day -- --plain         # print the plain post for the day; no model call, no file
 *   npm run generate:on-this-day -- --auto          # the scheduled run: today's post on file, approved draft if there is one, else the plain post
 *
 * Most days produce nothing, and that is correct: a post is drafted only for a
 * show the owner was at, on a day that scores above the threshold.
 *
 * Requires ANTHROPIC_API_KEY, except for --brief, --dry-run, --survey, --publish, --plain and --auto.
 */

import { config } from "dotenv";
config({ override: true });

import { existsSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

import { todayIn, type LeadPhoto, type LeadSetlist } from "../liner-notes/leads.ts";
import { printSocialDraft, recentCaptions, renderSocialBrief, saveSocialDraft, writeSocial } from "../liner-notes/write-social.ts";
import { buildPost, type BuildSources } from "./build.ts";
import { cardPath, renderCard } from "./card.ts";
import { plainSocial } from "./plain.ts";
import { autoPost, checkDraft, toPost, withPost, type ApprovedSocialDraft } from "./publish.ts";
import { attendedShows, buildOnThisDayBrief } from "./brief.ts";
import { calendarDay, candidateForDay, isPublishable, PUBLISH_THRESHOLD } from "./detect.ts";
import { otdSlug, type OnThisDayData } from "./types.ts";
import type { Concert } from "../../src/types/concert.ts";
import type { LinerNotesData } from "../../src/types/liner-notes.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");
const DATA_DIR = join(ROOT, "public", "data");
const STORE = join(DATA_DIR, "on-this-day.json");

/** How far back to look when deciding an artist was "posted recently". */
const REPEAT_WINDOW = 20;

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
function value(n: string): string | undefined {
  const i = args.indexOf(`--${n}`);
  if (i === -1) return undefined;
  const next = args[i + 1];
  if (next === undefined || next.startsWith("--")) throw new Error(`--${n} requires a value`);
  return next;
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(DATA_DIR, file), "utf8")) as T;
}

function loadStore(): OnThisDayData {
  if (!existsSync(STORE)) return { generatedAt: new Date(0).toISOString(), posts: [] };
  return JSON.parse(readFileSync(STORE, "utf8")) as OnThisDayData;
}

/**
 * Setlists for the brief, exact-date entries only. #440 established that the
 * matcher used to accept a setlist from a nearby night, and `dateGap` records
 * how far off the survivors are. A post naming a song from a show five days
 * away is a fabricated memory with a citation, so any gap is left out.
 */
function loadSetlists(): LeadSetlist[] {
  const path = join(DATA_DIR, "setlists-cache.json");
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, "utf8")) as { entries?: Array<LeadSetlist & { dateGap?: number }> };
  return (raw.entries ?? []).filter((e) => e.date && !e.dateGap);
}

function sources(concerts: Concert[], setlists: LeadSetlist[]): BuildSources {
  return {
    artistsMetadata: readJson("artists-metadata.json"),
    venuesMetadata: readJson("venues-metadata.json"),
    linerNotes: readJson<LinerNotesData>("liner-notes.json").posts,
    mediaIndex: readJson("media-index.json"),
    concerts,
    datesWithSetlists: new Set(setlists.map((s) => s.date)),
  };
}

/** A year of supply at a glance — how the threshold gets re-checked. */
function survey(concerts: Concert[], from: Date): void {
  let hit = 0, publishable = 0, deferred = 0, below = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(from);
    d.setUTCDate(d.getUTCDate() + i);
    const c = candidateForDay(concerts, d);
    if (!c) continue;
    hit++;
    if (c.deferred) deferred++;
    else if (isPublishable(c)) publishable++;
    else below++;
  }
  console.log(`📅 Next 365 days from ${from.toISOString().slice(0, 10)}\n`);
  console.log(`   days with a hit:   ${hit}`);
  console.log(`   publishable:       ${publishable}  (${(publishable / 52).toFixed(1)}/week)`);
  console.log(`   deferred:          ${deferred}  (an act posted too recently)`);
  console.log(`   below threshold:   ${below}  (< ${PUBLISH_THRESHOLD})\n`);
}

async function main(): Promise<void> {
  const dryRun = flag("dry-run");
  const briefOnly = flag("brief");
  // "Today" is the date in California, where the owner is; a UTC date is tomorrow there every evening.
  const todayIso = value("date") ?? todayIn();
  const today = new Date(`${todayIso}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(todayIso) || Number.isNaN(today.getTime())) {
    throw new Error(`--date must be YYYY-MM-DD, got "${todayIso}"`);
  }

  // Only shows the owner was at, and only ones that are over. Scoring, the
  // counts in the brief and the post itself all draw on this list and no other.
  // A --date in the future must not turn shows that have not happened into past ones.
  const realToday = todayIn();
  const concerts = attendedShows(readJson<{ concerts: Concert[] }>("concerts.json").concerts, todayIso < realToday ? todayIso : realToday);

  if (flag("survey")) return survey(concerts, today);

  console.log("📅 On This Day\n");
  if (dryRun) console.log("   Mode: dry-run (no model call, no files written)");
  console.log(`   Date: ${todayIso}\n`);

  // The last N published posts decide whether an artist is too fresh to repeat.
  // The day being drafted is left out of its own window.
  const store = loadStore();
  const draftingSlug = otdSlug(today.getUTCFullYear(), calendarDay(today));
  const recentArtists = new Set(
    [...store.posts]
      .filter((p) => p.slug !== draftingSlug)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      .slice(0, REPEAT_WINDOW)
      .map((p) => p.artistNormalized)
  );

  const candidate = candidateForDay(concerts, today, { recentArtists });
  if (!candidate) {
    console.log("📭 I was at no show on this day in an earlier year. That is the normal case.\n");
    return;
  }

  console.log(
    `   ${candidate.shows.length} show${candidate.shows.length === 1 ? "" : "s"}, score ${candidate.score}:`
  );
  for (const r of candidate.reasons) console.log(`     · ${r.detail} (+${Math.round(r.points)})`);

  if (candidate.deferred) {
    console.log(`\n⏭  Deferred: ${candidate.deferred}\n`);
    return;
  }
  if (!isPublishable(candidate)) {
    console.log(`\n⏭  Below threshold (${candidate.score} < ${PUBLISH_THRESHOLD}) — not worth a post.\n`);
    return;
  }

  const setlists = loadSetlists();
  const src = sources(concerts, setlists);
  const built = buildPost(candidate, src);
  if (built.ineligible) {
    console.log(`\n⏭  ${built.ineligible}\n`);
    return;
  }

  console.log(`\n   → ${built.post.artist} · ${built.post.age} years · ${built.post.venue}`);
  for (const other of built.post.also ?? []) console.log(`     also ${other.artist} · ${other.age} years · ${other.venue}`);
  console.log(`     ${built.post.linerNoteSlug ? `cross-linked to liner note ${built.post.linerNoteSlug}` : built.post.url}`);

  if (dryRun) {
    console.log("\n✅ --dry-run: stopping before the brief and the model call.\n");
    return;
  }

  if (flag("plain")) {
    const plain = plainSocial(built.post, concerts, new Date().toISOString());
    console.log(`\nThe plain post for this day (no model call, nothing written):\n\n   ${plain.hook}\n   ${plain.caption}\n`);
    return;
  }

  if (flag("auto")) {
    // The scheduled run. An approved draft of the owner's goes out as he approved it;
    // any other day gets the plain post, written from the archive's records with no model call.
    if (todayIso !== realToday) throw new Error(`--auto publishes today's post (${realToday}); it takes no other --date`);
    if (store.posts.some((p) => p.slug === built.post.slug)) {
      console.log(`\n✅ ${built.post.slug} is already on file. Nothing to do.\n`);
      return;
    }
    const now = new Date().toISOString();
    const draftPath = join(ROOT, "data/social-drafts", `${built.post.slug}.json`);
    const draft = existsSync(draftPath) ? (JSON.parse(readFileSync(draftPath, "utf8")) as ApprovedSocialDraft) : undefined;
    const { post, words, unused } = autoPost(built.post, concerts, draft, realToday, cardPath(built.post.slug), now);
    if (unused) console.log(`\n   The draft on file is not used: ${unused}`);
    // A draft he approved that cannot be used is worth more than a log line: he expects his own words that day.
    if (unused && draft?.approvedOn) console.log(`::warning title=On This Day::The approved draft for ${realToday} was not used, and the plain post went out in its place: ${unused}`);
    // Drawn before the store is written: if the picture cannot be fetched the card throws, and the day does not publish.
    await renderCard(post, concerts);
    writeFileSync(STORE, JSON.stringify(withPost(store, post, now), null, 2) + "\n");
    console.log(`\n✅ ${built.post.slug} is on file with its card, using ${words === "approved" ? "the owner's approved post" : "the plain post"}:\n\n   ${post.social?.hook}\n   ${post.social?.caption}\n\nNothing was posted; the next Syndicate run sends it.\n`);
    return;
  }

  if (flag("publish")) {
    const draftPath = join(ROOT, "data/social-drafts", `${built.post.slug}.json`);
    if (!existsSync(draftPath)) throw new Error(`No draft for ${built.post.slug}. Draft it, and have the owner approve it, first.`);
    const draft = JSON.parse(readFileSync(draftPath, "utf8")) as ApprovedSocialDraft;
    checkDraft(draft, built.post, realToday);
    const now = new Date().toISOString();
    const post = toPost(draft, built.post, cardPath(built.post.slug), now);
    // Drawn before the store is written: if the picture cannot be fetched the card throws, and the day does not publish.
    await renderCard(post, concerts);
    writeFileSync(STORE, JSON.stringify(withPost(store, post, now), null, 2) + "\n");
    console.log(`\n✅ ${built.post.slug} is on file with its card (${post.cardPath}). Nothing was posted.\n`);
    return;
  }

  const brief = buildOnThisDayBrief(candidate, {
    build: src,
    brief: {
      concerts,
      setlists,
      photos: readJson<{ assets: LeadPhoto[] }>("media-index.json").assets,
      ownerFacts: existsSync(join(ROOT, "data/owner-facts.json"))
        ? JSON.parse(readFileSync(join(ROOT, "data/owner-facts.json"), "utf8"))
        : {},
      today: todayIso,
    },
    ownPhoto: built.post.tier === 1,
    recent: recentCaptions(ROOT, built.post.slug),
  });

  if (briefOnly) {
    console.log(`\n${renderSocialBrief(brief)}\n`);
    return;
  }
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is required.");

  // A draft and nothing more: no card is rendered, on-this-day.json is not
  // touched, and nothing is handed to syndication.
  const draft = await writeSocial(built.post.slug, brief);
  const path = saveSocialDraft(ROOT, draft);
  printSocialDraft(draft);
  console.log(`\nDraft saved to ${path.slice(ROOT.length + 1)}. Nothing was published or posted.\n`);
}

main().catch((err) => {
  console.error("\n❌ On This Day failed:", (err as Error).message ?? err);
  process.exit(1);
});
