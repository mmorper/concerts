/**
 * Artist and venue handles — the mention half of an entity reference.
 *
 * `tags.ts` already answers "how do we name The Human League in a post": a
 * generated `#TheHumanLeague`, artists first, venue second. This module
 * answers the narrower question of when we can name their *account* instead,
 * and it is built almost entirely out of reasons to decline.
 *
 * ## Why this is an allowlist and not a resolver
 *
 * Finding an artist's real account cannot be automated. Measured against
 * Bluesky's public API across all 257 artists, the strongest rule the platform
 * offers — a verification badge plus an exact display-name match — returned
 * `interpol.int` (INTERPOL, the international police organisation, verified,
 * 17k followers) for the band Interpol, and an MP for Edinburgh East for the
 * ska musician Chris Murray. Two wrong out of nineteen.
 *
 * Loosening is worse, not better: 80 artists have an account whose display
 * name is character-for-character theirs, and 41 of those have two or more.
 * The top hit for "New Order" is a private individual.
 *
 * This pipeline posts unattended on a daily schedule. So nothing here searches,
 * guesses, or reaches the network — a mention is a lookup in a reviewed file or
 * it does not happen. `harvest-handles.ts` does the finding, writes a
 * worksheet, and a human promotes rows into `data/social-handles.json`.
 *
 * ## Declining is free
 *
 * Every "no" in this module lands on the same fallback, and the fallback is
 * already shipping: `entityTags()` emits the hashtag whether or not a handle
 * exists. There is no error path, nothing logs a warning, and no caller has to
 * handle absence specially. That is what makes it safe for the rules below to
 * be as strict as they are.
 */

import { readFileSync } from "fs";
import { join } from "path";

import { ROOT } from "./payload.ts";
import { toHashtag } from "./tags.ts";
import type { Channel, SyndicationPayload } from "./types.ts";
import { normalizeArtistName } from "../../src/utils/normalize.js";

export const HANDLES_PATH = join(ROOT, "data/social-handles.json");

/**
 * Where the identification came from — a closed union, and the publish gate.
 *
 * Same move `MediaSource` makes for imagery, for the same reason: if a mention
 * ever lands on the wrong person, "every post that used a handle from source
 * X" has to be one `grep` rather than an archaeology project.
 *
 * The absence of a member for search results is the point. A handle found by
 * scoring search hits has nowhere to be recorded, so it cannot publish even by
 * accident — the same structural "never" that keeps detector tags out of posts
 * by never reading `post.tags` at all.
 *
 * - `site-domain`  A Bluesky handle identical to the entity's official website
 *                  domain. Proven by DNS TXT or an HTTPS well-known file, so
 *                  whoever controls the official site set it. Stronger than
 *                  platform verification and the only rule safe to promote
 *                  unattended.
 * - `musicbrainz`  A curated URL relationship on the MusicBrainz entity.
 * - `wikidata`     A curated Wikidata property (P12361, P4033, P2002, P2003).
 * - `site-link`    The entity's own official website links to the account. Read off the
 *                  site by a reviewer, never inferred. The usual proof on Instagram,
 *                  which has no equivalent of `site-domain`.
 * - `owner-checked` Mike looked at the account and said yes.
 */
export type HandleEvidence =
  | "site-domain"
  | "musicbrainz"
  | "wikidata"
  | "site-link"
  | "owner-checked";

const EVIDENCE: readonly HandleEvidence[] = [
  "site-domain",
  "musicbrainz",
  "wikidata",
  "site-link",
  "owner-checked",
];

