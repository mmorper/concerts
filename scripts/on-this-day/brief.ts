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
import { narrativeFacts, type BuildSources } from "./build";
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

export function buildOnThisDayBrief(candidate: OnThisDayCandidate, sources: OnThisDayBriefSources): SocialBrief {
  const show = candidate.shows[0];
  const age = candidate.ages[0];
  const base = buildBrief(
    {
      id: `otd-${candidate.publishYear}-${candidate.day}`,
      title: "On this day",
      finding: `${age} ${age === 1 ? "year" : "years"} ago today, on ${show.date}, I saw ${show.headliner} at ${show.venue}.`,
      shows: [show.date],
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
    anniversary: { age, facts: narrativeFacts(candidate, { ...sources.build, setlists: undefined }) },
    linkText: sources.ownPhoto ? LINK_TEXT.onThisDayPhoto : LINK_TEXT.onThisDay,
    recent: sources.recent ?? [],
  };
}
