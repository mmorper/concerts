/**
 * The weekly report: Mondays at 16:00 UTC, to the owner only.
 * Spec: docs/specs/implemented/global-owner-email.md ("The weekly report").
 *
 * It covers the week that just ended (Monday to Sunday, UTC days) and looks 7 days ahead. It is
 * always sent, even on a quiet week: the email arriving is itself the sign that the system is up.
 *
 * Plain text, short lines. A section with nothing in it is left out. A source that fails says so in
 * one line, and the rest still sends.
 *
 * The pure helpers below are unit-tested (weekly.test.ts). `runWeekly` is the I/O seam.
 */

import { DASHBOARD_URL, oneLine, sendOwnerEmail } from "./alert-email.js";
import { ALERT_SOURCES, shortDay, type OpenFinding } from "./alerts.js";
import { probeListener, type ListenerProbe } from "./watchdog.js";
import {
  aeSql,
  assembleTopics,
  gaAccessToken,
  gaBatch,
  gaConfigured,
  gaScalarByRange,
  gaTopN,
  numOf,
  topTopics,
  type Env,
  type GaReport,
  type GaServiceAccount,
} from "./index.js";

/**
 * The Monday cron in wrangler.toml. `scheduled()` branches on it, so the two must match exactly.
 * MON, not 1: Cloudflare counts weekdays 1 = Sunday to 7 = Saturday.
 */
export const WEEKLY_CRON = "0 16 * * MON";

const DAY_MS = 86_400_000;

/**
 * A spike is a day at 3× the median of the 28 days before it AND at least 50 visits (sessions).
 *
 * The floor was settled 2026-12-03 from 193 days of GA history in `dashboard:history:*`. The site
 * is quiet: the median day is 2 visits, and about 15 since November. At that size 3× alone means
 * little (6 visits clears it), so the floor does the real work. At 50, four days in six months
 * fire: 1 Nov (55), 5 Nov (69), 8 Nov (757) and 28 Nov (195). Each one is a day a person would
 * call a spike. At 25 another five fire, all ordinary days now (25 to 41 visits). No week had more
 * than two, which is the most the report lists.
 */
export const SPIKE_RATIO = 3;
export const SPIKE_FLOOR = 50;
export const MAX_SPIKES = 2;
/** How many days before a day make its "normal". */
export const BASELINE_DAYS = 28;

/** Top lists: at most 3 items, each seen at least 3 times. */
export const TOP_N = 3;
export const TOP_MIN = 3;

/** Asked questions: each list shows at most 5, most-asked first. */
export const ASK_MAX = 5;

/** Syndication channels, as GA sees them: the syndicator tags links with utm_source=<channel>. */
const SOCIAL: Record<string, string> = { bluesky: "Bluesky", mastodon: "Mastodon", instagram: "Instagram", x: "X" };

const SOURCE_LABEL: Record<string, string> = {
  syndication: "Syndication",
  "liner-notes": "Liner notes",
  watchdog: "Daily check",
};

