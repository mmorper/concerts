/**
 * Social Syndication — canonical payload builder (#329).
 *
 * Assembles a `SyndicationPayload` from a published liner note. The split is
 * deliberate and load-bearing:
 *
 * - The **text** (`hook`, `beats`, `caption`) is authored by the generation
 *   step and read off `post.social`. This module never writes it, never
 *   truncates prose into it, and refuses to publish a post that does not have
 *   it. See scripts/liner-notes/write-social.ts.
 * - Everything else — credit, media, tags, url — is **structured off the
 *   record**. Names on the card are furniture, not prose the generator is
 *   trusted to include.
 *
 * `eligible: false` is where the imagery rubric and the #327 provenance record
 * are enforced in code. `ineligibleReasons` exists so a suppressed post shows
 * up in the run log with a reason instead of silently not appearing.
 */

import { existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

import { classifyImageUrl, hostOf } from "./provenance.ts";
import { regionLabel } from "./region.ts";
import { staleFacts, describeStaleFacts } from "./staleness.ts";
import { localTime, showDateConflicts } from "./drip.ts";
import { entityTags } from "./tags.ts";
import { isPublishableTier, type MediaAsset, type PayloadCredit, type SyndicationPayload } from "./types.ts";
import { HOOK_MAX, BEATS_MAX, BEATS_MIN, CAPTION_MAX } from "./budgets.ts";
import { graphemeLength } from "./text.ts";
import { normalizeArtistName } from "../../src/utils/normalize.js";
import { getVenueImageUrl, showByline, type ImageSources } from "../liner-notes/image-refs.ts";
import type { Concert } from "../../src/types/concert.ts";
import type { LinerNotesPost } from "../../src/types/liner-notes.ts";
import type { OnThisDayPost } from "../on-this-day/types.ts";
import type { AliasMap } from "../liner-notes/artist-aliases.ts";
import type { SetlistIndex } from "../liner-notes/setlists.ts";
import type { AlbumErasSlim } from "../liner-notes/analyze.ts";
import type { OwnerFactsMap } from "../liner-notes/fact-sheet.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(__dirname, "..", "..");

export const SITE_URL = "https://concerts.morperhaus.org";

/**
 * The card the wide channels post — the frozen `WideSplit` design (#361), drawn at post time.
 *
 * 🔴 NOT COMMITTED, AND DRAWN BY THE RUN THAT POSTS IT.
 *
 * A rendition is a pure function of (master, channel), so a committed one is stale the
 * moment that function changes (#342). That is not a theoretical risk here: `public/og/`
 * holds 67 cards composited by a renderer that has since been rewritten twice, and nothing
 * regenerates them.
 *
 * Drawing it in the run that posts it removes the staleness by construction — a card cannot
 * disagree with the design that made it. It has to be that run specifically: Liner Notes and
 * Syndicate are separate scheduled jobs on separate machines, each starting from a fresh
 * checkout, so anything Monday's job renders and does not commit is gone by Tuesday.
 *
 * The cost, named: a headless browser in a daily workflow. `DECISIONS.md` §8 accepted that
 * when it chose browser rendering over hand-built SVG.
 *
 * THE LEGACY OG CARD IS UNAFFECTED. `public/og/liner-notes/` stays exactly where it is and
 * keeps serving the site's own `<meta>` tags, where a committed file is the right answer
 * because it is fetched by strangers' link unfurlers rather than by us.
 */
/**
 * The link's words on Bluesky, per stream. The longer one sets the budget in `budgets.ts`
 * (28 graphemes), so a longer phrasing here has to be re-measured there.
 */
export const LINK_TEXT = {
  onThisDay: "Setlist and the full night →",
  /** An On This Day post carrying the owner's photo, which opens in the Photos panel. */
  onThisDayPhoto: "Photos and the full night →",
  linerNote: "Read the note →",
} as const;

export function cardPath(slug: string): string {
  /* JPEG, not PNG. #342: "JPEG (mozjpeg, q82) as the universal primary". The cards were
     written as PNG screenshots at ~875KB against Bluesky's 1MB ceiling — which read as a
     quality-ladder problem and was a format one. The same card at q82 is 124KB. */
  /* 4:5 on every channel since 2026-09-26 (`social-portrait-posts.md`). The file name
     matches `render-card.ts`, which writes `${slug}-${format.id}.jpg`. */
  return `.renditions/${slug}-4x5.jpg`;
}

export interface PayloadSources {
  concerts: Concert[];
  artistsMetadata: Record<string, { name?: string }>;
  venuesMetadata: Record<string, { name?: string; city?: string; state?: string; status?: string; closedDate?: string; notes?: string }>;
  /** Injected so the builder is testable without a filesystem. */
  cardExists?: (path: string) => boolean;
  /**
   * "Today" for the staleness check, as YYYY-MM-DD. Injected so a run is
   * reproducible and the tests do not move with the wall clock.
   */
  today?: string;
  /**
   * Optional richer sources for the claim-check gate (#529). Absent is a
   * supported state — `buildFactSheet` degrades gracefully section by section —
   * and nothing here changes payload eligibility directly; `run.ts` reads these
   * off the same `PayloadSources` to build a fact sheet before posting.
   */
  aliases?: AliasMap;
  setlists?: SetlistIndex;
  albumEras?: AlbumErasSlim;
  ownerFacts?: OwnerFactsMap;
}

// ── Credit ───────────────────────────────────────────────────────────────────

/**
 * The night a post is anchored to.
 *
 * A post about a 38-year span still renders one date on the card, because the
 * credit stack is furniture identifying *a* show, not a summary of the story.
 * The chain narrows from exact to earliest:
 *
 *   1. The `?show=` deep link, when the post has one — that IS the night, and
 *      the pipeline only emits it when a setlist backs it up.
 *   2. Artist ∩ venue ∩ years resolving to exactly one concert.
 *   3. Artist ∩ years resolving to exactly one concert.
 *   4. The earliest concert by the lead artist inside the post's years. For a
 *      longevity post that is the right anchor anyway: the first night is what
 *      the span is measured from.
 *
 * Returning undefined is a publishable outcome — the post is simply not
 * eligible, and says why — never a thrown error in a weekly unattended run.
 */
export function resolveAnchorConcert(
  post: LinerNotesPost,
  concerts: Concert[]
): Concert | undefined {
  const showLink = post.deepLinks?.find((l) => l.type === "setlist");
  const showDate = showLink?.url.match(/[?&]show=([^&]+)/)?.[1];
  if (showDate) {
    const exact = concerts.find((c) => c.date === decodeURIComponent(showDate));
    if (exact) return exact;
  }

  const lead = post.artists[0];
  if (!lead) return undefined;

  const years = new Set(post.years);
  const venues = new Set(post.venues);

  const byArtist = concerts.filter(
    (c) => c.headlinerNormalized === lead || c.openers?.some((o) => normalizedOpener(o) === lead)
  );

  const inYears = byArtist.filter((c) => years.has(c.year));
  const pool = inYears.length ? inYears : byArtist;

  const atVenue = pool.filter((c) => venues.has(c.venueNormalized));
  if (atVenue.length === 1) return atVenue[0];
  if (pool.length === 1) return pool[0];

  const ordered = (atVenue.length ? atVenue : pool)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  return ordered[0];
}

/**
 * `concert.openers` holds DISPLAY names ("The Reflex"), while `post.artists`
 * holds normalized slugs — so the two only compare after normalizing, through
 * the same function the rest of the project uses. Comparing them raw looks
 * like it works and silently never matches, which would leave every
 * opener-subject post unable to resolve a night.
 *
 * A shape we do not recognise returns undefined and simply does not match: an
 * opener we cannot identify must not anchor a post to the wrong night.
 */
function normalizedOpener(opener: unknown): string | undefined {
  if (typeof opener === "string") return normalizeArtistName(opener);
  if (opener && typeof opener === "object") {
    const value = opener as { normalizedName?: string; nameNormalized?: string; name?: string };
    return value.normalizedName ?? value.nameNormalized ?? (value.name ? normalizeArtistName(value.name) : undefined);
  }
  return undefined;
}

/**
 * The venue of the night the card is about.
 *
 * Shared by the credit stack and `refs`, so a venue mention can never be addressed to a
 * different venue than the one printed on the card.
 */
export function resolveVenueSlug(_post: LinerNotesPost, concert: Concert): string {
  /* 🔴 THE VENUE AND THE DATE COME FROM THE SAME SHOW, ALWAYS.

     This used to prefer `post.venues[0]` when the concert's venue was not one the post
     named, on the reasoning that the credit stack should follow the post. The date never
     followed with it — `buildCredit` takes that straight off the concert — so the two
     could describe different nights, and did: "Hard Rock Cafe · November 2017", a venue
     from a 1995 show and a date from a 2017 one.

     Naming a night is `cardConcert`'s job and it makes that call once. By the time a
     concert reaches here it IS the answer, and the credit's only remaining job is to
     describe it consistently.

     Measured before removing: the override branch fires on 0 of 58 posts through the
     anchor path, so this changes nothing that is currently correct. It only closes the
     path that produced a show which never happened. */
  return concert.venueNormalized;
}

/**
 * The night the CARD is about — one rule, used by the payload and the renderer alike.
 *
 * 🔴 THEY CHOSE DIFFERENTLY, AND THE ALT TEXT PAID FOR IT.
 * `resolveAnchorConcert` always returns a concert; for a span post it falls through to
 * "earliest by the lead artist", which its own doc calls furniture rather than a claim. The
 * renderer overrode that for a tier-1 card so the credit stack would follow the photograph,
 * and `cardAlt` kept using the payload's answer. Measured on
 * `crowded-house-from-opener-to-headliner`:
 *
 *     the card says   The Wiltern · Los Angeles, CA · May 2023   ← the photograph's night
 *     the alt says    Olympic Velodrome, Carson, 18 September 1993
 *
 * A sighted reader and a screen-reader user were given different shows. That is an
 * accessibility failure before it is a factual one, and it is the same class of bug as the
 * renderer re-deciding tier: two places answering one question.
 *
 * The rule, in one place now:
 *   - a post ABOUT ONE NIGHT (one year, one venue) → that night, always. It is the
 *     subject, and the byline discloses the photograph's own date separately.
 *   - a post about a SPAN carrying a tier-1 photograph → the night it was taken. There is no
 *     subject night to name, and naming an arbitrary one puts the picture and its caption
 *     in disagreement.
 *   - anything else → `resolveAnchorConcert`.
 */
export function cardConcert(
  post: LinerNotesPost,
  concerts: Concert[],
  shotOn?: string
): Concert | undefined {
  /* 🔴 A `?show=` LINK IS NOT THE TEST FOR "IS THIS ABOUT ONE NIGHT". It is the test for
     "does setlist.fm have this night", which is a different question with a different
     answer on 12 of 58 posts.

     `the-brian-setzer-orchestra-days-after-the-bends-dropped` names one year and one venue
     — Hard Rock Cafe, 1995, days after The Bends dropped. It is as single-night as a post
     gets. It carries no `?show=` link only because no setlist exists for a 1995 club show,
     and that absence read as "span", so the card followed a 2017 photograph and announced
     a Hard Rock Cafe show in November 2017. That show never happened.

     The post's own data answers the question directly: one year and one venue is one night.
     Ask that, and the setlist's existence stops deciding what the card is about. */
  const singleNight = post.years?.length === 1 && post.venues?.length === 1;

  /* 🔴 …AND SINCE THE STORY PIPELINE, A `?show=` LINK IS NO TEST AT ALL (2026-12-17).
     `buildLinks` gives every story note setlist links for the newest nights it names — 24 of
     27 notes carry one, most of them about many nights. Reading the first link as "the
     subject night" sent the card's venue and date to one show while the photograph came
     from another: `eight-years-of-shows-around-washington` printed an Umphrey's McGee night
     in 2024 under a Gary Numan frame bylined 9 December 2017. The link still names the
     night for a single-night post, which `resolveAnchorConcert` below reads first. */
  if (!singleNight && shotOn) {
    const thatNight = concerts.find((c) => c.date === shotOn);
    if (thatNight) return thatNight;
  }
  return resolveAnchorConcert(post, concerts);
}

export function buildCredit(
  post: LinerNotesPost,
  concert: Concert,
  sources: PayloadSources
): PayloadCredit {
  const artists = post.artists
    .map((slug) => sources.artistsMetadata[slug]?.name ?? displayFromSlug(slug))
    .filter(Boolean);

  const venueMeta = sources.venuesMetadata[resolveVenueSlug(post, concert)];

  return {
    artists: artists.length ? artists : [concert.headliner],
    onCard: actsOnCard(post, concert, sources),
    // Most posts have no track. The meta stack must not look short when it is
    // absent — it renders three lines or two, and two is the common case.
    song: post.audio?.role === "subject" ? post.audio.trackName : undefined,
    venue: venueMeta?.name ?? concert.venue,
    city: venueMeta?.city ?? concert.city,
    region: regionLabel(venueMeta?.state).label || undefined,
    date: concert.date,
  };
}

/**
 * The acts the card names: the post's acts that played the card's night, the photographed
 * one first. Undefined when none of them did, and the card falls back to the post's list.
 *
 * The photographed act leads even when the note never names it: the byline is about it and
 * it is the face in the frame, so a card that names someone else is a false credit.
 */
export function actsOnCard(
  post: LinerNotesPost,
  concert: Concert,
  sources: PayloadSources
): string[] | undefined {
  const bill = [concert.headlinerNormalized, ...(concert.openers ?? []).map(normalizedOpener)];
  const pictured = post.image?.source === "show" && post.image.shotOn === concert.date ? post.image.ref : undefined;
  const slugs = [...new Set([...(pictured ? [pictured] : []), ...post.artists])]
    .filter((slug) => bill.includes(slug));
  if (!slugs.length) return undefined;
  return slugs.map((slug) =>
    slug === concert.headlinerNormalized
      ? sources.artistsMetadata[slug]?.name ?? concert.headliner
      : sources.artistsMetadata[slug]?.name ?? displayFromSlug(slug)
  );
}

/** Last resort only: every artist in the archive has metadata, but a rename can race it. */
function displayFromSlug(slug: string): string {
  return slug
    .split("-")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}

// ── Media ────────────────────────────────────────────────────────────────────

/**
 * Alt text is required, never optional — so it is never `post.image.alt ?? ""`.
 *
 * The stored alt describes the *source photograph* ("Born to Kill"), which is
 * accurate for the artist scene and useless as the alt for a social card that
 * also carries a headline. What ships describes the card.
 *
 * 🔴 "Card reads:" MUST QUOTE THE HOOK. The card sets `payload.hook` in display
 * type (render-card.ts) and the headline appears on it nowhere at all — so this
 * spent every post to date telling a screen-reader user the card said something
 * it did not. Sighted readers got "Tract housing stands where 16 summer nights
 * used to echo"; everyone else was read the headline instead. The headline is
 * the fallback only because a post with no authored copy renders no card either,
 * which makes the branch unreachable rather than merely unlikely.
 */
export function cardAlt(post: LinerNotesPost, credit: PayloadCredit): string {
  const subject = post.image?.alt?.trim();
  const acts = credit.onCard ?? credit.artists;
  const names = acts.join(", ");
  const base = `${names} at ${credit.venue}, ${credit.city}, ${formatDate(credit.date)}.`;
  const overlay = ` Card reads: ${post.social?.hook?.trim() || post.headline}.`;

  // The stored alt is usually an album title, which adds real information. It
  // is sometimes just the artist's name, which would read "Nile Rodgers. Nile
  // Rodgers, Duran Duran at…" — a stutter for anyone actually listening to it.
  const redundant =
    !subject ||
    subject === names ||
    acts.some((a) => a.toLowerCase() === subject.toLowerCase());

  return redundant ? `${base}${overlay}` : `${subject}. ${base}${overlay}`;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const month = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ][(m ?? 1) - 1];
  return `${d} ${month} ${y}`;
}

