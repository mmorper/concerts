/**
 * On This Day — the published record (#333).
 *
 * Deliberately NOT a `LinerNotesPost`. The two streams share a syndication
 * payload and nothing else: a liner note has prose, a detector, a score out of
 * 60, related posts and a page on the site; an On This Day post has a date, a
 * show, and authored social copy. Forcing them into one type would mean a
 * dozen optional fields and a reader who cannot tell which are real for which.
 */

import type { PostSocial } from "../../src/types/liner-notes.ts";
import type { MediaAsset, MediaSource, MediaTier } from "../syndication/types.ts";

export interface OnThisDayPost {
  /** `otd-YYYY-MM-DD`, unique per publishing day and stable forever. */
  slug: string;
  /** `MM-DD` — the calendar day this is the anniversary of. */
  day: string;
  /** ISO date of the show itself. */
  showDate: string;
  /** Years elapsed, as the card states it. */
  age: number;

  artist: string;
  artistNormalized: string;
  venue: string;
  venueNormalized: string;
  city: string;

  /** Anniversary score at generation time, for the run log and for debugging. */
  score: number;

  /** Repo-relative path to the rendered date-forward card. */
  cardPath: string;
  /** The image the card was composited over, for provenance. */
  imageUrl?: string;
  /** The owner's crop box. Tier 1 only: the renderer refuses a personal photo without one. */
  crop?: NonNullable<MediaAsset["crop"]>;
  /**
   * The act in the frame, when it is an opener rather than the headliner.
   *
   * The card sets `credit.artists[0]` as its display line, so without this an opener's photo
   * would run under the headliner's name: the different-artist rule in the media skill.
   */
  photographedOpener?: { name: string; slug: string };
  tier: MediaTier;
  source: MediaSource;

  /**
   * Where the post points.
   *
   * Normally a deep link into the archive. When a liner note already covers
   * this show it becomes that note's permalink instead — the spec's
   * cross-linking rule, which recycles evergreen content into fresh
   * impressions and makes the two streams feed each other rather than compete.
   */
  url: string;
  /** Set when `url` is a liner note rather than a deep link. */
  linerNoteSlug?: string;

  /**
   * The other shows the owner was at on this calendar day, oldest first. Set only on a day
   * with more than one. The fields above are the show the card's picture comes from; the
   * card lists that show and these together.
   */
  also?: OnThisDayAlso[];

  /** The post's hook, caption and beats. Existing rows came from the retired social prompt; new copy is drafted by write-social.ts. */
  social?: PostSocial;

  publishedAt: string;
}

/** One of the other shows on a day with several. */
export interface OnThisDayAlso {
  showDate: string;
  age: number;
  artist: string;
  artistNormalized: string;
  venue: string;
  city: string;
}

export interface OnThisDayData {
  generatedAt: string;
  posts: OnThisDayPost[];
}

/** `otd-2026-06-04`. One post per calendar day, so the day IS the identity. */
export function otdSlug(publishYear: number, day: string): string {
  return `otd-${publishYear}-${day}`;
}