// ──────────────────────────── dates ─────────────────────────────

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** "30 Nov", in UTC. */
export function dayMonth(iso: string): string {
  return new Date(dayMs(iso.slice(0, 10))).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** "Mon", in UTC. */
export function weekday(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
}

export interface Week {
  /** The 7 UTC days just ended, oldest first: today − 7 … today − 1. On the Monday cron, Mon to Sun. */
  dates: string[];
  /** The 7 days before those. */
  prevDates: string[];
  /** Today 00:00 UTC, the end of the window (exclusive). */
  endMs: number;
}

export function weekOf(nowMs: number): Week {
  const today = dayMs(isoDay(nowMs));
  const span = (from: number, n: number) => Array.from({ length: n }, (_, i) => isoDay(today - (from - i) * DAY_MS));
  return { dates: span(7, 7), prevDates: span(14, 7), endMs: today };
}

// ──────────────────────────── coming up ─────────────────────────────

export interface ConcertLite {
  date?: string;
  headliner?: string;
  venue?: string;
}
export interface MediaAssetLite {
  date?: string;
  kind?: string;
  source?: string;
}
export interface UpcomingShow {
  /** The calendar day it falls on this year (ISO). */
  onDay: string;
  /** The original show date (ISO). */
  showDate: string;
  headliner: string;
  venue: string;
  /** Personal photos and videos for that show date. null when the media index didn't load. */
  photos: number | null;
  videos: number | null;
}

/**
 * Concerts whose month and day fall in the next 7 days (tomorrow to a week out). The counts are the
 * owner's own photos and videos for that date. This only names the shows. An On This Day post goes
 * out for a day only when the owner has approved one (see `PostingDesk.onThisDayReady`).
 */
export function comingUp(concerts: ConcertLite[], assets: MediaAssetLite[] | null, nowMs: number): UpcomingShow[] {
  const today = dayMs(isoDay(nowMs));
  const ahead = new Map<string, string>(); // "MM-DD" → this year's ISO date
  for (let i = 1; i <= 7; i++) {
    const d = isoDay(today + i * DAY_MS);
    ahead.set(d.slice(5), d);
  }
  const photos = new Map<string, number>();
  const videos = new Map<string, number>();
  for (const a of assets ?? []) {
    if (a.source !== "personal" || !a.date) continue;
    const m = a.kind === "video" ? videos : photos;
    m.set(a.date, (m.get(a.date) ?? 0) + 1);
  }
  const out: UpcomingShow[] = [];
  for (const c of concerts) {
    if (!c.date || !c.headliner) continue;
    const onDay = ahead.get(c.date.slice(5));
    if (!onDay) continue;
    out.push({
      onDay,
      showDate: c.date,
      headliner: c.headliner,
      venue: c.venue ?? "",
      photos: assets ? (photos.get(c.date) ?? 0) : null,
      videos: assets ? (videos.get(c.date) ?? 0) : null,
    });
  }
  return out.sort((a, b) => a.onDay.localeCompare(b.onDay) || a.showDate.localeCompare(b.showDate));
}

// ──────────────────────────── what people asked ─────────────────────────────

export interface AskRow {
  day: string;
  q: string;
  outcome: string;
  kind: string;
  n: number;
}
export interface AskedSummary {
  thisWeek: number;
  lastWeek: number;
  top: Array<{ term: string; n: number }>;
  unanswered: Array<{ term: string; n: number }>;
}

/**
 * Questions this week and last, the week's questions (most-asked first), and the ones Ask couldn't
 * answer. A few questions a week is normal, so a question asked once is still listed.
 * "Couldn't answer" is the dashboard's own gap and wishlist logic (`assembleTopics`), over 7 days.
 */
export function askedSummary(rows: AskRow[], archiveNames: string[], week: Week): AskedSummary {
  const cur = new Set(week.dates);
  const prev = new Set(week.prevDates);
  const thisRows = rows.filter((r) => cur.has(r.day));
  const sum = (rs: AskRow[]) => rs.reduce((t, r) => t + r.n, 0);
  const t = assembleTopics(thisRows, archiveNames, week.endMs);
  return {
    thisWeek: sum(thisRows),
    lastWeek: sum(rows.filter((r) => prev.has(r.day))),
    top: topTopics(thisRows, ASK_MAX),
    unanswered: [...t.contentGaps, ...t.wishlist].sort((a, b) => b.n - a.n).slice(0, ASK_MAX),
  };
}

// ──────────────────────────── what went out ─────────────────────────────

export interface WentOutItem {
  kind: "Liner note" | "On This Day" | "Reel";
  label: string;
  at: string;
}

/**
 * What reached the channels in the week.
 *
 * A liner note leaves through the spaced queue, days or weeks after the date it carries on the site,
 * so its day comes from the posting desk (when a channel first accepted it). Without the desk it
 * falls back to the site's own date, which misses every queued note. On This Day is published on its
 * day, so its `publishedAt` is already the day it went out.
 */
export function wentOut(
  liner: Array<{ headline?: string; publishedAt?: string }>,
  otd: Array<{ artist?: string; showDate?: string; publishedAt?: string }>,
  week: Week,
  desk: PostingDesk | null = null,
): WentOutItem[] {
  const start = dayMs(week.dates[0]);
  const inWeek = (at?: string) => {
    const t = at ? Date.parse(at) : NaN;
    return t >= start && t < week.endMs;
  };
  const out: WentOutItem[] = [];
  if (desk) {
    for (const p of desk.posted) if (inWeek(p.at)) out.push({ kind: "Liner note", label: p.headline, at: p.at });
  } else {
    for (const p of liner) {
      if (p.headline && inWeek(p.publishedAt)) out.push({ kind: "Liner note", label: p.headline, at: p.publishedAt! });
    }
  }
  for (const p of otd) {
    if (p.artist && inWeek(p.publishedAt)) {
      const year = p.showDate?.slice(0, 4);
      out.push({ kind: "On This Day", label: year ? `${p.artist}, ${year}` : p.artist, at: p.publishedAt! });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export interface ChannelPosts {
  /** The channel's display name: "Bluesky". */
  channel: string;
  /** What reached it in the week, oldest first. Empty: it posted in the last two weeks, not this one. */
  items: WentOutItem[];
}

/**
 * What reached each channel in the week, from the desk's per-channel rows. A channel is listed when
 * it took a post in the last two weeks, so one that went quiet this week shows as quiet rather than
 * vanishing. null when the desk has no per-channel rows (it didn't load, or predates them).
 *
 * A liner note is named by its headline on the desk; an On This Day post by its artist and year from
 * on-this-day.json, falling back to the day it was for when that file didn't load.
 */
export function byChannel(
  desk: PostingDesk | null,
  otd: Array<{ slug?: string; artist?: string; showDate?: string }> | null,
  week: Week,
): ChannelPosts[] | null {
  if (!desk?.deliveries) return null;
  const start = dayMs(week.dates[0]);
  const headline = new Map(desk.posted.filter((p) => p.slug).map((p) => [p.slug!, p.headline]));
  const otdBySlug = new Map((otd ?? []).filter((p) => p.slug).map((p) => [p.slug!, p]));
  const label = (slug: string): Pick<WentOutItem, "kind" | "label"> => {
    if (slug.startsWith("reel-")) return { kind: "Reel", label: slug.slice(5).replace(/-/g, " ") };
    if (!slug.startsWith("otd-")) return { kind: "Liner note", label: headline.get(slug) ?? slug };
    const p = otdBySlug.get(slug);
    const year = p?.showDate?.slice(0, 4);
    if (p?.artist) return { kind: "On This Day", label: year ? `${p.artist}, ${year}` : p.artist };
    return { kind: "On This Day", label: `for ${shortDay(slug.slice(4))}` };
  };
  const channels = new Map<string, WentOutItem[]>();
  for (const d of desk.deliveries) {
    const items = channels.get(d.channel) ?? [];
    channels.set(d.channel, items);
    const t = Date.parse(d.at);
    if (t >= start && t < week.endMs) items.push({ ...label(d.slug), at: d.at });
  }
  return [...channels]
    .map(([ch, items]) => ({ channel: SOCIAL[ch] ?? ch, items: items.sort((a, b) => a.at.localeCompare(b.at)) }))
    .sort((a, b) => a.channel.localeCompare(b.channel));
}

export interface UpNextItem {
  /** The planned day, YYYY-MM-DD. */
  day: string;
  kind: WentOutItem["kind"];
  label: string;
}

export interface ChannelPlan {
  channel: string;
  paused: boolean;
  /** False: the run has no credentials for it, so nothing goes to it. */
  configured: boolean;
  /** Empty for a paused or unconfigured channel: nothing goes to it. */
  items: UpNextItem[];
}

/** How many days ahead "up next" looks, today included. */
export const UP_NEXT_DAYS = 7;

/**
 * What each channel is planned to get in the coming week: the queued liner notes on their planned
 * days, and the days with an approved On This Day post. A note goes to every channel that isn't
 * paused and has credentials, so the lists match unless one doesn't. The plain On This Day post isn't planned ahead (it goes
 * out on a day that qualifies), so it isn't listed.
 *
 * null when the desk is missing, predates the channel list, or is stale (its planned days can't be
 * trusted then).
 */
export function upNextByChannel(desk: PostingDesk | null, shows: UpcomingShow[] | null, nowMs: number): ChannelPlan[] | null {
  if (!desk?.channels?.length) return null;
  const written = desk.generatedAt ? Date.parse(desk.generatedAt) : NaN;
  if (!(nowMs - written <= DESK_STALE_MS)) return null;
  const today = dayMs(isoDay(nowMs));
  const days = new Set(Array.from({ length: UP_NEXT_DAYS }, (_, i) => isoDay(today + i * DAY_MS)));
  const items: UpNextItem[] = [
    ...desk.queue.filter((q) => days.has(q.day)).map((q) => ({ day: q.day, kind: "Liner note" as const, label: q.headline })),
    ...desk.onThisDayReady.filter((d) => days.has(d)).map((d) => {
      const show = shows?.find((s) => s.onDay === d);
      return { day: d, kind: "On This Day" as const, label: show ? `${show.headliner}, ${show.showDate.slice(0, 4)}` : "your approved post" };
    }),
  ].sort((a, b) => a.day.localeCompare(b.day));
  return desk.channels
    .map((c) => {
      const configured = c.configured !== false;
      return { channel: SOCIAL[c.channel] ?? c.channel, paused: c.paused, configured, items: c.paused || !configured ? [] : items };
    })
    .sort((a, b) => a.channel.localeCompare(b.channel));
}

// ──────────────────────────── the posting desk ─────────────────────────────

/** `public/data/posting-desk.json`, written by the syndicate job (scripts/syndication/desk.ts). */
export interface PostingDesk {
  /** When the syndicate job last wrote the file. It is not rewritten while posting is paused. */
  generatedAt?: string;
  /** Notes cleared to post, in order, each with its planned day (Pacific). */
  queue: Array<{ headline: string; day: string }>;
  /** Notes on the site that have never been posted and are not cleared to be. */
  heldOnSite: number;
  /** Drafts the owner hasn't approved. For On This Day the label is the day (ISO). */
  waiting: Array<{ kind: "note" | "social" | "on-this-day"; label: string }>;
  /** Days with an approved On This Day post not yet published. */
  onThisDayReady: string[];
  /** Liner notes that reached a channel in the last two weeks. */
  posted: Array<{ slug?: string; headline: string; at: string }>;
  /**
   * Every post (liner note or On This Day) that reached a channel in the last two weeks, one row per
   * post per channel. Absent from a file written before the syndicate job began writing it.
   */
  deliveries?: Array<{ slug: string; channel: string; at: string }>;
  /**
   * The channels the scheduled run posts to, whether each is paused, and whether it has credentials
   * (absent from a file written before that was added: read as set up). Absent from an older file.
   */
  channels?: Array<{ channel: string; paused: boolean; configured?: boolean }>;
}

/** The fields the email reads, with a missing list read as empty. Anything else is not a desk. */
export function readDesk(raw: unknown): PostingDesk | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Partial<PostingDesk>;
  if (!Array.isArray(d.queue)) return null;
  return {
    generatedAt: typeof d.generatedAt === "string" ? d.generatedAt : undefined,
    queue: d.queue,
    heldOnSite: typeof d.heldOnSite === "number" ? d.heldOnSite : 0,
    waiting: Array.isArray(d.waiting) ? d.waiting : [],
    onThisDayReady: Array.isArray(d.onThisDayReady) ? d.onThisDayReady : [],
    posted: Array.isArray(d.posted) ? d.posted : [],
    deliveries: Array.isArray(d.deliveries) ? d.deliveries : undefined,
    channels: Array.isArray(d.channels) ? d.channels : undefined,
  };
}

const WAITING_LABEL = { note: "Note to read", social: "Social post to read, for", "on-this-day": "On This Day post to read, for" } as const;

function waitingLines(desk: PostingDesk | null): string[] {
  if (desk === null || desk.waiting.length === 0) return [];
  return [
    "WAITING ON YOU",
    ...desk.waiting.map((w) => `- ${WAITING_LABEL[w.kind]}${w.kind === "note" ? ":" : ""} ${w.kind === "on-this-day" ? shortDay(w.label) : oneLine(w.label)}`),
    "Nothing here goes out until you approve it.",
  ];
}

/** How many queued notes the email names before it counts the rest. */
const QUEUE_SHOWN = 4;

/** A desk older than this was not rewritten by the daily run: posting is paused, or the job is down. */
const DESK_STALE_MS = 2 * DAY_MS;

function queueLines(desk: PostingDesk | null, nowMs: number): string[] {
  if (desk === null) return ["IN THE QUEUE", "- The queue didn't load this week."];
  const held = desk.heldOnSite
    ? [`${plural(desk.heldOnSite, "note")} on the site ${desk.heldOnSite === 1 ? "is" : "are"} held from posting.`]
    : [];
  const written = desk.generatedAt ? Date.parse(desk.generatedAt) : NaN;
  if (nowMs - written > DESK_STALE_MS) {
    // The planned days were worked out then, and some may have passed with nothing sent.
    return [
      `IN THE QUEUE  (as of ${shortDay(desk.generatedAt!)})`,
      `- ${plural(desk.queue.length, "note")} waiting. The planned days are out of date, so they aren't listed.`,
      "Posting may be paused: the queue hasn't been updated since then.",
      ...held,
    ];
  }
  if (desk.queue.length === 0) return ["IN THE QUEUE", "- Nothing is waiting to post.", ...held];
  const shown = desk.queue.slice(0, QUEUE_SHOWN);
  const rest = desk.queue.length - shown.length;
  const last = desk.queue[desk.queue.length - 1];
  return [
    `IN THE QUEUE  (${plural(desk.queue.length, "note")})`,
    ...shown.map((q) => `- ${shortDay(q.day)}: ${oneLine(q.headline)}`),
    ...(rest > 0 ? [`- and ${rest} more. The last is planned for ${shortDay(last.day)}.`] : []),
    "Planned days can move when something else posts.",
    ...held,
  ];
}

/** Under this many days from the week's end to the last planned post, the email asks for more. */
export const REFILL_DAYS = 28;

/**
 * A reminder to start more notes, with how to start them, once the queue is short.
 *
 * Every note on the site joins the posting queue when its social post is approved, so one
 * number answers for both: how far ahead the last planned post is. Nothing is said while the
 * desk is missing or stale, because the planned days can't be trusted then.
 */
function refillLines(desk: PostingDesk | null, nowMs: number): string[] {
  if (desk === null) return [];
  const written = desk.generatedAt ? Date.parse(desk.generatedAt) : NaN;
  if (nowMs - written > DESK_STALE_MS) return [];
  const last = desk.queue[desk.queue.length - 1];
  // Whole calendar days: the planned day is a date, and the week ends on a UTC midnight.
  const daysLeft = last ? Math.round((Date.parse(`${last.day}T00:00:00Z`) - nowMs) / DAY_MS) : 0;
  if (last && daysLeft >= REFILL_DAYS) return [];
  const drafts = desk.waiting.filter((w) => w.kind !== "on-this-day").length;
  return [
    "TIME TO ADD MORE",
    last
      ? `- The last queued note is planned for ${shortDay(last.day)}, ${daysLeft < 0 ? "which has passed" : daysLeft === 0 ? "which is today" : `${plural(daysLeft, "day")} away`}. After it, nothing more goes out to the channels until new notes are approved.`
      : "- Nothing is queued, so nothing more goes out to the channels until new notes are approved.",
    ...(drafts ? [`- ${plural(drafts, "draft")} above ${drafts === 1 ? "is" : "are"} waiting on you. Approving ${drafts === 1 ? "it" : "them"} is the quickest way to add to the queue.`] : []),
    "To start more:",
    "1. New story ideas from the archive arrive every Monday on their own. For more now: on GitHub, open Actions, then Story Proposals, then Run workflow. Leave the mode on \"propose\", tick \"save\", and run it.",
    "2. Open a Claude Code session on the concerts repository and type /interview. It puts the open ideas and their questions to you in one batch.",
    "3. Answer what you remember. The notes are drafted from your answers and come back to you to approve.",
    "You can skip step 1 if you have an idea of your own: say it in the session.",
  ];
}

// ──────────────────────────── audience ─────────────────────────────

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export interface Spike {
  date: string;
  sessions: number;
  /** The median of the 28 days before it: what a normal day looked like. */
  normal: number;
  topPage?: string;
  topSource?: string;
}

/**
 * Days in `dates` at SPIKE_RATIO × the median of the 28 days before AND at least SPIKE_FLOOR.
 * GA leaves out days with no sessions, so a missing day counts as 0. The biggest MAX_SPIKES are
 * kept, listed in date order.
 */
export function detectSpikes(daily: Array<{ date: string; sessions: number }>, dates: string[]): Spike[] {
  const byDate = new Map(daily.map((d) => [d.date, d.sessions]));
  const at = (ms: number) => byDate.get(isoDay(ms)) ?? 0;
  const spikes: Spike[] = [];
  for (const date of dates) {
    const t = dayMs(date);
    const sessions = at(t);
    const normal = median(Array.from({ length: BASELINE_DAYS }, (_, i) => at(t - (i + 1) * DAY_MS)));
    if (sessions >= SPIKE_FLOOR && sessions >= SPIKE_RATIO * normal) spikes.push({ date, sessions, normal });
  }
  return spikes
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, MAX_SPIKES)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** GA's placeholder values aren't names. "(direct)" reads better as "direct". */
function gaName(raw: string): string | null {
  if (raw === "(direct)") return "direct";
  if (raw === "(not set)" || raw === "(none)" || raw === "") return null;
  return raw;
}

/** At most TOP_N items, each with n ≥ TOP_MIN. */
export function topItems(items: Array<{ name: string; n: number }>): Array<{ name: string; n: number }> {
  return items
    .map((x) => ({ name: gaName(x.name), n: x.n }))
    .filter((x): x is { name: string; n: number } => x.name !== null && x.n >= TOP_MIN)
    .sort((a, b) => b.n - a.n)
    .slice(0, TOP_N);
}

export interface Audience {
  users: number;
  newUsers: number;
  sessions: number;
  usersLastWeek: number;
  /** totalUsers over the 28 days before last week. */
  usersBaseline: number;
  spikes: Spike[];
  sources: Array<{ name: string; n: number }>;
  pages: Array<{ name: string; n: number }>;
  artists: Array<{ name: string; n: number }>;
  /** Sessions per syndication channel this week (utm_source), only channels with any. */
  social: Record<string, number>;
}

// The three ranges of report 0. GA's "yesterday" is the property's day; on the Monday cron
// (08:00 Pacific) that is Sunday, the same day as the UTC week's last date.
const RANGE_WEEK = { startDate: "7daysAgo", endDate: "yesterday" };
const RANGE_PREV = { startDate: "14daysAgo", endDate: "8daysAgo" };
const RANGE_BASE = { startDate: "42daysAgo", endDate: "15daysAgo" };
const bySessions = [{ metric: { metricName: "sessions" }, desc: true }];

/** The one batch of 5 reports. Read positionally by `audienceFromReports`. */
export function weeklyGaRequests(): unknown[] {
  return [
    // 0 — one row per range, tagged date_range_N
    { dateRanges: [RANGE_WEEK, RANGE_PREV, RANGE_BASE], metrics: [{ name: "totalUsers" }, { name: "newUsers" }, { name: "sessions" }] },
    // 1 — per-day sessions for spike detection: the week plus the 28 days before its first day
    { dateRanges: [{ startDate: "35daysAgo", endDate: "yesterday" }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }], orderBys: [{ dimension: { dimensionName: "date" }, desc: false }], limit: 50 },
    // 2 — sources. Wider than the 3 shown, so a small social channel still reaches "What went out".
    { dateRanges: [RANGE_WEEK], dimensions: [{ name: "sessionSource" }], metrics: [{ name: "sessions" }], orderBys: bySessions, limit: 25 },
    // 3 — pages
    { dateRanges: [RANGE_WEEK], dimensions: [{ name: "pagePath" }], metrics: [{ name: "screenPageViews" }], orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }], limit: 5 },
    // 4 — artist cards opened
    {
      dateRanges: [RANGE_WEEK],
      dimensions: [{ name: "customEvent:artist_name" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { value: "artist_card_opened" } } },
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 5,
    },
  ];
}