/**
 * Where the card line names a show the card is not showing.
 *
 * 🔴 THE HOOK SITS DIRECTLY ABOVE ONE NIGHT'S ACT, VENUE AND DATE, so a reader takes it to be
 * about that night. `three-long-gaps-and-the-busy-year-after-the-third` went out on 2026-12-17
 * with a sentence about three separate gaps over a single Hollywood Bowl night, and four queued
 * notes were measured the same day with a hook about one night over a card of another: Garbage
 * at the 9:30 Club in 2015 over the Shrine in 2019, Social Distortion on the Cal State
 * Fullerton quad in 1990 over The Belasco in 2024, the Rose Bowl in 1988 over the Kia Forum in
 * 2023, and Depeche Mode over Alison Moyet.
 *
 * Two tests, both measured against all 27 notes before they were adopted:
 *   - the hook names one of the note's venues that is not the card's
 *   - the hook names acts from the note and none of them is on the card
 * A year test was tried and dropped: "in 1985 … forty years later" is a fine hook over the
 * later night, and it held good posts. A span hook that names no single venue or act passes,
 * which is right: "fifteen shows at Pacific Amphitheatre" over one of the fifteen is true.
 *
 * Names are matched case-insensitively, with a leading "The " dropped ("the Rose Bowl").
 */