/**
 * Strip a name to comparable letters: no diacritics, no punctuation, no
 * leading article. "Echo & The Bunnymen" → "echothebunnymen".
 */
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Is this domain plausibly the ENTITY's, and not merely a domain somebody
 * proved they control?
 *
 * The DNS check answers a narrower question than it looks like it does. It
 * proves whoever set the record owns the domain — which is only an
 * identification if the domain is the artist's own. MusicBrainz lists
 * `lojinx.com` as Fountains of Wayne's official homepage; Lojinx is their
 * record label, and `lojinx.com` does resolve as a Bluesky handle. The proof
 * held perfectly and identified the wrong party.
 *
 * So the registrable name has to look like the entity's: one contains the
 * other, and the shorter is a substantial fraction of the longer. That keeps
 * `bunnymen` for Echo & The Bunnymen, `satriani` for Joe Satriani and
 * `emftheband` for EMF, and drops `lojinx` for Fountains of Wayne.
 *
 * The 0.3 floor is what `emf` inside `emftheband` needs. Below it, short
 * common words start matching long names by coincidence.
 */
export function domainMatchesEntity(domain: string, name: string): boolean {
  const left = fold(domain.replace(/^www\./, "").split(".").slice(0, -1).join("."));
  const right = fold(name);
  if (!left || !right) return false;
  if (!left.includes(right) && !right.includes(left)) return false;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.length >= 3 && shorter.length / longer.length >= 0.3;
}

/**
 * Does this entity still need looking at?
 *
 * The archive gains artists and venues whenever concerts are added, and a
 * harvest that re-crawls all 336 entities to find the two new ones takes
 * twenty minutes at MusicBrainz's one request per second. A step that
 * expensive is a step that quietly stops being run, so the incremental path is
 * the one the pipeline uses.
 *
 * `attempted` records **every** entity a harvest looked at, including the ones
 * that produced nothing, and recording the misses is what makes this work: 129
 * of 336 entities have no account anywhere, and without a record of having
 * asked they would be re-crawled forever.
 *
 * `recheckDays` is off by default. An artist with no account today probably
 * has no account next Tuesday, and asking weekly is how a courtesy crawl turns
 * into hammering somebody's free API.
 */
export function needsHarvest(
  kind: EntityKind,
  slug: string,
  file: HandlesFile,
  attempted: Record<string, string>,
  options: { now?: Date; recheckDays?: number } = {}
): boolean {
  // Already curated. A harvest must never overwrite a human decision, and
  // that includes a `blocked` row — re-proposing an opt-out is exactly the
  // failure the blocked state exists to prevent.
  const bucket = kind === "artist" ? file.artists : file.venues;
  if (bucket[slug]) return false;

  const last = attempted[`${kind}:${slug}`];
  if (!last) return true;

  const { recheckDays } = options;
  if (recheckDays === undefined || !Number.isFinite(recheckDays)) return false;

  const then = new Date(`${last}T00:00:00Z`);
  // A date we cannot read is not evidence of having asked.
  if (Number.isNaN(then.getTime())) return true;
  const now = options.now ?? new Date();
  return (now.getTime() - then.getTime()) / 86_400_000 > recheckDays;
}

/**
 * How long an unconfirmed row keeps publishing.
 *
 * This is a backstop, not the mechanism. The real check is `--verify`, which
 * re-resolves each stored DID and reports drift; the date catches the case
 * where that check itself quietly stopped running. An expired row is not an
 * error — it is the archive declining to vouch for something nobody has looked
 * at since the last presidential election cycle.
 *
 * Instagram gets a shorter number. It stores a bare username with no stable
 * identifier behind it, and a username given up can be taken by somebody else,
 * so a stale row there can genuinely point at a different person. A Bluesky DID
 * cannot be reassigned, which is why 18 months is defensible there. X will need
 * the same treatment when #335 lands.
 */
export const VERIFIED_MAX_AGE_MONTHS = 18;
export const INSTAGRAM_VERIFIED_MAX_AGE_MONTHS = 12;

export interface HandleRecord {
  /** Display text. What the reader sees; never the identity. */
  handle: string;
  /**
   * Bluesky only, and REQUIRED there. Handles are mutable and re-assignable;
   * a DID is permanent. The facet carries this, so a mention always points at
   * the account that was actually verified even if it has since been renamed.
   */
  did?: string;
  evidence: HandleEvidence;
  /** `YYYY-MM-DD`. When a human or the domain rule last confirmed it. */
  verifiedAt: string;
  /**
   * An opt-out, and deliberately not a deleted row.
   *
   * A deleted row is indistinguishable from one that was never harvested, so
   * the next harvest would re-propose it and silently undo the request. The
   * row stays and carries the refusal.
   */
  blocked?: true;
}