/** The second batch, only when there are spikes: top landing page and top source on each day. */
export function spikeGaRequests(spikes: Spike[]): unknown[] {
  return spikes.flatMap((s) => [
    { dateRanges: [{ startDate: s.date, endDate: s.date }], dimensions: [{ name: "landingPage" }], metrics: [{ name: "sessions" }], orderBys: bySessions, limit: 1 },
    { dateRanges: [{ startDate: s.date, endDate: s.date }], dimensions: [{ name: "sessionSource" }], metrics: [{ name: "sessions" }], orderBys: bySessions, limit: 1 },
  ]);
}

const gaDate = (s?: string): string => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : "");

export function audienceFromReports(reports: GaReport[], week: Week): Audience {
  const [totals, daily, sources, pages, artists] = reports;
  const daySeries = (daily?.rows ?? [])
    .map((r) => ({ date: gaDate(r.dimensionValues?.[0]?.value), sessions: numOf(r.metricValues?.[0]?.value) }))
    .filter((d) => d.date);
  const allSources = gaTopN(sources, 25);
  const social: Record<string, number> = {};
  for (const s of allSources) if (SOCIAL[s.name] && s.n > 0) social[s.name] = s.n;
  return {
    users: gaScalarByRange(totals, 0, 0),
    newUsers: gaScalarByRange(totals, 0, 1),
    sessions: gaScalarByRange(totals, 0, 2),
    usersLastWeek: gaScalarByRange(totals, 1, 0),
    usersBaseline: gaScalarByRange(totals, 2, 0),
    spikes: detectSpikes(daySeries, week.dates),
    sources: topItems(allSources),
    pages: topItems(gaTopN(pages, 5)),
    artists: topItems(gaTopN(artists, 5)),
    social,
  };
}

