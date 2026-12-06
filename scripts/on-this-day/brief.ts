/**
 * On This Day: the brief the social writer works from.
 *
 * A show on today's date in an earlier year, the counted lines about that night
 * (`narrativeFacts`), and what the owner has said he remembers of it. The writer,
 * the gates and the judge are `scripts/liner-notes/write-social.ts`.
 */
import { buildBrief, type BriefSources } from "../liner-notes/write";
import type { SocialBrief } from "../liner-notes/write-social";
import { LINK_TEXT } from "../syndication/payload";
import { ownerAttended } from "../utils/attendance";
import { focusDay, narrativeFacts, type BuildSources } from "./build";
import type { OnThisDayCandidate } from "./detect";
import type { Concert } from "../../src/types/concert";

/**
 * Shows the owner was at that are over. Everything On This Day picks, counts
 * or cites comes from this list, so a show his wife went to without him, or one
 * that has not happened, is never "a time I saw them".
 */
export function attendedShows(concerts: Concert[], today: string): Concert[] {
  return concerts.filter(c => c.date < today && ownerAttended(c.attendedBy));
}

export interface OnThisDayBriefSources {
  /** Attended shows only (`attendedShows`), with artist and venue metadata. Setlists are left out: the brief below carries them in full. */
  build: BuildSources;
  /** The same attended shows, with setlists, photos and the owner's memories. */
  brief: BriefSources;
  /** True when the card carries the owner's photo, which changes the link's words. */
  ownPhoto: boolean;
  recent?: string[];
}

export function buildOnThisDayBrief(day: OnThisDayCandidate, sources: OnThisDayBriefSources): SocialBrief {
  // On a date with several shows the counted lines are about the night the card's picture
  // is from, and the brief carries every show so a memory of any of them can be used.
  const { lead: candidate, others } = focusDay(day, sources.build);
  const show = candidate.shows[0];
  const age = candidate.ages[0];
  const years = (n: number) => `${n} ${n === 1 ? "year" : "years"}`;
  const finding = others.length
    ? `I was at a show on today's date in ${day.shows.length} different years: ${day.shows.map((s, i) => `${s.headliner} at ${s.venue} on ${s.date}, ${years(day.ages[i])} ago`).join("; ")}.`
    : `${years(age)} ago today, on ${show.date}, I saw ${show.headliner} at ${show.venue}.`;
  const base = buildBrief(
    {
      id: `otd-${candidate.publishYear}-${candidate.day}`,
      title: "On this day",
      finding,
      shows: day.shows.map(s => s.date),
      overlap: "",
      questions: [],
      toCheck: [],
      status: "accepted",
      proposedOn: sources.brief.today,
    },
    sources.brief,
  );
  return {
    kind: "on-this-day",
    base,
    anniversary: {
      age,
      facts: narrativeFacts(candidate, { ...sources.build, setlists: undefined }),
      ...(others.length ? { others: others.map(o => ({ age: o.age, date: o.show.date, headliner: o.show.headliner, venue: o.show.venue })) } : {}),
    },
    linkText: sources.ownPhoto ? LINK_TEXT.onThisDayPhoto : LINK_TEXT.onThisDay,
    recent: sources.recent ?? [],
  };
}
