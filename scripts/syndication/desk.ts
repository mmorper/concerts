/**
 * What is waiting to post, what is waiting on the owner, and what just went out.
 *
 * The weekly email needs three answers the health file does not hold: which
 * notes are queued and when each is planned, which drafts the owner has not
 * approved yet, and which notes actually reached a channel this week. A note
 * now leaves days or weeks after it is published on the site, so the site's
 * own dates cannot answer the last one.
 *
 * Written to `public/data/posting-desk.json` by the syndicate job, next to the
 * health file and for the same reason: the dashboard Worker reads the archive's
 * files over HTTPS with no token. It carries the HEADLINES of drafts the owner
 * has not approved yet, on his decision (2026-12-06), and never their text. A
 * draft that failed its checks is listed without its headline: the name check
 * covers headlines, so a failed one may hold what must not be public.
 *
 * THE QUEUE IS THE PLAN FOR THE WHOLE BACKLOG. The live run plans only the note
 * at the front (run.ts), so when that note is waiting on a show still to come,
 * nothing behind it leaves either, while the plan here lets the next note go
 * first. The two agree whenever no queued note has a show ahead of it (#788).
 */

import type { LinerNotesPost } from "../../src/types/liner-notes.ts";
import { DRIP_ZONE, dripState, localTime, planDrip } from "./drip.ts";
import { backlogSlugs, REEL_PREFIX } from "./ledger.ts";
import type { SyndicationLedger } from "./types.ts";

/** How far back "what went out" reaches. The weekly email uses seven of these days. */
export const RECENT_DAYS = 14;

export interface DeskQueueItem {
  slug: string;
  headline: string;
  /** The planned day, YYYY-MM-DD in `zone`. A plan, not a promise: a later post can move it. */
  day: string;
}

export interface DeskWaitingItem {
  /** A note to read, a note's social post to read, or an On This Day post to read. */
  kind: "note" | "social" | "on-this-day";
  /** A headline, or for On This Day the day it is for (YYYY-MM-DD). */
  label: string;
}

export interface DeskPostedItem {
  slug: string;
  headline: string;
  /** When the first channel accepted it. */
  at: string;
  channels: string[];
}

export interface DeskChannel {
  channel: string;
  paused: boolean;
  /** False when the run has no credentials for it, so it posts nothing there. */
  configured: boolean;
}

/** One post reaching one channel: a liner note, an On This Day post (slug `otd-…`) or a Reel (`reel-…`). */
export interface DeskDelivery {
  slug: string;
  channel: string;
  /** When that channel accepted it. */
  at: string;
}

export interface PostingDesk {
  version: 1;
  generatedAt: string;
  zone: string;
  /** Notes cleared to post, in the order and on the days the spaced drip plans. */
  queue: DeskQueueItem[];
  /** Notes on the site that have never been posted and cannot be yet: held, or failing the imagery rules. */
  heldOnSite: number;
  /** Drafts the owner has not approved. */
  waiting: DeskWaitingItem[];
  /** Days with an approved On This Day post that has not been published yet. */
  onThisDayReady: string[];
  /** Liner notes that reached a channel in the last `RECENT_DAYS` days, oldest first. */
  posted: DeskPostedItem[];
  /**
   * Every post, liner note or On This Day, that reached a channel in the last
   * `RECENT_DAYS` days: one row per post per channel, oldest first. The weekly
   * email's per-channel breakdown reads it.
   */
  deliveries: DeskDelivery[];
  /**
   * The channels the scheduled run posts to, whether each is paused right now
   * (by its own switch or the global one), and whether it has credentials (the
   * run skips one that has none). A queued note goes to every channel that is
   * set up and not paused. The weekly email's per-channel "up next" reads it.
   */
  channels: DeskChannel[];
}

/** The fields of a draft file this reads. Note drafts and social drafts share them. */
export interface DraftLite {
  id: string;
  kind?: string;
  headline?: string;
  status?: string;
  approvedOn?: string;
  /** Whether the draft passed its automated checks. */
  passed?: boolean;
}

/** What stands in for a headline that has not passed its checks, or is missing. */
export const UNCHECKED_NOTE = "a draft that did not pass its checks";
export const UNNAMED_NOTE = "a note not yet on the site";

