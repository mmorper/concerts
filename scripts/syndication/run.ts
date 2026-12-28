/**
 * Syndication run loop — fan-out, idempotency, jitter and retraction.
 *
 * The site is canonical and every social post is a deliberately lossy pointer
 * back to it. This module is the part that actually points.
 */

import { readFileSync, existsSync } from "fs";
import { launchBrowser } from "../utils/launch-browser.ts";
import { join } from "path";
import Anthropic from "@anthropic-ai/sdk";

import { BlueskyAdapter } from "./adapters/bluesky.ts";
import { MastodonAdapter } from "./adapters/mastodon.ts";
import { InstagramAdapter } from "./adapters/instagram.ts";
import type { Adapter } from "./adapters/types.ts";
import {
  alreadyHandled,
  livePlatforms,
  loadLedger,
  recordPost,
  recordCorrection,
  recordPendingCorrection,
  recordRetraction,
  saveLedger,
  seed,
  backlogSlugs,
  unseed,
  LEDGER_PATH,
} from "./ledger.ts";
import { describeSlot, dripState, latestShowOf, localTime, planDrip } from "./drip.ts";
import { buildOnThisDayPayload, buildPayload, ROOT, type PayloadSources } from "./payload.ts";
import { readPause } from "./pause.ts";
import {
  CLAIM_CACHE_PATH,
  findCached,
  hashClaimInput,
  loadClaimCache,
  recordCheck,
  saveClaimCache,
} from "./claim-cache.ts";
import { IMPLEMENTED_CHANNELS, type Channel, type SyndicationLedger, type SyndicationPayload } from "./types.ts";
import { buildFactSheet, loadOwnerFacts } from "../liner-notes/fact-sheet.ts";
import { buildAliasMap, EMPTY_ALIAS_MAP } from "../liner-notes/artist-aliases.ts";
import { buildSetlistIndex } from "../liner-notes/setlists.ts";
import { verifyClaims, hasMustFix, formatClaimIssues, type ClaimIssue, type CopyFields } from "../liner-notes/verify-claims.ts";
import type { Concert } from "../../src/types/concert.ts";
import type { LinerNotesData, LinerNotesPost } from "../../src/types/liner-notes.ts";
import type { OnThisDayData, OnThisDayPost } from "../on-this-day/types.ts";
import type { AlbumErasSlim } from "../liner-notes/analyze.ts";

const DATA_DIR = join(ROOT, "public", "data");

export interface RunOptions {
  /** Build payloads and print what would go out. No network, no ledger write. */
  dryRun: boolean;
  /** Mark the whole back catalogue as suppressed, then stop. */
  seedLedger: boolean;
  /** Delete this slug from every channel it posted to, then stop. */
  retract?: string;
  /** Replace this slug's live posts with its current copy, then stop. */
  correct?: string;
  /** Restrict the fan-out. Defaults to every implemented channel. */
  channels: Channel[];
  /** Most posts to syndicate this run. */
  limit: number;
  /**
   * Opt-in backlog drip: also ship this many archived notes. Never a default —
   * "must be an explicit mode, never an accident" (#330).
   */
  backlog: number;
  /**
   * The spaced drip: send at most one archived note, and only once the plan in
   * `drip.ts` says its time has come. This is what a scheduled run uses;
   * `backlog` is the by-hand override and ignores the spacing.
   */
  drip?: boolean;
  /** Injected in tests; defaults to the wall clock. Decides whether the drip is due. */
  now?: Date;
  /**
   * Days in California kept for an On This Day post or a scheduled video
   * (`heldDays` in reel.ts). No note goes out on one, new or from the spaced drip: a day gets
   * one post, and those have the day. A
   * by-hand `backlog` is an override and is not held back.
   */
  heldDays?: Set<string>;
  /**
   * Send one post at most, and none if something else has already gone out today. The real runs
   * set it (`index.ts`); a by-hand `backlog` is an override and does not.
   */
  oneADay?: boolean;
  /** Minutes of jitter between channels. 0 disables it (tests, dry runs). */
  jitterMinutes: number;
  /** Injected in tests. */
  ledgerPath?: string;
  /**
   * Injected in tests. Defaults to the committed switch.
   *
   * Worth injecting rather than letting tests read the real file: the switch is
   * repo-wide by design, so a genuinely paused repository would otherwise make
   * every "it posts" test fail — which is exactly what happened the first time
   * this was engaged for real.
   */
  pausePath?: string;
  adapters?: Adapter[];
  /**
   * Draw one card. Injected so the run loop is testable without a browser.
   *
   * Defaults to the real renderer. A test that stubs this is asserting the LOOP — selection,
   * the ledger, the pause switch — and a stub returning nothing exercises the drop path,
   * which is the behaviour worth pinning at that level. The drawing itself is covered by the
   * renderer's own tests and by `npm run render:card`.
   */
  renderCardFor?: (payload: SyndicationPayload) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  /**
   * The claim check (#529). Injected in tests; defaults to a real Sonnet 5
   * call. Returning a rejected promise is how a test exercises "ambiguity
   * means stop" — the run holds that one post rather than guessing.
   */
  verifyClaims?: (factSheet: string, copy: CopyFields) => Promise<ClaimIssue[]>;
  /** Injected in tests. Defaults to the committed verdict cache. */
  claimCachePath?: string;
  /**
   * Injected in tests. Defaults to reading the committed archive.
   *
   * Worth injecting rather than mocking the filesystem: the run loop's job is
   * ledger arithmetic, and a test that has to publish a real liner note first
   * to exercise "do not double-post" tests the wrong thing.
   */
  archive?: { posts: LinerNotesPost[]; sources: PayloadSources; onThisDay?: OnThisDayPost[] };
  /** YYYY-MM-DD, UTC. Injected in tests; defaults to the wall clock. */
  today?: string;
}