export function hookOffCard(
  hook: string,
  card: { acts: string[]; venue: string },
  note: { acts: string[]; venues: string[] }
): string[] {
  const bare = (name: string) => name.replace(/^the\s+/i, "").toLowerCase();
  const names = (name: string) => {
    const n = bare(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${n}($|[^a-z0-9])`, "i").test(hook);
  };
  const problems: string[] = [];
  for (const venue of new Set(note.venues)) {
    if (bare(venue) !== bare(card.venue) && names(venue)) {
      problems.push(`the hook names ${venue}, but the card shows ${card.venue}`);
    }
  }
  const named = [...new Set(note.acts)].filter(names);
  if (named.length && !named.some((a) => card.acts.some((c) => bare(c) === bare(a)))) {
    problems.push(`the hook names ${named.join(", ")}, but the card shows ${card.acts.join(", ")}`);
  }
  return problems;
}

// ── Payload ──────────────────────────────────────────────────────────────────

/**
 * The night the owner picked for the card (`social.cardNight`), and the picture to draw for it.
 *
 * His own photograph when the note's picture is from that night; otherwise the venue's photo,
 * which is a sourced image and carries no byline. The note keeps its own picture on the site:
 * only the card changes. Undefined night with a reason when the date is not one of the note's
 * shows, because a card for a night the note never mentions is the failure this exists to end.
 */
export function pickedCardNight(
  post: LinerNotesPost,
  sources: Pick<PayloadSources, "concerts" | "venuesMetadata">
): { concert?: Concert; image?: LinerNotesPost["image"]; reason?: string } {
  const date = post.social?.cardNight;
  if (!date) return {};
  const onDate = sources.concerts.filter((c) => c.date === date);
  /* One of the NOTE's shows: its venue and one of its acts on the bill. A venue match alone
     accepted a Beach Boys night at Pacific Amphitheatre on a Garbage note (QA, 2026-12-18). */
  const concert = onDate.find(
    (c) =>
      post.venues.includes(c.venueNormalized) &&
      (post.artists.includes(c.headlinerNormalized) || (c.openers ?? []).some((o) => post.artists.includes(normalizedOpener(o) ?? "")))
  );
  if (!concert) return { reason: `card night ${date} is not one of the note's shows` };
  if (post.image?.shotOn === date) return { concert, image: post.image };
  const url = getVenueImageUrl(concert.venueNormalized, { venuesMetadata: sources.venuesMetadata } as unknown as ImageSources);
  if (!url) return { concert, reason: `card night ${date}: no photo of ${concert.venue}` };
  const name = sources.venuesMetadata[concert.venueNormalized]?.name ?? concert.venue;
  return { concert, image: { url, alt: name, source: "venue", ref: concert.venueNormalized } };
}

export function buildPayload(
  original: LinerNotesPost,
  sources: PayloadSources
): SyndicationPayload {
  const reasons: string[] = [];
  const exists = sources.cardExists ?? ((p: string) => existsSync(join(ROOT, p)));

  /* A picked card night swaps the picture the CARD draws, nothing else. Everything below that
     reads `post.image` — provenance, crop, byline, alt — then describes that picture. */
  const picked = pickedCardNight(original, sources);
  if (picked.reason) reasons.push(picked.reason);
  const post: LinerNotesPost = picked.image ? { ...original, image: picked.image } : original;

  const concert = picked.concert ?? cardConcert(post, sources.concerts, post.image?.shotOn);
  const credit: PayloadCredit = concert
    ? buildCredit(post, concert, sources)
    : { artists: [], venue: "", city: "", date: "" };
  // An explicit hold, checked before anything else can make it eligible. The
  // kill switch stops a run; this stops one post, forever, for a stated reason.
  if (post.doNotSyndicate) reasons.push(`held: ${post.doNotSyndicate}`);

  // The same judgement, made mechanically. `doNotSyndicate` catches the cases
  // someone thought of in advance; this catches the ones nobody did — a note
  // whose subject has played again since it was written, so its counts and its
  // "last time" framing have quietly stopped being true. Blocking rather than
  // correcting is deliberate and matches the kill switch: a post that cannot be
  // verified does not go out, and the note is repaired at the source with
  // `generate:liner-notes -- --pick`.
  reasons.push(...describeStaleFacts(staleFacts(post, sources.concerts, sources.today)));
  // A note never goes out ahead of a show it is about, or dated before one.
  reasons.push(...showDateConflicts(post, sources.concerts, sources.today ?? localTime(new Date()).day));
  if (!concert) reasons.push("no concert resolves for the credit stack");
  if (concert && post.social?.hook) {
    reasons.push(
      ...hookOffCard(
        post.social.hook,
        { acts: credit.onCard ?? credit.artists, venue: credit.venue },
        {
          acts: credit.artists,
          venues: post.venues.map((slug) => sources.venuesMetadata[slug]?.name).filter((n): n is string => Boolean(n)),
        }
      )
    );
  }

  // ── Text: authored, never derived ──────────────────────────────────────
  const social = post.social;
  if (!social) {
    reasons.push("no authored social text (post predates the syndication stage)");
  } else {
    if (!social.hook?.trim()) reasons.push("empty hook");
    else if (graphemeLength(social.hook) > HOOK_MAX) reasons.push(`hook ${graphemeLength(social.hook)} chars (max ${HOOK_MAX})`);
    if (!social.caption?.trim()) reasons.push("empty caption");
    else if (graphemeLength(social.caption) > CAPTION_MAX) reasons.push(`caption ${graphemeLength(social.caption)} chars (max ${CAPTION_MAX})`);
    if (social.beats) {
      if (social.beats.length < BEATS_MIN || social.beats.length > BEATS_MAX) {
        reasons.push(`${social.beats.length} beats (want ${BEATS_MIN}–${BEATS_MAX})`);
      }
      const over = social.beats.filter((b) => graphemeLength(b) > HOOK_MAX);
      if (over.length) reasons.push(`${over.length} beat(s) over ${HOOK_MAX} chars`);
    }
  }

  // ── Media: never bare type ─────────────────────────────────────────────
  const media: MediaAsset[] = [];
  const provenance = classifyImageUrl(post.image?.url);
  const path = cardPath(post.slug);

  if (!provenance) {
    reasons.push(`unclassified image host: ${hostOf(post.image?.url)}`);
  } else if (!exists(path)) {
    /* Not a failure at THIS point in a real run — the card is drawn after selection, so it
       cannot exist yet. `renderSelected` in run.ts re-checks and drops anything that failed
       to draw, with its own reason. The guard moved; it did not go away, and a post with no
       renderable card still never reaches a channel.

       `cardExists` is injected by the run for exactly this, and defaults to a real
       filesystem check so every other caller — tests, one-off scripts — behaves as before. */
    reasons.push(`card not rendered: ${path}`);
  } else if (post.image?.cardFallback) {
    // The card exists and the URL classifies fine, but the image could not be
    // fetched when it was rendered — so the card is type on a solid ground.
    // That is bare type, and the source URL gives no hint of it.
    reasons.push("card fell back to a solid ground — bare type");
  } else {
    const asset: MediaAsset = {
      role: "card",
      aspect: "4:5",
      path,
      sourceUrl: post.image!.url,
      alt: cardAlt(post, credit),
      tier: provenance.tier,
      source: provenance.source,
    };
    // Tier 1 only, and only when the owner drew one. An absent box is not {0,0,1,1} — the
    // renderer must be able to tell "unreviewed" from "cropped to the full frame".
    if (post.image?.crop) asset.crop = { ...post.image.crop };
    // Tier 1 ONLY. The absence on tiers 2 and 3 is what makes the rubric
    // visible, so this is never filled in "for consistency".
    if (provenance.tier === 1 && post.image?.credit) asset.byline = post.image.credit;
    media.push(asset);
  }

  // "Never bare type" as the last gate. Exactly one reason is recorded: the
  // earlier branches already said *why* there is no asset, and repeating
  // "no publishable media" after "card not rendered" tells an operator nothing
  // they did not already know.
  const publishable = media.filter(isPublishableTier);
  if (media.length && !publishable.length) {
    reasons.push("only a generic site fallback image — below the tier-3 floor");
  }
  // Belt and braces rather than the common case: `media` is only empty when a
  // branch above already recorded why, and repeating "no publishable media"
  // after "card not rendered" tells an operator nothing new.
  if (!publishable.length && !reasons.length) {
    reasons.push("no publishable media — never bare type");
  }

  const tags = concert
    ? entityTags({
        artists: credit.artists,
        /* EVERY venue the post covers, anchor first. `credit.venue` alone meant a post about
           three venues could only ever surface under one of them. Display names, resolved
           through venuesMetadata the same way the credit stack resolves its own. */
        venues: [
          credit.venue,
          ...post.venues
            .map((slug) => sources.venuesMetadata[slug]?.name)
            .filter((name): name is string => Boolean(name) && name !== credit.venue),
        ],
        city: credit.city,
        date: credit.date,
        genre: concert.genre,
      })
    : [];

  return {
    slug: post.slug,
    kind: "liner-note",
    category: post.category,
    hook: social?.hook ?? "",
    ...(social?.beats?.length ? { beats: social.beats } : {}),
    caption: social?.caption ?? "",
    credit,
    // Slugs straight off the record, never re-derived from the display names
    // in `credit` — see the note on `refs` in types.ts for the 23 artists that
    // do not survive the round trip and the two that collide.
    refs: {
      artists: post.artists,
      venue: concert ? resolveVenueSlug(post, concert) : undefined,
    },
    url: `${SITE_URL}/liner-notes/${post.slug}`,
    linkText: LINK_TEXT.linerNote,
    media: publishable,
    tags,
    eligible: reasons.length === 0,
    ineligibleReasons: reasons,
  };
}

// ── On This Day ──────────────────────────────────────────────────────────────

/**
 * The second stream, on the SAME canonical payload (#333).
 *
 * This function exists to prove the architecture rather than to extend it:
 * nothing downstream of here knows there are two content streams. No adapter
 * changed, no channel formatting branched, and the ledger keys On This Day
 * rows exactly as it keys liner-note rows. `kind` is the only field that
 * differs, and it is consumed by `withUtm` for campaign attribution — not by
 * any adapter.
 *
 * Where the liner-note builder resolves an anchor concert out of a post that
 * only implies one, On This Day already carries its show. Almost everything
 * here is a read rather than a resolution, which is why it is short.
 */
export function buildOnThisDayPayload(
  post: OnThisDayPost,
  concerts: Concert[] = []
): SyndicationPayload {
  const reasons: string[] = [];

  /* THE FULL BILL, NOT JUST THE HEADLINER. `on-this-day.json` records the headliner only,
     so the openers come from the show itself. They are what the post is often about —
     "Living Colour and Public Enemy opened" — and they are who a mention can reach when the
     headliner has no account (`mentionsForPost`). Absent `concerts`, the payload is exactly
     what it was before: headliner only. */
  const show = concerts.find(
    (c) => c.date === post.showDate && c.headlinerNormalized === post.artistNormalized
  );
  /* THE ACT IN THE FRAME LEADS. The card's display line is `credit.artists[0]`, so an opener's
     photograph under the headliner's name would be a false credit. Everyone stays on the bill. */
  const inFrame = post.photographedOpener;
  const lead = inFrame ? { ...post, artist: inFrame.name } : post;
  const openers = (show?.openers ?? []).filter((o) => normalizeArtistName(o) !== inFrame?.slug);
  const billed = inFrame ? [post.artist, ...openers] : openers;

  /* "Washington, DC", not "Washington" — the same abbreviation the liner-note credit uses.
     The show carries the state; `on-this-day.json` does not. */
  const region = regionLabel(show?.state).label || undefined;

  const credit: PayloadCredit = {
    artists: [lead.artist, ...billed],
    venue: post.venue,
    city: post.city,
    ...(region ? { region } : {}),
    date: post.showDate,
    age: post.age,
    ...(post.also?.length
      ? {
          day: [{ showDate: post.showDate, artist: post.artist, venue: post.venue }, ...post.also]
            .sort((a, b) => a.showDate.localeCompare(b.showDate))
            .map((s) => ({ year: Number(s.showDate.slice(0, 4)), artist: s.artist, venue: s.venue })),
        }
      : {}),
  };

  const social = post.social;
  if (!social) {
    reasons.push("no authored social text");
  } else {
    if (!social.hook?.trim()) reasons.push("empty hook");
    else if (graphemeLength(social.hook) > HOOK_MAX) {
      reasons.push(`hook ${graphemeLength(social.hook)} chars (max ${HOOK_MAX})`);
    }
    if (!social.caption?.trim()) reasons.push("empty caption");
    else if (graphemeLength(social.caption) > CAPTION_MAX) {
      reasons.push(`caption ${graphemeLength(social.caption)} chars (max ${CAPTION_MAX})`);
    }
  }

  const media: MediaAsset[] = [];
  /* 🔴 ON THIS DAY DRAWS THE SAME CARD NOW.
     It used to attach `post.cardPath` — a 1200x630 composited by the legacy sharp + SVG
     path and committed to the repo. That meant two visual identities in one feed: a
     follower would see the frozen `WideSplit` design on a liner note and the old card on an
     On This Day post, an hour apart, from the same account.
     
     Nothing here had to be rebuilt for it. Once the renderer takes a payload instead of a
     post, and once `sourceUrl` says where the photograph comes from, both streams are just
     payloads and the card is drawn the same way for each. That is the refactor paying for
     itself rather than a second implementation.

     `existsSync` is gone for the same reason it went on the liner-notes path: the card is
     drawn after selection, and `renderSelected` re-checks for real. */
  if (!post.imageUrl) {
    reasons.push("no image — never bare type");
  } else {
    media.push({
      role: "card",
      aspect: "4:5",
      path: cardPath(post.slug),
      sourceUrl: post.imageUrl,
      alt: credit.day ? onThisDayListAlt(post.showDate, credit.day) : onThisDayAlt(lead, billed, region),
      tier: post.tier,
      source: post.source,
      // Tier 1 only, for the reason the liner-note path gives: the absence is the point.
      ...(post.crop ? { crop: { ...post.crop } } : {}),
      ...(post.tier === 1 ? { byline: showByline(post.showDate) } : {}),
    });
  }

  const publishable = media.filter(isPublishableTier);
  if (media.length && !publishable.length) {
    reasons.push("only a generic site fallback image — below the tier-3 floor");
  }
  if (!publishable.length && !reasons.length) {
    reasons.push("no publishable media — never bare type");
  }

  return {
    slug: post.slug,
    kind: "on-this-day",
    hook: social?.hook ?? "",
    ...(social?.beats?.length ? { beats: social.beats } : {}),
    caption: social?.caption ?? "",
    credit,
    refs: {
      artists: [
        ...(inFrame ? [inFrame.slug] : []),
        post.artistNormalized,
        ...openers.map(normalizeArtistName),
        ...(post.also ?? []).map((s) => s.artistNormalized),
      ],
      venue: post.venueNormalized,
    },
    url: post.url,
    linkText: post.tier === 1 ? LINK_TEXT.onThisDayPhoto : LINK_TEXT.onThisDay,
    media: publishable,
    tags: entityTags({
      artists: credit.artists,
      // An On This Day post is one night at one venue by construction.
      venues: [post.venue],
      city: post.city,
      // Tagged by the DECADE OF THE SHOW, not of the anniversary. A 1987 show
      // posted in 2027 belongs in #1980s; tagging it #2020s would file the
      // archive's own history under the year someone happened to read it.
      date: post.showDate,
      genre: show?.genre,
    }),
    eligible: reasons.length === 0,
    ineligibleReasons: reasons,
  };
}

/**
 * Alt text for an anniversary card, describing the card rather than the photograph.
 *
 * It reads in the card's own order: how long ago, the artist, the bill, then where. Since
 * 2026-09-26 the card no longer sets the hook (it is already the post text, and printing it
 * twice was the loudest thing about the old post), so the alt no longer quotes it. The rule
 * the liner-notes alt follows is unchanged: say what the card says, nothing more or less.
 */
export function onThisDayAlt(post: OnThisDayPost, openers: string[] = [], region?: string): string {
  const bill = openers.length ? `, with ${joinNames(openers)},` : "";
  const place = region ? `${post.city}, ${region}` : post.city;
  return (
    `${post.age} years ago today: ${post.artist}${bill} at ${post.venue}, ${place}, ` +
    `${formatDate(post.showDate)}.`
  );
}

/** The alt text for a day with several shows: the date, then each show in the order the card lists them. */
export function onThisDayListAlt(showDate: string, day: NonNullable<PayloadCredit["day"]>): string {
  const [dayOfMonth, month] = formatDate(showDate).split(" ");
  return `On this day, ${month} ${dayOfMonth}: ${day.map((s) => `${s.artist} at ${s.venue} in ${s.year}`).join("; ")}.`;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