export type EntityHandles = Partial<Record<Channel, HandleRecord>>;

export interface HandlesFile {
  version: 1;
  updatedAt: string;
  artists: Record<string, EntityHandles>;
  venues: Record<string, EntityHandles>;
}

export type EntityKind = "artist" | "venue";

export interface Mention {
  /** Rendered as `@handle`. */
  handle: string;
  /** Bluesky facet target. */
  did?: string;
  evidence: HandleEvidence;
  /**
   * Which entity this names — the artist or the venue.
   *
   * The adapter needs it to know WHICH tag the mention displaces. Dropping the
   * first tag instead would, on a venue mention, throw away the artist tag and
   * still print `@theanthem #TheAnthem`.
   */
  kind: EntityKind;
  /**
   * Set on an opener's mention only: which act on the bill it names, so the adapter can
   * drop that act's tag rather than the lead's.
   */
  slug?: string;
}

const EMPTY: HandlesFile = { version: 1, updatedAt: "", artists: {}, venues: {} };

let cache: HandlesFile | undefined;

/**
 * A missing file means "no handles on file", which is a normal state and the
 * one every artist starts in. It is emphatically NOT the ledger, where an
 * unreadable file throws because starting fresh would re-post the back
 * catalogue. The worst a missing file can do here is emit the hashtags we were
 * already emitting.
 */
export function loadHandles(path: string = HANDLES_PATH): HandlesFile {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as HandlesFile;
    return {
      version: 1,
      updatedAt: parsed.updatedAt ?? "",
      artists: parsed.artists ?? {},
      venues: parsed.venues ?? {},
    };
  } catch {
    return EMPTY;
  }
}

function handles(): HandlesFile {
  if (!cache) cache = loadHandles();
  return cache;
}

/**
 * `date` shifted by whole months, clamping rather than overflowing.
 *
 * 31 August minus 18 months is 28 February, not 3 March. The naive
 * `setUTCMonth(m - 18)` produces the latter because day 31 does not exist in
 * February and JavaScript rolls it forward, which would quietly grant three
 * extra days of validity on exactly the dates most likely to be month-ends.
 */
function shiftMonths(date: Date, delta: number): Date {
  const target = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1)
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return target;
}

/**
 * Has this row gone past the point where the archive will still vouch for it?
 *
 * Day-precise on purpose. Counting whole months and flooring would let a row
 * verified eighteen months and twenty-nine days ago keep publishing, which
 * makes the stated window a lie by up to a month.
 *
 * An unparseable date reads as stale. A row whose own date we cannot
 * understand is exactly the row not to trust.
 */
export function isStale(
  verifiedAt: string,
  now: Date,
  maxMonths: number = VERIFIED_MAX_AGE_MONTHS
): boolean {
  const then = new Date(`${verifiedAt}T00:00:00Z`);
  if (Number.isNaN(then.getTime())) return true;
  return then.getTime() < shiftMonths(now, -maxMonths).getTime();
}

/**
 * The account to name for one entity on one channel, or nothing.
 *
 * Every gate below returns `undefined`, and `undefined` means "emit the
 * hashtag" — which is what the post was going to do anyway.
 */