/**
 * How far past the first `backlog` notes the live run will look for one that
 * passes its claim check. Bounded because an unchecked note costs one Sonnet
 * call; a note already checked costs nothing (the verdict is cached).
 */
export const BACKLOG_SPARES = 3;

export const DEFAULT_OPTIONS: RunOptions = {
  dryRun: false,
  seedLedger: false,
  channels: [...IMPLEMENTED_CHANNELS],
  limit: 3,
  backlog: 0,
  jitterMinutes: 4,
};

export interface RunSummary {
  /** Set when the kill switch stopped this run before it posted anything. */
  paused?: string;
  posted: Array<{ slug: string; channel: Channel; permalink?: string }>;
  failed: Array<{ slug: string; channel: Channel; error: string }>;
  skipped: Array<{ slug: string; reason: string }>;
  seeded: number;
  retracted: Array<{ slug: string; channel: Channel }>;
}

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * Draw the card for every selected post, and drop the ones that cannot be drawn.
 *
 * 🔴 THIS IS WHERE "NEVER BARE TYPE" IS ENFORCED NOW. `buildPayload` checks that the card
 * exists, which in a real run is always false at selection time because nothing has drawn it
 * yet — so the run injects `cardExists` to defer that one check, and this re-runs it for
 * real. A post whose card fails to draw is skipped with the reason, exactly as before. The
 * guard moved; it did not go away.
 *
 * ONE BROWSER FOR THE WHOLE RUN. Launching per card is the obvious shape and costs a second
 * each; the run posts at most a handful, but `--backlog` can raise that.
 *
 * A render that throws takes only its own post down. An unreachable font or a corrupt JPEG
 * on one card is not a reason for the day's other posts to stay home, and the daily job
 * going red over one bad asset is how a schedule stops being trusted.
 */
