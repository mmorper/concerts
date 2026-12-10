/**
 * When the back-catalogue drip sends its next note.
 *
 * The owner's rule (2026-12-05): nothing on a channel may look like a queue
 * being emptied. One archived note a day at the same hour is exactly that, so
 * the drip is spaced instead: a note leaves two to five days after the last
 * one, at a time of day that differs from note to note, never on a Monday (the
 * weekly note has that day), never on a day something else already went out,
 * and never on the weekday either of the last two notes used.
 *
 * Everything here is derived from the note's slug and the ledger. There is no
 * random number drawn at run time, so asking twice gives the same plan, and a
 * test can say what the plan is.
 *
 * Days and hours are counted in America/Los_Angeles, because that is where the
 * account's owner is awake.
 */

import type { Concert } from "../../src/types/concert.ts";
import type { LinerNotesPost } from "../../src/types/liner-notes.ts";
import type { SyndicationLedger } from "./types.ts";

export const DRIP_ZONE = "America/Los_Angeles";
/** Days between one dripped note and the next. */
export const GAP_MIN_DAYS = 2;
export const GAP_MAX_DAYS = 5;
/** Local minutes of the day a note may be planned for: 08:00 up to 20:59. */
export const WINDOW_START = 8 * 60;
export const WINDOW_END = 21 * 60;
const MONDAY = 1;

export interface DripItem {
  slug: string;
  /** The latest show the note is about, YYYY-MM-DD. */
  latestShow?: string;
}

export interface DripSlot {
  slug: string;
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  /** Local minute of the day. */
  minute: number;
  /** The instant the note may leave. It goes on the first run at or after it. */
  at: Date;
}

export interface DripState {
  now: Date;
  /** When the last liner note of any kind reached a channel. */
  lastNoteAt?: Date;
  /** The local day of the liner note before that one, on an earlier day. */
  earlierNoteDay?: string;
  /** Local days on which anything at all has been posted. */
  postedDays: Set<string>;
  /** Local days kept for an On This Day post. A note is never planned on one. */
  heldDays?: Set<string>;
}

// ── Local time ───────────────────────────────────────────────────────────────

const PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: DRIP_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** The local day and minute of the day at an instant. */
export function localTime(at: Date): { day: string; minute: number } {
  const p = Object.fromEntries(PARTS.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

/** The instant of a local day and minute. The window never touches the 02:00 clock change. */
export function localInstant(day: string, minute: number): Date {
  const [y, m, d] = day.split("-").map(Number);
  for (const offsetHours of [8, 7]) {
    const guess = new Date(Date.UTC(y, m - 1, d, 0, minute + offsetHours * 60));
    const back = localTime(guess);
    if (back.day === day && back.minute === minute) return guess;
  }
  throw new Error(`No ${DRIP_ZONE} instant for ${day} minute ${minute}`);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 = Sunday. */
export function weekday(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// ── Derived from the slug ────────────────────────────────────────────────────

/** FNV-1a. Stable across runs and machines, which `Math.random` is not. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // A final mix, so slugs that differ by one character do not land side by side.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The allowed gaps, in the order this slug would like them. */
export function gapOrder(slug: string): number[] {
  const gaps: number[] = [];
  for (let g = GAP_MIN_DAYS; g <= GAP_MAX_DAYS; g++) gaps.push(g);
  return gaps.sort((a, b) => hash(`${slug}:gap:${a}`) - hash(`${slug}:gap:${b}`));
}

/** Never on a five-minute mark: those are what a scheduling tool picks. */
function offRound(minute: number, slug: string): number {
  return minute % 5 === 0 ? minute + 1 + (hash(`${slug}:minute`) % 4) : minute;
}

/** The slug's time of day, moved a few hours if it shares an hour with the note before it. */
export function minuteOfDay(slug: string, previousHour?: number): number {
  const span = WINDOW_END - WINDOW_START;
  let minute = WINDOW_START + (hash(`${slug}:time`) % span);
  if (previousHour !== undefined && Math.floor(minute / 60) === previousHour) {
    minute = WINDOW_START + ((minute - WINDOW_START + 187) % span);
  }
  return offRound(minute, slug);
}

// ── The plan ─────────────────────────────────────────────────────────────────

/**
 * When each queued note may leave, in the order they will.
 *
 * A note about a show that has not happened by its day gives its turn to the
 * next one and is planned for the day after that show at the earliest.
 */
export function planDrip(queue: DripItem[], state: DripState): DripSlot[] {
  const today = localTime(state.now).day;
  const last = state.lastNoteAt ? localTime(state.lastNoteAt) : undefined;
  let previousDay = last?.day;
  let previousHour = last ? Math.floor(last.minute / 60) : undefined;
  const taken = new Set([...state.postedDays, ...(state.heldDays ?? [])]);
  // The weekdays of the last two notes. Landing on either again starts a beat.
  const recent: number[] = [];
  if (last && state.earlierNoteDay) recent.push(weekday(state.earlierNoteDay));
  if (last) recent.push(weekday(last.day));

  const free = (day: string) => weekday(day) !== MONDAY && !taken.has(day) && !recent.includes(weekday(day));

  const dayFor = (item: DripItem, notBefore?: string): string => {
    const floor = notBefore && notBefore > today ? notBefore : today;
    if (previousDay) {
      for (const gap of gapOrder(item.slug)) {
        const day = addDays(previousDay, gap);
        if (day >= floor && free(day)) return day;
      }
    }
    // Overdue, waiting on a show, or the first note ever: the first free day.
    const soonest = previousDay ? addDays(previousDay, GAP_MIN_DAYS) : floor;
    let day = soonest > floor ? soonest : floor;
    while (!free(day)) day = addDays(day, 1);
    return day;
  };

  const pending = [...queue];
  const slots: DripSlot[] = [];
  while (pending.length) {
    let index = pending.findIndex((item) => !item.latestShow || dayFor(item) > item.latestShow);
    let day: string;
    if (index >= 0) {
      day = dayFor(pending[index]);
    } else {
      // Every note left is waiting on a show. The soonest show goes first.
      index = pending.reduce((best, item, i) => (item.latestShow! < pending[best].latestShow! ? i : best), 0);
      day = dayFor(pending[index], addDays(pending[index].latestShow!, 1));
    }
    const [item] = pending.splice(index, 1);
    const minute = minuteOfDay(item.slug, previousHour);
    slots.push({ slug: item.slug, day, minute, at: localInstant(day, minute) });
    taken.add(day);
    recent.push(weekday(day));
    if (recent.length > 2) recent.shift();
    previousDay = day;
    previousHour = Math.floor(minute / 60);
  }
  return slots;
}

/** What the plan needs to know from the ledger. On This Day counts for the day, not the gap. */
export function dripState(ledger: SyndicationLedger, now: Date): DripState {
  const postedDays = new Set<string>();
  const noteTimes: Date[] = [];
  for (const entry of ledger.entries) {
    if (entry.status !== "posted" || !entry.postedAt) continue;
    const at = new Date(entry.postedAt);
    postedDays.add(localTime(at).day);
    if (!entry.slug.startsWith("otd-")) noteTimes.push(at);
  }
  noteTimes.sort((a, b) => b.getTime() - a.getTime());
  const lastNoteAt = noteTimes[0];
  const lastDay = lastNoteAt && localTime(lastNoteAt).day;
  const earlierNoteDay = noteTimes.map((at) => localTime(at).day).find((day) => day !== lastDay);
  return { now, lastNoteAt, earlierNoteDay, postedDays };
}

// ── A post and the shows it is about ─────────────────────────────────────────

function normalize(name: string): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * The dates of the shows a note is about: every night it links a setlist for,
 * and every show in one of its years by one of its artists or at one of its
 * venues. Wider than strictly needed on purpose. The only cost of counting a
 * show too many is that a note waits until after it.
 */
export function showDatesOf(post: LinerNotesPost, concerts: Concert[]): string[] {
  const dates = new Set<string>();
  for (const link of post.deepLinks ?? []) {
    const night = link.url.match(/[?&]show=(\d{4}-\d{2}-\d{2})/)?.[1];
    if (night) dates.add(night);
  }
  const years = new Set(post.years ?? []);
  const artists = new Set(post.artists ?? []);
  const venues = new Set(post.venues ?? []);
  for (const c of concerts) {
    if (!years.has(Number(c.date.slice(0, 4)))) continue;
    const onBill = artists.has(c.headlinerNormalized) || (c.openers ?? []).some((o) => artists.has(normalize(o)));
    if (onBill || venues.has(c.venueNormalized)) dates.add(c.date);
  }
  return [...dates].sort();
}

export function latestShowOf(post: LinerNotesPost, concerts: Concert[]): string | undefined {
  return showDatesOf(post, concerts).at(-1);
}

/**
 * Why a note cannot go out on `sendDay`, if a show it is about has not happened
 * by then, or happened after the date the note itself carries. A note dated
 * before its own show stays held until its date is put right; a date is never
 * moved back past a show to make room for it.
 */
export function showDateConflicts(post: LinerNotesPost, concerts: Concert[], sendDay: string): string[] {
  const latest = latestShowOf(post, concerts);
  if (!latest) return [];
  const reasons: string[] = [];
  if (latest >= sendDay) reasons.push(`about a show on ${latest}, which has not happened yet`);
  const dated = (post.publishedAt ?? "").slice(0, 10);
  if (dated && latest > dated) reasons.push(`dated ${dated}, before a show it is about (${latest})`);
  return reasons;
}

/** For the run log: "Thu 2026-12-10 14:07 America/Los_Angeles". */
export function describeSlot(slot: DripSlot): string {
  const dayName = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekday(slot.day)];
  const hh = String(Math.floor(slot.minute / 60)).padStart(2, "0");
  const mm = String(slot.minute % 60).padStart(2, "0");
  return `${dayName} ${slot.day} ${hh}:${mm} ${DRIP_ZONE}`;
}