export function mentionFor(
  kind: EntityKind,
  slug: string,
  channel: Channel,
  options: { now?: Date; file?: HandlesFile } = {}
): Mention | undefined {
  const now = options.now ?? new Date();
  const file = options.file ?? handles();
  const record = (kind === "artist" ? file.artists : file.venues)?.[slug]?.[channel];
  if (!record) return undefined;

  // Asked not to be tagged. Checked before anything else so no later rule can
  // accidentally resurrect the row.
  if (record.blocked) return undefined;

  if (!record.handle?.trim()) return undefined;

  // Evidence outside the union does not publish. A file hand-edited to say
  // `"evidence": "looked right"` fails here rather than at review time.
  if (!EVIDENCE.includes(record.evidence)) return undefined;

  // Bluesky mentions are addressed by DID, not by handle. A row without one
  // cannot be posted correctly, so it is not posted at all.
  if (channel === "bluesky" && !record.did) return undefined;

  const maxMonths =
    channel === "instagram" ? INSTAGRAM_VERIFIED_MAX_AGE_MONTHS : VERIFIED_MAX_AGE_MONTHS;
  if (isStale(record.verifiedAt, now, maxMonths)) return undefined;

  return { handle: record.handle, did: record.did, evidence: record.evidence, kind };
}

/** The most mentions one post may carry. */
export const MENTIONS_MAX = 2;

/**
 * The accounts a post names, at most two, in a fixed order: the lead artist, then the
 * venue, then any other act on the bill that the post's own text names.
 *
 * TWO, NOT ONE, SINCE 2026-09-26 (`docs/specs/future/social-portrait-posts.md`). One was
 * the right answer while the link card took the space and the only candidates were the
 * headliner and the room. It left the most engaging post of the month — "Living Colour
 * and Public Enemy opened" — tagging nobody, because The Roots and the museum have no
 * account on file while both openers do.
 *
 * AN OPENER MUST BE NAMED IN THE TEXT. The blast radius still has to stay bounded: one
 * venue-loyalty note names twenty-two acts, and that post must never tag twenty-two
 * accounts. Naming is also the editorial test — tagging an act the post says nothing about
 * is the move a stranger reports as spam. The check matches the act's slug against the
 * normalized text, so it can only under-match (`echo-and-the-bunnymen` against "Echo & The
 * Bunnymen"), and an under-match costs a mention, never a wrong one.
 *
 * The lead artist is still the billing name and nothing reaches past it. A post billed to
 * Echo & The Bunnymen mentions the Bunnymen, never Ian McCulloch.
 */
export function mentionsForPost(
  refs: { artists: string[]; venue?: string },
  channel: Channel,
  options: { now?: Date; file?: HandlesFile; text?: string } = {}
): Mention[] {
  const [lead, ...others] = refs.artists;
  const named = `-${normalizeArtistName(options.text ?? "")}-`;

  const candidates: Array<Mention | undefined> = [
    lead ? mentionFor("artist", lead, channel, options) : undefined,
    refs.venue ? mentionFor("venue", refs.venue, channel, options) : undefined,
    ...others
      .filter((slug) => named.includes(`-${slug}-`))
      .map((slug) => {
        const mention = mentionFor("artist", slug, channel, options);
        return mention && { ...mention, slug };
      }),
  ];

  const out: Mention[] = [];
  for (const mention of candidates) {
    if (!mention || out.some((m) => m.handle === mention.handle)) continue;
    out.push(mention);
    if (out.length === MENTIONS_MAX) break;
  }
  return out;
}

/**
 * The bare tag (no `#`) this mention stands in for. A mention REPLACES its own entity's
 * tag, and which tag goes is decided by WHICH ENTITY was mentioned, never by tag position.
 *
 * An act's name is read from the same place in `credit.artists` as its slug has in
 * `refs.artists`, because a name doesn't always normalize back to its slug: "The Bangles"
 * is filed as `bangles`. Matching by name left `@officialthebangles #TheBangles`.
 */
export function displacedTag(mention: Mention, payload: SyndicationPayload): string {
  if (mention.kind === "venue") return toHashtag(payload.credit.venue);
  if (!mention.slug) return toHashtag(payload.credit.artists[0] ?? "");
  const name =
    payload.credit.artists[payload.refs.artists.indexOf(mention.slug)] ??
    payload.credit.artists.find((n) => normalizeArtistName(n) === mention.slug);
  return name ? toHashtag(name) : "";
}