async function renderSelected(
  candidates: SyndicationPayload[],
  summary: RunSummary,
  draw?: (payload: SyndicationPayload) => Promise<void>
): Promise<SyndicationPayload[]> {
  // BOTH STREAMS. On This Day used to composite and commit its own card, which put two
  // visual identities in one feed. It is a payload like any other now.
  const wants = candidates;
  if (!wants.length) return candidates;

  const failed = new Map<string, string>();
  let close: (() => Promise<void>) | undefined;
  let drawOne = draw;

  if (!drawOne) {
    const { renderCard, FORMATS } = await import("./render-card.ts");
    // ONE BROWSER FOR THE WHOLE RUN, opened only when there is something to draw.
    const browser = await launchBrowser();
    close = () => browser.close();
    drawOne = (payload) => renderCard(payload, browser, FORMATS["4x5"]).then(() => undefined);
  }

  try {
    for (const payload of wants) {
      try {
        /* The payload is everything the card needs, so there is nothing to look up here and
           no way for this to draw something other than what the adapters will post. */
        await drawOne(payload);
      } catch (err) {
        failed.set(payload.slug, `card could not be drawn: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    await close?.();
  }

  return candidates.filter((payload) => {
    const why = failed.get(payload.slug);
    if (why) {
      summary.skipped.push({ slug: payload.slug, reason: why });
      console.log(`   ⚠ ${payload.slug} — ${why}`);
      return false;
    }
    /* The card is on disk or it is not. Nothing after this point may assume it.
       Skipped when a renderer was INJECTED: this check exists to catch a real renderer that
       returns without writing a file, and an injected one is the caller's own business —
       policing it would make the seam untestable, which is the opposite of why it is here. */
    if (!draw) {
      const card = payload.media.find((m) => m.role === "card");
      if (card && !existsSync(join(ROOT, card.path))) {
        summary.skipped.push({ slug: payload.slug, reason: `card not rendered: ${card.path}` });
        console.log(`   ⚠ ${payload.slug} — card not rendered: ${card.path}`);
        return false;
      }
    }
    return true;
  });
}

/**
 * Verify every candidate's claims against today's data before anything is drawn
 * or posted (#529). Block and report; never rewrite at post time — a payload
 * carrying a must-fix issue is dropped, with the run log naming the sentence and
 * the evidence, exactly the way `renderSelected` reports a card that failed to draw.
 *
 * Cached on a hash of (fact sheet + copy), so an unchanged post on unchanged
 * data costs no API call — see `claim-cache.ts`. "Ambiguity means stop": a
 * verifier failure (bad API response, malformed JSON) holds that one post
 * rather than publishing it unchecked, the same posture as the kill switch.
 */
export async function verifyPayloads(
  payloads: SyndicationPayload[],
  sources: PayloadSources,
  summary: RunSummary,
  options: Pick<RunOptions, "verifyClaims" | "claimCachePath">
): Promise<SyndicationPayload[]> {
  if (!payloads.length) return payloads;

  const verify = options.verifyClaims ?? defaultVerifyClaims;
  const cachePath = options.claimCachePath ?? CLAIM_CACHE_PATH;
  const cache = loadClaimCache(cachePath);
  const kept: SyndicationPayload[] = [];

  for (const payload of payloads) {
    const factSheet = buildFactSheet(
      { artists: payload.refs.artists, venues: payload.refs.venue ? [payload.refs.venue] : [] },
      sources
    );
    const copy: CopyFields = { hook: payload.hook, caption: payload.caption, beats: payload.beats };
    const hash = hashClaimInput(factSheet, copy);

    let issues = findCached(cache, payload.slug, hash)?.issues;
    if (!issues) {
      try {
        issues = await verify(factSheet, copy);
      } catch (err) {
        const why = `claim check failed: ${(err as Error).message} — held rather than published unchecked`;
        summary.skipped.push({ slug: payload.slug, reason: why });
        console.log(`   ⚠ ${payload.slug} — ${why}`);
        continue;
      }
      recordCheck(cache, payload.slug, hash, issues);
    }

    if (issues.length) console.log(formatClaimIssues(payload.slug, issues));
    if (hasMustFix(issues)) {
      const mustFix = issues.filter((i) => i.severity === "must-fix");
      const why = `claim check: ${mustFix.map((i) => `"${i.sentence}" — ${i.evidence}`).join("; ")}`;
      summary.skipped.push({ slug: payload.slug, reason: why });
      continue;
    }
    kept.push(payload);
  }

  saveClaimCache(cache, cachePath);
  return kept;
}

function defaultVerifyClaims(factSheet: string, copy: CopyFields): Promise<ClaimIssue[]> {
  return verifyClaims(factSheet, copy, new Anthropic().messages);
}

export async function run(options: RunOptions): Promise<RunSummary> {
  const ledgerPath = options.ledgerPath ?? LEDGER_PATH;
  const ledger = loadLedger(ledgerPath);
  const summary: RunSummary = { posted: [], failed: [], skipped: [], seeded: 0, retracted: [] };

  const { posts, sources, onThisDay = [] } = options.archive ?? loadArchive();
  const requested = (options.adapters ?? [new BlueskyAdapter(), new MastodonAdapter(), new InstagramAdapter()]).filter((a) =>
    options.channels.includes(a.channel)
  );

  // The kill switch. Checked before anything reaches an adapter, and reported
  // loudly — a paused run must never be mistakable for a quiet one. "Nothing
  // to syndicate" and "posting is switched off" look identical in a log
  // otherwise, and that is exactly when someone assumes the wrong one.
  //
  // Deliberately not applied to --seed-ledger or --retract below: seeding
  // writes no posts, and retraction is the safety valve. A switch that also
  // disabled the undo would be the wrong shape.
  const pauseState = readPause(options.pausePath);

  // ── Seed ───────────────────────────────────────────────────────────────
  if (options.seedLedger) {
    const added = seed(
      ledger,
      [...posts.map((p) => p.slug), ...onThisDay.map((p) => p.slug)],
      options.channels
    );
    summary.seeded = added;
    console.log(`🌱 Seeded ${added} ledger row${added === 1 ? "" : "s"} across ${options.channels.length} channel(s).`);
    console.log(`   ${posts.length} published note${posts.length === 1 ? "" : "s"} will not fire.`);
    if (!options.dryRun) saveLedger(ledger, ledgerPath);
    return summary;
  }

  // ── Retract ────────────────────────────────────────────────────────────
  //
  // `requested`, deliberately, not the pause-filtered list below. Retraction is
  // the safety valve, and a pause that also disabled the undo would be the
  // wrong shape — you pause a channel precisely when you may need to pull
  // something off it.
  if (options.retract) {
    return retract(options.retract, ledger, requested, options, ledgerPath, summary);
  }

  // ── Paused, one channel at a time? ─────────────────────────────────────
  //
  // Dropped here rather than inside the post loop so a stopped channel never
  // reaches an adapter at all — same reasoning as the global switch, which is
  // checked before anything is constructed. A channel silently absent from the
  // fan-out would be indistinguishable from one that had nothing to post, so
  // each one says why.
  const adapters = requested.filter((a) => {
    const why = pauseState.channels[a.channel];
    if (!why) return true;
    console.log(`⛔ ${a.channel} is PAUSED — ${why}`);
    console.log(`   Resume with: npm run syndicate -- --resume --channels ${a.channel}`);
    return false;
  });
  if (requested.length && !adapters.length && !pauseState.paused) {
    console.log("   every requested channel is paused; nothing will be posted.\n");
  }

  // ── Paused? ────────────────────────────────────────────────────────────
  if (pauseState.paused) {
    summary.paused = pauseState.detail;
    console.log("⛔ SYNDICATION IS PAUSED — nothing will be posted.");
    console.log(`   ${pauseState.detail}`);
    console.log("   Resume with: npm run syndicate -- --resume\n");

    // Still say what WOULD have gone out. During a development pause that is
    // the useful half of the run, and it costs nothing.
    /* Same injection as the live path. Without it a paused run reports "card not rendered"
       for every post — which is true of the disk and false about the run, and the held list
       is the useful half of a paused run. Nothing is drawn here: a pause should cost
       nothing, and the held list is about what was QUEUED, not what renders. */
    const wouldPost = selectCandidates(posts, onThisDay, ledger, options, summary, {
      ...sources,
      cardExists: (p: string) => (p.startsWith(".renditions/") ? true : existsSync(join(ROOT, p))),
    });
    for (const p of wouldPost) console.log(`   [held] ${p.slug}`);
    if (!wouldPost.length) console.log("   (nothing was queued anyway)");
    console.log();
    return summary;
  }

  // ── Correct ────────────────────────────────────────────────────────────
  //
  // Here, after both pause checks, and not beside retraction: a correction
  // PUBLISHES, so a paused channel must not gain a post by calling it a fix.
  if (options.correct) {
    return correct(options.correct, ledger, adapters, { posts, sources, onThisDay }, options, ledgerPath, summary);
  }

  // ── Select ─────────────────────────────────────────────────────────────
  /* `cardExists` is injected TRUE for liner-notes cards because they have not been drawn
     yet — see `renderSelected`, which draws them next and re-checks for real. On This Day
     still composites its card in its own build and commits it, so its existence check is a
     genuine one and is left alone. */
  const selectionSources: PayloadSources = {
    ...sources,
    cardExists: (p: string) => (p.startsWith(".renditions/") ? true : existsSync(join(ROOT, p))),
  };
  // The drip is selected apart from the rest, with spares, and only committed to
  // after its claim check: a blocked note at the front of the backlog must not
  // stop the drip (October 2026: irvine-meadows, every day for days).
  // Select only for channels that can actually post. A channel with no credentials yet
  // (Instagram, until its account is set up) has no ledger rows for anything already posted
  // elsewhere, so counting it would make every old post look "fresh": re-picked, re-checked
  // and re-drawn every run, and crowding real candidates out of the limit. With nothing
  // configured at all (a local dry run), fall back to every requested channel.
  const live = adapters.filter((a) => a.configured()).map((a) => a.channel);
  const selectOptions = { ...options, backlog: 0, channels: live.length ? live : options.channels };
  const selected = selectCandidates(posts, onThisDay, ledger, selectOptions, summary, selectionSources);
  // The spaced drip wants one note, and never in a run that is posting something else.
  // The plan itself keeps it off a day the ledger already shows a post on.
  const now = options.now ?? new Date();
  const state = { ...dripState(ledger, now), heldDays: options.heldDays };
  const wanted = options.drip ? 1 : options.backlog;
  const dripOpen = !options.drip || !selected.length;
  const drip = dripOpen
    ? selectBacklog(posts, ledger, wanted + (wanted > 0 ? BACKLOG_SPARES : 0), summary, selectionSources)
    : [];
  if (!selected.length && !drip.length) {
    console.log("📭 Nothing to syndicate this run.");
    return summary;
  }

  // ── Verify ─────────────────────────────────────────────────────────────
  // Before drawing or posting, and covering both streams (#529).
  const verified = await verifyPayloads(selected, selectionSources, summary, options);
  let dripped = 0;
  let waiting = false;
  for (const payload of drip) {
    if (dripped >= wanted) break;
    if (options.drip) {
      // Checked before the claim check, so a note that is not due costs nothing.
      const latestShow = latestShowOf(posts.find((p) => p.slug === payload.slug)!, sources.concerts);
      const [slot] = planDrip([{ slug: payload.slug, latestShow }], state);
      if (now < slot.at) {
        console.log(`   ⏳ next backlog note: ${payload.slug}, not before ${describeSlot(slot)}`);
        waiting = true;
        break;
      }
    }
    const [ok] = await verifyPayloads([payload], selectionSources, summary, options);
    if (!ok) continue;
    unseed(ledger, ok.slug);
    console.log(`   ↩ backlog drip: ${ok.slug}`);
    verified.push(ok);
    dripped++;
  }
  if (!verified.length) {
    const refused = summary.skipped.some((s) => s.reason.startsWith("claim check"));
    console.log(
      refused
        ? "📭 Nothing left to syndicate: the claim check refused what was due."
        : waiting
          ? "📭 Nothing is due this run."
          : "📭 Nothing left to syndicate.",
    );
    return summary;
  }

  // ── Draw ───────────────────────────────────────────────────────────────
  console.log(`🎨 Drawing ${verified.length} card(s)…`);
  const candidates = await renderSelected(verified, summary, options.renderCardFor);
  if (options.oneADay) {
    // On This Day first: it expires tonight and a note does not.
    const isNote = (p: SyndicationPayload) => Number(!onThisDay.some((o) => o.slug === p.slug));
    candidates.sort((a, b) => isNote(a) - isNote(b));
  }
  if (!candidates.length) {
    console.log("📭 Nothing left to syndicate — every card failed to draw.");
    return summary;
  }

  console.log(`📤 Syndicating ${candidates.length} post(s) to ${adapters.map((a) => a.channel).join(", ")}:`);
  for (const payload of candidates) console.log(`   • ${payload.slug}`);

  // ── Fan out ────────────────────────────────────────────────────────────
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let firstChannel = true;
  // With one post a day, the first to actually go out has the day. Decided by what posted, not
  // up front, so one that keeps failing cannot stand in front of the others for good.
  let todays: string | undefined;

  for (const adapter of adapters) {
    if (!adapter.configured()) {
      console.log(`   ⏭  ${adapter.channel}: no credentials configured — skipping`);
      continue;
    }

    // Minutes of jitter between channels. Simultaneous posting across several
    // platforms reads as botlike, and a couple of platforms notice. Applied
    // between channels rather than between posts because the tell is the
    // synchronised fan-out, not the cadence within one account.
    if (!firstChannel && options.jitterMinutes > 0 && !options.dryRun) {
      const ms = jitter(options.jitterMinutes);
      console.log(`   ⏲  waiting ${Math.round(ms / 1000)}s before ${adapter.channel}`);
      await sleep(ms);
    }
    firstChannel = false;

    for (const payload of candidates) {
      if (options.oneADay && todays && payload.slug !== todays) continue;
      // Re-checked per pair, not per post: this is what makes a partial
      // fan-out resume only what failed. Bluesky succeeded and Mastodon 500ed
      // means exactly one row is missing, and only that one is retried.
      if (alreadyHandled(ledger, payload.slug, adapter.channel)) continue;

      if (options.dryRun) {
        console.log(`   [dry-run] ${adapter.channel} ← ${payload.slug}`);
        todays = payload.slug;
        continue;
      }

      try {
        const result = await adapter.post(payload);
        todays = payload.slug;
        const card = payload.media.find((m) => m.role === "card");
        recordPost(ledger, {
          slug: payload.slug,
          platform: adapter.channel,
          uri: result.uri,
          rkey: result.rkey,
          tier: card?.tier,
          source: card?.source,
        });
        // Persisted after every single post, not once at the end. A crash
        // between two channels must not lose the row for the one that
        // succeeded — that is precisely the double-post this file exists to
        // prevent.
        saveLedger(ledger, ledgerPath);
        summary.posted.push({ slug: payload.slug, channel: adapter.channel, permalink: result.permalink });
        console.log(`   ✓ ${adapter.channel} ← ${payload.slug}${result.permalink ? ` (${result.permalink})` : ""}`);
      } catch (err) {
        const message = (err as Error).message;
        summary.failed.push({ slug: payload.slug, channel: adapter.channel, error: message });
        console.error(`   ✗ ${adapter.channel} ← ${payload.slug}: ${message}`);
      }
    }
  }

  return summary;
}

// ── Selection ─────────────────────────────────────────────────────────────────

/**
 * The posts the next run would actually take, in the order it would take them.
 *
 * Exported so `syndicate:preview` can ask the real question — "what goes out next?" — rather
 * than making the operator guess a slug. A preview that runs different selection from the
 * run it previews is a preview of nothing.
 */
export function selectCandidates(
  posts: LinerNotesPost[],
  onThisDay: OnThisDayPost[],
  ledger: SyndicationLedger,
  options: RunOptions,
  summary: RunSummary,
  sources: PayloadSources
): SyndicationPayload[] {
  const payloads: SyndicationPayload[] = [];

  // Newest first — the weekly note is the point, and the drip below is what
  // reaches back into the archive.
  const fresh = posts.filter((p) =>
    options.channels.some((c) => !alreadyHandled(ledger, p.slug, c))
  );
  // With one post a day, a note that has gone nowhere comes before a retry of one that has, so
  // a channel that stays broken cannot hold up new notes.
  if (options.oneADay) {
    const started = (slug: string) => Number(ledger.entries.some((e) => e.slug === slug && e.status === "posted"));
    fresh.sort((a, b) => started(a.slug) - started(b.slug));
  }

  // A day kept for an On This Day post or a video belongs to that post, which can go out on no
  // other day. Every note waits for the next free day, including one part-way through its
  // channels: its retry would count as the day's post and the kept one would never go.
  const localDay = localTime(options.now ?? new Date()).day;
  const heldToday = options.heldDays?.has(localDay) ?? false;
  const postedToday = (slug: string) =>
    ledger.entries.some((e) => e.status === "posted" && e.postedAt && e.slug !== slug && localTime(new Date(e.postedAt)).day === localDay);

  for (const post of fresh) {
    if (payloads.length >= options.limit) break;
    if (heldToday) {
      summary.skipped.push({ slug: post.slug, reason: "today is kept for another post, and a day gets one" });
      continue;
    }
    if (options.oneADay && postedToday(post.slug)) {
      summary.skipped.push({ slug: post.slug, reason: "something else was already posted today, and a day gets one post" });
      continue;
    }
    const payload = buildPayload(post, sources);
    if (!payload.eligible) {
      summary.skipped.push({ slug: post.slug, reason: payload.ineligibleReasons.join("; ") });
      continue;
    }
    payloads.push(payload);
  }

  // On This Day, newest first. It shares the run and the limit with the liner
  // notes rather than getting a budget of its own: the point of one canonical
  // payload is that the fan-out does not care which stream a post came from.
  const freshOtd = [...onThisDay]
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .filter((p) => options.channels.some((c) => !alreadyHandled(ledger, p.slug, c)));

  // An On This Day post says "today". Once its day has passed it can only be
  // wrong, so it expires rather than waiting in the queue — three of them sat
  // there for weeks in October 2026, re-checked and re-blocked every run.
  // "Today" is the day in California, which is the day the slug is named for. The UTC
  // date runs ahead of it from 16:00 Pacific, and would expire a post filed that afternoon.
  const today = options.today ?? localTime(options.now ?? new Date()).day;
  for (const post of freshOtd) {
    if (payloads.length >= options.limit) break;
    const day = post.slug.replace(/^otd-/, "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < today) {
      summary.skipped.push({ slug: post.slug, reason: `expired — its day was ${day}` });
      continue;
    }
    // One post a day. If a note has already gone out today, this one stays unsent
    // and expires tomorrow. Its own rows do not count, so a channel that failed is
    // retried. The check is here, not in the workflow that asks for the run, because
    // runs are serialised and the ledger read here is the one the last run wrote.
    if (postedToday(post.slug)) {
      summary.skipped.push({ slug: post.slug, reason: "something else was already posted today, and a day gets one post" });
      continue;
    }
    const payload = buildOnThisDayPayload(post, sources.concerts);
    if (!payload.eligible) {
      summary.skipped.push({ slug: post.slug, reason: payload.ineligibleReasons.join("; ") });
      continue;
    }
    payloads.push(payload);
  }

  // Opt-in, rate-limited backfill. Doubles content volume for a year at zero
  // marginal cost and means a new account is not empty on day three — but only
  // ever when asked for, and only ever `backlog` at a time.
  for (const payload of selectBacklog(posts, ledger, options.backlog, summary, sources)) {
    console.log(`   ↩ backlog drip: ${payload.slug}`);
    payloads.push(payload);
  }

  for (const entry of summary.skipped) {
    console.log(`   ⏭  ${entry.slug}: ${entry.reason}`);
  }

  return payloads;
}

/**
 * Up to `max` eligible archived notes, oldest first. Does not touch the ledger:
 * the caller un-seeds only the notes it actually commits to posting.
 */
export function selectBacklog(
  posts: LinerNotesPost[],
  ledger: SyndicationLedger,
  max: number,
  summary: RunSummary,
  sources: PayloadSources
): SyndicationPayload[] {
  if (max <= 0) return [];
  const oldestFirst = [...posts].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  const out: SyndicationPayload[] = [];
  for (const slug of backlogSlugs(ledger, oldestFirst.map((p) => p.slug))) {
    if (out.length >= max) break;
    const post = posts.find((p) => p.slug === slug);
    if (!post) continue;
    const payload = buildPayload(post, sources);
    if (!payload.eligible) {
      summary.skipped.push({ slug, reason: `backlog: ${payload.ineligibleReasons.join("; ")}` });
      continue;
    }
    out.push(payload);
  }
  return out;
}

// ── Retraction ────────────────────────────────────────────────────────────────

/**
 * Fully automatic and no-way-to-undo are different decisions, and only the
 * first was chosen. This is the second one.
 */
async function retract(
  slug: string,
  ledger: SyndicationLedger,
  adapters: Adapter[],
  options: RunOptions,
  ledgerPath: string,
  summary: RunSummary
): Promise<RunSummary> {
  const live = livePlatforms(ledger, slug);
  if (!live.length) {
    console.log(`🔍 ${slug} is not live on any channel — nothing to retract.`);
    return summary;
  }

  console.log(`🗑  Retracting ${slug} from ${live.map((e) => e.platform).join(", ")}`);

  for (const entry of live) {
    const adapter = adapters.find((a) => a.channel === entry.platform);
    if (!adapter) {
      console.warn(`   ⚠️  no adapter for ${entry.platform} — ${slug} stays live there`);
      continue;
    }
    if (options.dryRun) {
      console.log(`   [dry-run] would delete ${entry.uri} from ${entry.platform}`);
      continue;
    }
    try {
      await adapter.retract(entry);
      recordRetraction(ledger, slug, entry.platform);
      // Written per channel, same reasoning as the post loop: a failure on the
      // second channel must not lose the record that the first was deleted.
      saveLedger(ledger, ledgerPath);
      summary.retracted.push({ slug, channel: entry.platform });
      console.log(`   ✓ deleted from ${entry.platform}`);
    } catch (err) {
      const message = (err as Error).message;
      summary.failed.push({ slug, channel: entry.platform, error: message });
      console.error(`   ✗ ${entry.platform}: ${message}`);
    }
  }

  return summary;
}

// ── Correction ────────────────────────────────────────────────────────────────

/**
 * Replace a slug's live posts with its current, corrected copy.
 *
 * 🔴 RETRACTION WAS THE ONLY UNDO, AND IT IS THE WRONG SHAPE FOR A POST THAT IS
 * WRONG RATHER THAN UNWANTED. "My West Coast Chapter" went out telling strangers "I
 * never left California once". The note behind it was fixable from the data, and the
 * ledger — any row blocks, by design — would never have let the fixed version post.
 * Neither channel can edit a post's card, so a correction is a delete and a fresh post.
 *
 * ORDER IS THE SAFETY. The payload is built and its card drawn BEFORE anything is
 * deleted: an ineligible or undrawable correction leaves the old post standing rather
 * than leaving nothing. If the delete lands and the repost fails, the row is marked
 * `pendingCorrection` — still blocking every normal run — and running `--correct`
 * again posts without deleting a second time.
 *
 * Dispatched after the pause checks, unlike retraction: a correction publishes.
 */
async function correct(
  slug: string,
  ledger: SyndicationLedger,
  adapters: Adapter[],
  archive: { posts: LinerNotesPost[]; sources: PayloadSources; onThisDay: OnThisDayPost[] },
  options: RunOptions,
  ledgerPath: string,
  summary: RunSummary
): Promise<RunSummary> {
  const rows = ledger.entries.filter(
    (e) =>
      e.slug === slug &&
      adapters.some((a) => a.channel === e.platform) &&
      ((e.status === "posted" && e.uri) || (e.status === "retracted" && e.pendingCorrection))
  );
  if (!rows.length) {
    console.log(`🔍 ${slug} is not live on any requested channel — nothing to correct.`);
    return summary;
  }

  const note = archive.posts.find((p) => p.slug === slug);
  const anniversary = note ? undefined : archive.onThisDay.find((p) => p.slug === slug);
  if (!note && !anniversary) {
    summary.skipped.push({ slug, reason: "correct: no post with this slug in the archive" });
    console.error(`✗ ${slug} is in neither liner-notes.json nor on-this-day.json — nothing to post in its place.`);
    return summary;
  }

  // Same injection as a normal run: the card is drawn below, not assumed.
  const sources: PayloadSources = {
    ...archive.sources,
    cardExists: (p: string) => (p.startsWith(".renditions/") ? true : existsSync(join(ROOT, p))),
  };
  const payload = note ? buildPayload(note, sources) : buildOnThisDayPayload(anniversary!, sources.concerts);
  if (!payload.eligible) {
    const why = payload.ineligibleReasons.join("; ");
    summary.skipped.push({ slug, reason: `correct: ${why}` });
    console.error(`✗ ${slug}: the corrected post is not eligible, so the live one stays up — ${why}`);
    return summary;
  }

  // The corrected copy is exactly what a fresh post would be checked against —
  // a correction that trades one false claim for another must not publish either (#529).
  const [checked] = await verifyPayloads([payload], sources, summary, options);
  if (!checked) {
    console.error(`✗ ${slug}: the corrected copy failed its claim check, so the live post stays up.`);
    return summary;
  }

  const [drawn] = await renderSelected([payload], summary, options.renderCardFor);
  if (!drawn) {
    console.error(`✗ ${slug}: the corrected card could not be drawn, so the live post stays up.`);
    return summary;
  }

  console.log(`✏️  Correcting ${slug} on ${rows.map((r) => r.platform).join(", ")}`);
  for (const row of rows) {
    const adapter = adapters.find((a) => a.channel === row.platform)!;
    if (!adapter.configured()) {
      console.log(`   ⏭  ${adapter.channel}: no credentials configured — left as it is`);
      continue;
    }
    if (options.dryRun) {
      console.log(`   [dry-run] would replace ${row.uri} on ${row.platform}`);
      continue;
    }
    try {
      if (row.status === "posted") {
        await adapter.retract(row);
        recordPendingCorrection(ledger, slug, row.platform);
        saveLedger(ledger, ledgerPath);
      }
      const result = await adapter.post(drawn);
      const card = drawn.media.find((m) => m.role === "card");
      recordCorrection(ledger, {
        slug,
        platform: row.platform,
        uri: result.uri,
        rkey: result.rkey,
        tier: card?.tier,
        source: card?.source,
      });
      saveLedger(ledger, ledgerPath);
      summary.posted.push({ slug, channel: row.platform, permalink: result.permalink });
      console.log(`   ✓ ${row.platform} ← ${slug}${result.permalink ? ` (${result.permalink})` : ""}`);
    } catch (err) {
      const message = (err as Error).message;
      summary.failed.push({ slug, channel: row.platform, error: message });
      console.error(`   ✗ ${row.platform}: ${message}`);
    }
  }

  return summary;
}

// ── Data loading ──────────────────────────────────────────────────────────────

export function loadArchive(): {
  posts: LinerNotesPost[];
  sources: PayloadSources;
  onThisDay: OnThisDayPost[];
} {
  const linerNotesPath = join(DATA_DIR, "liner-notes.json");
  if (!existsSync(linerNotesPath)) {
    throw new Error("public/data/liner-notes.json missing — run the liner notes pipeline first");
  }
  const data = JSON.parse(readFileSync(linerNotesPath, "utf8")) as LinerNotesData;
  const concerts = (JSON.parse(readFileSync(join(DATA_DIR, "concerts.json"), "utf8")) as { concerts: Concert[] }).concerts;

  // Absent until the first On This Day run, which is a normal first-run state
  // and not an error — the stream simply has nothing to syndicate yet.
  const otdPath = join(DATA_DIR, "on-this-day.json");
  const onThisDay = existsSync(otdPath)
    ? (JSON.parse(readFileSync(otdPath, "utf8")) as OnThisDayData).posts
    : [];

  // Optional richer sources for the claim-check gate (#529). Absent is a
  // supported state, same as everywhere else these are read.
  const aliasesPath = join(ROOT, "data", "artist-aliases.json");
  const aliases = existsSync(aliasesPath) ? buildAliasMap(JSON.parse(readFileSync(aliasesPath, "utf8"))) : EMPTY_ALIAS_MAP;
  const ownerFactsPath = join(ROOT, "data", "owner-facts.json");
  const ownerFacts = existsSync(ownerFactsPath) ? loadOwnerFacts(JSON.parse(readFileSync(ownerFactsPath, "utf8"))) : undefined;
  const albumErasPath = join(DATA_DIR, "album-eras.json");
  const albumEras: AlbumErasSlim | undefined = existsSync(albumErasPath)
    ? JSON.parse(readFileSync(albumErasPath, "utf8"))
    : undefined;
  const setlistsPath = join(DATA_DIR, "setlists-cache.json");
  const setlists = existsSync(setlistsPath)
    ? buildSetlistIndex(JSON.parse(readFileSync(setlistsPath, "utf8")))
    : undefined;

  return {
    posts: data.posts,
    onThisDay,
    sources: {
      concerts,
      artistsMetadata: JSON.parse(readFileSync(join(DATA_DIR, "artists-metadata.json"), "utf8")),
      venuesMetadata: JSON.parse(readFileSync(join(DATA_DIR, "venues-metadata.json"), "utf8")),
      aliases,
      ownerFacts,
      albumEras,
      setlists,
    },
  };
}

/**
 * Uniform jitter across the whole window rather than a fixed delay, because a
 * fixed delay is itself a signature — "always 240 seconds apart" is as
 * recognisable a pattern as posting simultaneously.
 */
function jitter(minutes: number): number {
  return Math.round(Math.random() * minutes * 60_000);
}