export function deriveDesk(input: {
  posts: LinerNotesPost[];
  ledger: SyndicationLedger;
  /** Whether a note may post: no hold, and its picture passes. */
  eligible: (post: LinerNotesPost) => boolean;
  /** The latest show a note is about. The drip will not send a note before it. */
  latestShow: (post: LinerNotesPost) => string | undefined;
  noteDrafts: DraftLite[];
  socialDrafts: DraftLite[];
  /** On This Day slugs already published. */
  publishedOnThisDay: string[];
  /** Days kept for an On This Day post. The plan puts no note on one. */
  heldDays?: Set<string>;
  /** The scheduled run's channels and whether each is paused. Defaults to none. */
  channels?: DeskChannel[];
  now: Date;
}): PostingDesk {
  const { posts, ledger, now } = input;
  const bySlug = new Map(posts.map((p) => [p.slug, p]));
  const today = localTime(now).day;

  // ── The queue ──────────────────────────────────────────────────────────
  const oldestFirst = [...posts].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  const seeded = backlogSlugs(ledger, oldestFirst.map((p) => p.slug)).map((slug) => bySlug.get(slug)!);
  const ready = seeded.filter(input.eligible);
  // Never sent anywhere and not cleared to be: no rows at all, or seeded rows only.
  const everSent = new Set(ledger.entries.filter((e) => e.status !== "seeded").map((e) => e.slug));
  const heldOnSite = posts.filter((p) => !everSent.has(p.slug) && !input.eligible(p)).length;
  const plan = planDrip(
    ready.map((p) => ({ slug: p.slug, latestShow: input.latestShow(p) })),
    { ...dripState(ledger, now), heldDays: input.heldDays },
  );
  const queue = plan.map((slot) => ({ slug: slot.slug, headline: bySlug.get(slot.slug)!.headline, day: slot.day }));

  // ── Waiting on the owner ───────────────────────────────────────────────
  const waiting: DeskWaitingItem[] = [];
  // A headline is safe to show once its draft has passed its checks, or the note is on the site.
  const noteHeadline = new Map<string, string>();
  for (const d of input.noteDrafts) if (d.headline && d.passed === true) noteHeadline.set(d.id, d.headline);
  for (const p of posts) if (p.id.startsWith("story-")) noteHeadline.set(p.id.slice("story-".length), p.headline);

  for (const d of input.noteDrafts) {
    if (d.approvedOn || d.status === "published") continue;
    waiting.push({ kind: "note", label: d.passed === true && d.headline ? d.headline : UNCHECKED_NOTE });
  }
  const published = new Set(input.publishedOnThisDay);
  const onThisDayReady: string[] = [];
  for (const d of input.socialDrafts) {
    if (d.kind === "on-this-day") {
      const day = d.id.replace(/^otd-/, "");
      // A day that has passed can no longer be posted, approved or not.
      if (day < today || published.has(d.id)) continue;
      if (d.approvedOn) onThisDayReady.push(day);
      else waiting.push({ kind: "on-this-day", label: day });
      continue;
    }
    if (d.approvedOn) continue;
    const id = d.id.replace(/^note-/, "");
    waiting.push({ kind: "social", label: noteHeadline.get(id) ?? UNNAMED_NOTE });
  }

  // ── What went out ──────────────────────────────────────────────────────
  const since = now.getTime() - RECENT_DAYS * 86_400_000;
  const went = new Map<string, DeskPostedItem>();
  const deliveries: DeskDelivery[] = [];
  for (const e of ledger.entries) {
    if (e.status !== "posted" || !e.postedAt) continue;
    if (Date.parse(e.postedAt) < since) continue;
    deliveries.push({ slug: e.slug, channel: e.platform, at: e.postedAt });
    if (e.slug.startsWith("otd-") || e.slug.startsWith(REEL_PREFIX)) continue;
    const item = went.get(e.slug) ?? { slug: e.slug, headline: bySlug.get(e.slug)?.headline ?? e.slug, at: e.postedAt, channels: [] };
    if (e.postedAt < item.at) item.at = e.postedAt;
    if (!item.channels.includes(e.platform)) item.channels.push(e.platform);
    went.set(e.slug, item);
  }

  return {
    version: 1,
    generatedAt: now.toISOString(),
    zone: DRIP_ZONE,
    queue,
    heldOnSite,
    waiting,
    onThisDayReady: onThisDayReady.sort(),
    posted: [...went.values()].sort((a, b) => a.at.localeCompare(b.at)),
    deliveries: deliveries.sort((a, b) => a.at.localeCompare(b.at) || a.channel.localeCompare(b.channel)),
    channels: input.channels ?? [],
  };
}