/** Fill each spike's top page and source from the second batch (two reports per spike, in order). */
export function withSpikeDetail(spikes: Spike[], reports: GaReport[]): Spike[] {
  const first = (r: GaReport | undefined) => gaName(r?.rows?.[0]?.dimensionValues?.[0]?.value ?? "") ?? undefined;
  return spikes.map((s, i) => ({ ...s, topPage: first(reports[2 * i]), topSource: first(reports[2 * i + 1]) }));
}

// ──────────────────────────── the email ─────────────────────────────

export interface OpenAlert extends OpenFinding {
  source: string;
}

export interface WeeklyInput {
  week: Week;
  /** null: concerts.json didn't load. */
  comingUp: UpcomingShow[] | null;
  /** null: the ask_turns query failed. */
  asked: AskedSummary | null;
  /** null: liner-notes.json or on-this-day.json didn't load. */
  wentOut: WentOutItem[] | null;
  /** Per channel, what reached it. null or absent: no per-channel rows, so the section is left out. */
  byChannel?: ChannelPosts[] | null;
  /** Per channel, what is planned for the coming week. null or absent: the section is left out. */
  upNext?: ChannelPlan[] | null;
  /** null: GA isn't configured, or didn't answer. */
  audience: Audience | null;
  /** null: posting-desk.json didn't load. */
  desk: PostingDesk | null;
  open: OpenAlert[];
  /**
   * The Now Spinning listener's health, for the play log's count; the name of the month it counts
   * (the month the report is sent in); and that month's day number, at home. Absent: left out.
   */
  spinning?: { probe: ListenerProbe; month: string; dayOfMonth: number };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "up 40% on the 4-week average". The baseline is 28 days of users, so a week's share is a quarter. */
export function changeVsAverage(current: number, baseline28: number): string | null {
  const avg = baseline28 / 4;
  if (avg <= 0) return null;
  const pct = Math.round((current / avg - 1) * 100);
  if (pct === 0) return "level with the 4-week average";
  return `${pct > 0 ? "up" : "down"} ${Math.abs(pct)}% on the 4-week average`;
}

/** Which of the coming days have an approved On This Day post. null: the posting desk didn't load. */
function onThisDayLine(shows: UpcomingShow[], desk: PostingDesk | null): string[] {
  if (desk === null) return [];
  const days = [...new Set(shows.map((s) => s.onDay))];
  const ready = days.filter((d) => desk.onThisDayReady.includes(d));
  const drafted = days.filter((d) => desk.waiting.some((w) => w.kind === "on-this-day" && w.label === d));
  const lines: string[] = [];
  // A day that qualifies posts on its own, in plain words from the archive's records. An approved
  // post of the owner's goes out in its place, so a draft he has not read is worth a line.
  if (ready.length) lines.push(`On This Day: your approved post goes out on ${list(ready.map(shortDay))}.`);
  if (drafted.length) lines.push(`On This Day: a draft for ${list(drafted.map(shortDay))} is waiting. If you don't approve it, the plain post goes out that day.`);
  if (!ready.length && !drafted.length) {
    lines.push("On This Day: the plain post goes out on its own on the days that qualify.");
  } else {
    // The other days are named too. Left out, they read as covered by the lines above.
    const rest = days.filter((d) => !ready.includes(d) && !drafted.includes(d));
    if (rest.length) lines.push(`On This Day: for ${list(rest.map(shortDay))}, the plain post goes out on its own if the day qualifies.`);
  }
  return lines;
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function comingUpLines(shows: UpcomingShow[] | null, desk: PostingDesk | null): string[] {
  if (shows === null) return ["COMING UP", "- The concert list didn't load this week."];
  if (shows.length === 0) return [];
  const media = (s: UpcomingShow) => {
    if (s.photos === null) return "";
    const p = s.photos ? `Photos: ${s.photos}` : "Photos: none";
    return s.videos ? ` ${p}, videos: ${s.videos}` : ` ${p}`;
  };
  return [
    "COMING UP",
    ...shows.map((s) => `- ${shortDay(s.onDay)}: ${s.headliner}, ${s.showDate.slice(0, 4)}${s.venue ? `, ${s.venue}` : ""}.${media(s)}`),
    ...onThisDayLine(shows, desk),
    "A show with your photos gets your photo on the card.",
  ];
}

function askedLines(a: AskedSummary | null): string[] {
  if (a === null) return ["WHAT PEOPLE ASKED", "- Ask data didn't load this week."];
  if (a.thisWeek === 0 && a.lastWeek === 0) return [];
  const lines = [`WHAT PEOPLE ASKED  (${plural(a.thisWeek, "question")}, last week ${a.lastWeek})`];
  lines.push(...a.top.map((t) => `- "${t.term}"${t.n > 1 ? `  ×${t.n}` : ""}`));
  if (a.unanswered.length) lines.push("Couldn't answer:", ...a.unanswered.map((t) => `- ${t.term}`));
  return lines;
}

function wentOutLines(items: WentOutItem[] | null, social: Record<string, number> | undefined): string[] {
  const socialLine = Object.entries(social ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([ch, n]) => `${SOCIAL[ch]} ${n}`)
    .join(", ");
  if (items === null) {
    return ["WHAT WENT OUT", "- The post lists didn't load this week.", ...(socialLine ? [`Visits from social: ${socialLine}.`] : [])];
  }
  if (items.length === 0 && !socialLine) return [];
  return [
    "WHAT WENT OUT",
    ...items.map((p) => `- ${p.kind}: ${p.label} (${weekday(p.at)})`),
    ...(items.length === 0 ? ["- No new posts."] : []),
    ...(socialLine ? [`Visits from social: ${socialLine}.`] : []),
  ];
}

function byChannelLines(channels: ChannelPosts[] | null | undefined): string[] {
  if (!channels?.length || channels.every((c) => c.items.length === 0)) return [];
  const lines = ["BY CHANNEL"];
  for (const c of channels) {
    lines.push(`${c.channel}  (${c.items.length ? plural(c.items.length, "post") : "nothing this week"})`);
    lines.push(...c.items.map((p) => `- ${shortDay(p.at)}, ${p.kind}: ${p.label}`));
  }
  return lines;
}

function upNextLines(plans: ChannelPlan[] | null | undefined): string[] {
  if (!plans?.length) return [];
  const lines = [`UP NEXT BY CHANNEL  (next ${UP_NEXT_DAYS} days)`];
  for (const c of plans) {
    if (c.paused || !c.configured) {
      lines.push(`${c.channel}  (${c.paused ? "paused" : "not set up"}, nothing goes out)`);
      continue;
    }
    lines.push(`${c.channel}  (${c.items.length ? `${c.items.length} planned` : "nothing planned"})`);
    lines.push(...c.items.map((p) => `- ${shortDay(p.day)}, ${p.kind}: ${p.label}`));
  }
  lines.push("The plain On This Day post goes out on its own on a day that qualifies, so it isn't listed.");
  return lines;
}

function audienceLines(a: Audience | null): string[] {
  if (a === null) return ["AUDIENCE", "- GA didn't answer this week."];
  const change = changeVsAverage(a.users, a.usersBaseline);
  const lines = ["AUDIENCE", `- ${plural(a.users, "visitor")}${change ? `, ${change}` : ""} (last week ${a.usersLastWeek})`];
  if (a.users > 0) lines.push(`- ${Math.round(((a.users - a.newUsers) / a.users) * 100)}% returning`);
  for (const s of a.spikes) {
    const detail = [s.topPage && `Top page ${s.topPage}`, s.topSource && `top source ${s.topSource}`].filter(Boolean).join(", ");
    lines.push(`- Spike: ${shortDay(s.date)}, ${plural(s.sessions, "visit")} (normal ~${Math.round(s.normal)}).${detail ? ` ${detail}.` : ""}`);
  }
  const names = (xs: Array<{ name: string }>) => xs.map((x) => x.name).join(", ");
  if (a.sources.length) lines.push(`- Top sources: ${names(a.sources)}`);
  if (a.pages.length) lines.push(`- Top pages: ${names(a.pages)}`);
  if (a.artists.length) lines.push(`- Top artists opened: ${a.artists.map((x) => `${x.name} (${x.n})`).join(", ")}`);
  return lines;
}

/**
 * The home's time zone. It must match the now-spinning Worker's DISPLAY_TZ, which is what its
 * play log counts months in.
 */
export const HOME_TZ = "America/Los_Angeles";

/** "December", for the month the report is sent in, at home. */
export function monthName(nowMs: number): string {
  return new Date(nowMs).toLocaleDateString("en-US", { month: "long", timeZone: HOME_TZ });
}

/** The day of the month at home: 1 on the 1st. */
export function dayOfMonth(nowMs: number): number {
  return Number(new Date(nowMs).toLocaleDateString("en-US", { day: "numeric", timeZone: HOME_TZ }));
}

/**
 * Early in a month a count of nothing is ordinary (a report on Monday the 1st counts one morning),
 * so the "may have stopped" warning waits until the month is this many days old.
 */
export const QUIET_START_DAYS = 7;

/**
 * One line on the Now Spinning play log, so a log that has stopped recording is noticed long
 * before the year-end recap. Counts and a date only, never a song.
 * Spec: docs/specs/implemented/global-now-spinning-recap.md §Phase 2.
 */
export function spinningLines(s: WeeklyInput["spinning"]): string[] {
  const p = s?.probe;
  if (!s || !p || p.kind === "not_configured") return [];
  const head = "NOW SPINNING";
  if (p.kind === "error") return [head, `- Couldn't read the play log's count (${p.error}).`];
  if (p.log === undefined) return [];
  if (p.log === null) return [head, "- The Worker couldn't read its play log. Plays may not be recorded."];
  const { month } = s;
  const last = p.log.lastPlayDate ? dayMonth(p.log.lastPlayDate) : null;
  if (p.log.playsThisMonth === 0) {
    const none = `- No songs logged yet in ${month}${last ? ` (last one ${last})` : ""}.`;
    if (s.dayOfMonth <= QUIET_START_DAYS) return [head, none];
    return [head, `${none} If records were played, the play log may have stopped.`];
  }
  return [head, `- ${plural(p.log.playsThisMonth, "song")} logged so far in ${month}${last ? `, the last on ${last}` : ""}.`];
}

function openLines(open: OpenAlert[]): string[] {
  if (open.length === 0) return [];
  return [
    "STILL OPEN",
    ...[...open]
      .sort((a, b) => a.since.localeCompare(b.since))
      .map((o) => `- ${SOURCE_LABEL[o.source] ?? o.source}: ${oneLine(o.text)} (since ${shortDay(o.since)})`),
  ];
}

export function composeWeekly(input: WeeklyInput): { subject: string; text: string } {
  const sections = [
    waitingLines(input.desk),
    comingUpLines(input.comingUp, input.desk),
    queueLines(input.desk, input.week.endMs),
    upNextLines(input.upNext),
    refillLines(input.desk, input.week.endMs),
    askedLines(input.asked),
    wentOutLines(input.wentOut, input.audience?.social),
    byChannelLines(input.byChannel),
    audienceLines(input.audience),
    spinningLines(input.spinning),
    openLines(input.open),
  ].filter((s) => s.length > 0);
  const text = [...sections.map((s) => s.join("\n")), `Dashboard: ${DASHBOARD_URL}`].join("\n\n");
  return { subject: `Morperhaus Concerts: week of ${dayMonth(input.week.dates[0])}`, text };
}

// ──────────────────────────── runWeekly (I/O) ─────────────────────────────

async function fetchAudience(env: Env, week: Week): Promise<Audience> {
  const sa = JSON.parse(env.GA_SA_KEY_JSON as string) as GaServiceAccount;
  const property = env.GA_PROPERTY as string;
  const token = await gaAccessToken(sa, env.GA_IMPERSONATE_SUBJECT);
  // One batch, then (only on a spike week) one more. Never two at once: that is what tripped GA's
  // concurrent-request quota before #748. gaBatch retries once on a 429.
  const audience = audienceFromReports(await gaBatch(token, property, weeklyGaRequests()), week);
  if (audience.spikes.length) {
    try {
      audience.spikes = withSpikeDetail(audience.spikes, await gaBatch(token, property, spikeGaRequests(audience.spikes)));
    } catch (e) {
      console.warn("weekly: spike detail failed; sending the spikes without it", e);
    }
  }
  return audience;
}

async function readOpenAlerts(env: Env): Promise<OpenAlert[]> {
  const lists = await Promise.all(
    ALERT_SOURCES.map(async (source) => {
      const open = ((await env.CONCERTS_DASHBOARD.get(`alerts:open:${source}`, "json")) as OpenFinding[] | null) ?? [];
      return open.map((o) => ({ ...o, source }));
    }),
  );
  return lists.flat();
}

/** Build the report and send it. Never throws: each source that fails becomes a line saying so. */
export async function runWeekly(
  env: Env,
  nowMs: number = Date.now(),
): Promise<{ sent: boolean; subject: string; text: string }> {
  const week = weekOf(nowMs);
  const base = (env.DATA_BASE_URL ?? "https://concerts.morperhaus.org/data").replace(/\/$/, "");
  const getJson = async <T>(name: string): Promise<T> => {
    const r = await fetch(`${base}/${name}.json`);
    if (!r.ok) throw new Error(`${name}.json ${r.status}`);
    return (await r.json()) as T;
  };
  const warn = (what: string) => (e: unknown) => {
    console.warn(`weekly: ${what} failed`, e);
    return null;
  };

  // The data files, the Ask query and KV first, together. None of them is GA.
  const [concerts, media, liner, otd, deskRaw, askRows, open, spinning] = await Promise.all([
    getJson<{ concerts?: Array<ConcertLite & { openers?: string[] }> }>("concerts").catch(warn("concerts.json")),
    getJson<{ assets?: MediaAssetLite[] }>("media-index").catch(warn("media-index.json")),
    getJson<{ posts?: Array<{ headline?: string; publishedAt?: string }> }>("liner-notes").catch(warn("liner-notes.json")),
    getJson<{ posts?: Array<{ slug?: string; artist?: string; showDate?: string; publishedAt?: string }> }>("on-this-day").catch(warn("on-this-day.json")),
    getJson<unknown>("posting-desk").catch(warn("posting-desk.json")),
    aeSql<{ day: string; q: string; outcome: string; kind: string; n: string }>(
      env,
      `SELECT blob1 AS day, blob2 AS q, blob4 AS outcome, blob3 AS kind, SUM(_sample_interval) AS n
       FROM ask_turns
       WHERE timestamp >= NOW() - INTERVAL '15' DAY AND blob2 != ''
       GROUP BY day, q, outcome, kind`,
    ).catch(warn("ask_turns")),
    readOpenAlerts(env).catch((e) => {
      console.warn("weekly: open alerts failed", e);
      return [] as OpenAlert[];
    }),
    // Never throws: a failure comes back as { kind: "error" }.
    probeListener(env),
  ]);

  // Then GA, after the rest, on its own.
  const audience = gaConfigured(env) ? await fetchAudience(env, week).catch(warn("GA")) : null;

  // The gap-vs-wishlist test set, as the dashboard builds it: headliners, openers and venues.
  const names = new Set<string>();
  for (const c of concerts?.concerts ?? []) {
    for (const n of [c.headliner, c.venue, ...(c.openers ?? [])]) if (n) names.add(n.toLowerCase());
  }

  const desk = readDesk(deskRaw);
  const upcoming = concerts ? comingUp(concerts.concerts ?? [], media ? (media.assets ?? []) : null, nowMs) : null;

  const { subject, text } = composeWeekly({
    week,
    comingUp: upcoming,
    asked: askRows
      ? askedSummary(
          askRows.map((r) => ({ day: r.day, q: r.q, outcome: r.outcome, kind: r.kind, n: numOf(r.n) })),
          [...names],
          week,
        )
      : null,
    wentOut: liner && otd ? wentOut(liner.posts ?? [], otd.posts ?? [], week, desk) : null,
    byChannel: byChannel(desk, otd ? (otd.posts ?? []) : null, week),
    upNext: upNextByChannel(desk, upcoming, nowMs),
    audience,
    desk,
    open,
    spinning: { probe: spinning, month: monthName(nowMs), dayOfMonth: dayOfMonth(nowMs) },
  });
  const sent = await sendOwnerEmail(env, subject, text);
  return { sent, subject, text };
}
