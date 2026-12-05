/**
 * Agentic Liner Notes — Image refresh & validation
 *
 * Published posts used to hold a frozen third-party image URL. Google Places
 * photo URLs are revoked without warning when the underlying photo is
 * unpublished from a place listing, so a post could render a broken image
 * indefinitely with nothing to detect or repair it (#252).
 *
 * This stage runs over *every* post on every pipeline run and:
 *
 *   1. Backfills `image.ref` on posts written before the field existed.
 *   2. Re-resolves `image.url` from `image.ref` against the current
 *      venues/artists metadata, which self-heal on the weekly data refresh.
 *   3. Validates remote URLs with a HEAD request and, if one is definitively
 *      dead, walks the post's own artists/venues for a live alternative before
 *      settling for the local placeholder.
 *
 * Step 3 hits the image CDNs directly, not the Google Places API — no API key,
 * no quota, no billing.
 */

import type { LinerNotesPost, PostImage } from "../../src/types/liner-notes.ts";
import {
  PLACEHOLDER_IMAGE_URL,
  PLACE_FORWARD_DETECTORS,
  VENUE_SUBJECT_DETECTORS,
  STORY_DETECTOR,
  getAlbumArt,
  getShowAsset,
  getVenueImageUrl,
  inferRef,
  resolveImageUrl,
  showByline,
  upsizeAppleMusicUrl,
  type ImageSources,
} from "./image-refs.ts";
import { checkUrl } from "../utils/url-health.ts";

const HEAD_CONCURRENCY = 8;

export interface RefreshOptions {
  /** HEAD-check remote URLs. Disable for offline/dry runs. */
  validate?: boolean;
  /** Emit per-post detail rather than just the summary. */
  verbose?: boolean;
}

export interface RefreshResult {
  posts: number;
  backfilled: number;
  reresolved: number;
  repaired: number;
  fellBack: number;
  /** Definitively-dead URLs found, as `slug: url` — surfaced in the run log. */
  deadUrls: string[];
  /** Posts promoted from a sourced image to the archive's own photography. */
  upgraded: number;
  /** Slugs whose image URL changed, so callers can regenerate derived assets. */
  changedSlugs: string[];
  /**
   * Posts whose photograph and byline disagree about the capture date.
   *
   * Should always be empty. Non-empty means a card would print a false claim about when a
   * photograph was taken, which the different-night rule depends on being true.
   */
  mismatched: string[];
}

/**
 * Promote a published post to the archive's own photography when one now exists.
 *
 * 🔴 WITHOUT THIS THE ORDERING FIX ONLY REACHES FUTURE POSTS. `resolveImage` decides tier
 * at CURATE time, and nothing re-runs it: `refreshPostImages` re-resolves `url` from `ref`
 * but never revisits `source`, and its repair path offers album, artist and venue only. So
 * a post published before its show was culled keeps a press shot forever, however good the
 * photograph that arrived later. The archive gains photography retroactively — that is the
 * normal case, not the exception, with 6 of 184 shows covered so far.
 *
 * The rule is `resolveImage`'s, applied to a post rather than a finding:
 *   - never over the archive's own tier-1 image (there is nothing to upgrade)
 *   - never on a venue-subject post, where an artist photograph is the wrong subject
 *   - never when the act has no published photograph, which is most acts
 *
 * `ref` stays the ARTIST, so the choice keeps improving: mark a better hero later and the
 * post picks it up on the next run, exactly as every other source self-heals.
 */
/**
 * Give a venue-subject post its venue photograph, once one exists.
 *
 * 🔴 TEN OF TEN VENUE POSTS CARRIED AN ALBUM COVER. `resolveImage` asks for the venue image
 * first on these — the detector sets `suggestedImage: { type: "venue" }` — but when Places
 * had no photo for that venue yet it fell through to album art, and NOTHING revisits
 * `source` afterwards. Venue photos arrive on the weekly metadata refresh, months after a
 * post is written, so the fall-through is permanent by default.
 *
 * The tell was in the data: `kia-forum-5-shows-over-3-decades` carries `alt: "Kia Forum"`
 * over an Erasure album cover. The alt already described an image that was not there.
 *
 * Same shape of bug as [[upgradeToOwnPhotography]] and the same fix — the pipeline decides
 * once at curate time and needs a step that re-asks the question when the answer changes.
 */
export function upgradeVenuePosts(
  posts: LinerNotesPost[],
  sources: ImageSources,
  verbose = false
): string[] {
  const upgraded: string[] = [];

  for (const post of posts) {
    // Only where the SUBJECT is a place. An artist post with a venue photo is the wrong
    // subject, which is the mirror of the gate in `upgradeToOwnPhotography`.
    if (!PLACE_FORWARD_DETECTORS.has(post.detector)) continue;
    /* Skip only a venue image that is already of the RIGHT venue. Skipping every venue
       image meant a post that had once been given the WRONG one was never re-asked — the
       same decided-once-never-revisited shape this whole function exists to correct. The
       Kia Forum photograph on a post about Irvine Meadows survived a refresh because of
       this line. */
    if (post.image?.source === "venue" && post.image.ref === post.venues[0]) continue;
    /* Never over the archive's own photography. Personal beats sourced, and a venue post
       that somehow reached tier 1 has earned it. */
    if (post.image?.source === "show") continue;

    /* 🔴 THE PHOTOGRAPH MUST BE OF THE VENUE THE CARD NAMES.

       This used to take the first venue in the list that HAPPENED to have a photo, which
       is a different question. `my-west-coast-chapter-26-concerts-over-11-years` lists
       sixteen venues; the card names Irvine Meadows, which is tract housing now and has no
       Places photo, so the loop walked on and found the Kia Forum. The card then printed
       "Irvine Meadows · Irvine, CA · October 1988" over an unmistakable photograph of the
       Forum Club entrance.

       That is not a weak image. It is a photograph of a building the post is not about,
       captioned with the name of one it is — the same fabrication as a byline naming the
       wrong night, in the one element a reader takes in first.

       `post.venues[0]` IS the card's venue on all 10 venue-subject posts, measured. When it
       has no photograph the post keeps its sourced image rather than borrowing another
       venue's: a weaker picture is recoverable, a wrong one is not. */
    const slug = post.venues[0];
    if (!slug) continue;

    const url = getVenueImageUrl(slug, sources);
    if (!url) {
      /* The card's venue has no photograph — Irvine Meadows is tract housing, Universal
         Amphitheater was demolished. Declining to UPGRADE is not the same as leaving a
         wrong image in place: a post already showing a DIFFERENT venue's photograph keeps
         showing it, and that is the state this whole change exists to end.

         So drop to a sourced image instead. An album cover on a venue post is a weak
         picture; a photograph of the wrong building under the right name is a false one. */
      const showing = post.image;
      if (showing?.source !== "venue" || showing.ref === slug) continue;

      const fallback = candidates(post, sources).find((c) => c.source !== "venue");
      if (!fallback) continue;

      post.image = { ...fallback, alt: sources.artistsMetadata[fallback.ref!]?.name ?? fallback.alt };
      upgraded.push(post.slug);
      if (verbose) {
        console.log(
          `   ↧ ${post.slug}: dropped the ${showing.ref} photograph — the card names ${slug}, which has none`
        );
      }
      continue;
    }
    post.image = {
      url,
      alt: sources.venuesMetadata[slug]?.name ?? post.image.alt,
      source: "venue",
      ref: slug,
    };
    upgraded.push(post.slug);
    if (verbose) console.log(`   ⬆ ${post.slug}: upgraded to the venue photograph of ${slug}`);
  }

  return upgraded;
}

export function upgradeToOwnPhotography(
  posts: LinerNotesPost[],
  sources: ImageSources,
  verbose = false
): string[] {
  const upgraded: string[] = [];

  for (const post of posts) {
    if (post.image?.source === "show") continue;
    if (VENUE_SUBJECT_DETECTORS.has(post.detector)) continue;
    // A story's picture comes from the nights it is about. A photograph of the
    // same act on another night would put the wrong date under it.
    if (post.detector === STORY_DETECTOR) continue;

    const lead = post.artists[0];
    if (!lead) continue;

    const asset = getShowAsset(lead, sources);
    if (!asset?.url) continue;

    post.image = {
      url: asset.url,
      // The stored alt describes the SOURCE image — "Album art", or an artist name for a
      // press shot. It cannot survive a change of photograph.
      alt: sources.artistsMetadata[lead]?.name ?? post.image.alt,
      source: "show",
      ref: lead,
      credit: showByline(asset.date),
      shotOn: asset.date,
      ...(asset.crop ? { crop: { ...asset.crop } } : {}),
    };
    upgraded.push(post.slug);
    if (verbose) console.log(`   ⬆ ${post.slug}: upgraded to our own photograph of ${lead}`);
  }

  return upgraded;
}

/** Candidate images for a post, best first, used when its own ref goes dead. */
function candidates(post: LinerNotesPost, sources: ImageSources): PostImage[] {
  const out: PostImage[] = [];
  const primaryArtist = post.artists[0];

  if (primaryArtist) {
    const art = getAlbumArt(primaryArtist, undefined, sources);
    if (art) {
      out.push({
        url: upsizeAppleMusicUrl(art),
        alt: post.image.alt,
        source: "album",
        ref: primaryArtist,
      });
    }
  }
  for (const artist of post.artists) {
    const url = sources.artistsMetadata[artist]?.image;
    if (url) out.push({ url, alt: post.image.alt, source: "artist", ref: artist });
  }
  for (const venue of post.venues) {
    const url = getVenueImageUrl(venue, sources);
    if (url) out.push({ url, alt: post.image.alt, source: "venue", ref: venue });
  }
  return out;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Refresh every post's image in place. Returns counters for the run log.
 */
export async function refreshPostImages(
  posts: LinerNotesPost[],
  sources: ImageSources,
  options: RefreshOptions = {}
): Promise<RefreshResult> {
  const { validate = true, verbose = false } = options;
  const result: RefreshResult = {
    posts: posts.length,
    backfilled: 0,
    reresolved: 0,
    repaired: 0,
    fellBack: 0,
    upgraded: 0,
    deadUrls: [],
    changedSlugs: [],
    mismatched: [],
  };

  /* Upgrade BEFORE re-resolving. An upgraded post's URL is already current, and running it
     through the re-resolve step afterwards would count it twice. Its slug still has to
     reach `changedSlugs` — the OG card is skipped when a PNG already exists, so a post that
     changed photographs would otherwise keep the card composited from the old one. */
  const upgraded = [
    ...upgradeToOwnPhotography(posts, sources, verbose),
    // AFTER the tier-1 pass, which skips venue posts entirely — so these cannot collide.
    ...upgradeVenuePosts(posts, sources, verbose),
  ];
  result.upgraded = upgraded.length;
  result.changedSlugs.push(...upgraded);

  // ── Steps 1 & 2: backfill refs, then re-resolve URLs (local, no network) ──
  for (const post of posts) {
    const image = post.image;
    if (!image || image.source === "placeholder") continue;

    if (!image.ref) {
      const ref = inferRef(image, post, sources);
      if (ref) {
        image.ref = ref;
        result.backfilled++;
      }
    }

    const fresh = resolveImageUrl(image, sources);
    if (fresh && fresh !== image.url) {
      if (verbose) console.log(`   ↻ ${post.slug}: re-resolved ${image.source} image`);
      image.url = fresh;
      /* 🔴 A NEW URL ON A SHOW IMAGE IS A NEW PHOTOGRAPH, AND THE FIELDS BESIDE IT DESCRIBE
         THE OLD ONE.

         `credit`, `shotOn` and `crop` are all statements about a specific frame. Moving the
         URL and leaving them is how `social-distortion-14-more-2018-festival-bill` — a post
         about the 2018 festival — came to carry the 2024-12-06 photograph with
         "Mike Morper · 28 October 2018" burned into the card. The byline then asserts the
         photograph was taken on the night the post is about, which is the fabricated-memory
         failure the different-night rule exists to prevent, produced by the machinery meant
         to prevent it. The capture date IS the disclosure; a stale one inverts it.

         The crop is the other half and the more dangerous one: coordinates measured on one
         frame, applied to another, point somewhere arbitrary. That is the beheaded subject
         #352 is about.

         Only `show` needs this. For `venue` a changed URL is the SAME photograph at a new
         address — Google rotates the resource name — so its byline and crop must survive,
         and re-deriving them there would be the opposite bug. */
      if (image.source === "show" && image.ref) {
        const asset = getShowAsset(image.ref, sources);
        // Guard on identity, not existence: if the resolver and the index disagree about
        // which frame this is, the safe answer is to leave the old fields alone rather than
        // describe the new photograph with a third frame's metadata.
        if (asset?.url === fresh) {
          image.credit = showByline(asset.date);
          image.shotOn = asset.date;
          if (asset.crop) image.crop = { ...asset.crop };
          else delete image.crop;
        }
      }
      result.reresolved++;
      result.changedSlugs.push(post.slug);
    }
  }

  /* ── The assertion, because a stage that cannot be wrong invisibly is worth the two lines
     ────────────────────────────────────────────────────────────────────────────────────
     Every published still is named `<date>-<act>-NN.jpg`, so a show image carries its own
     capture date twice: once in the filename and once in `shotOn`. They must agree, and
     when they do not the byline on the card is a false claim about a photograph.

     This is what caught the bug above, after it had already written six posts. It costs one
     pass over 58 posts. */
  for (const post of posts) {
    const image = post.image;
    if (image?.source !== "show" || !image.url || !image.shotOn) continue;
    const named = image.url.match(/\/images\/shows\/(\d{4}-\d{2}-\d{2})-/)?.[1];
    if (named && named !== image.shotOn) {
      result.mismatched.push(post.slug);
      console.warn(
        `   ⚠️  ${post.slug}: image is from ${named} but the byline says ${image.shotOn} — ` +
          `the card would claim the wrong capture date`
      );
    }
  }

  if (!validate) return result;

  // ── Step 3: validate, and repair anything definitively dead ──────────────
  const checkable = posts.filter((p) => p.image?.url);
  const health = await mapLimit(checkable, HEAD_CONCURRENCY, (p) => checkUrl(p.image.url));

  const broken = checkable.filter((_, i) => health[i] === "dead");
  for (const post of broken) {
    result.deadUrls.push(`${post.slug}: ${post.image.url}`);

    let repaired = false;
    for (const candidate of candidates(post, sources)) {
      if (candidate.url === post.image.url) continue;
      if ((await checkUrl(candidate.url)) !== "ok") continue;
      post.image = { ...candidate, alt: post.image.alt };
      result.repaired++;
      result.changedSlugs.push(post.slug);
      repaired = true;
      if (verbose) {
        console.log(`   ✓ ${post.slug}: repaired via ${candidate.source} "${candidate.ref}"`);
      }
      break;
    }

    if (!repaired) {
      post.image = { url: PLACEHOLDER_IMAGE_URL, alt: post.image.alt, source: "placeholder" };
      result.fellBack++;
      result.changedSlugs.push(post.slug);
      if (verbose) console.log(`   ⚠ ${post.slug}: no live image, using placeholder`);
    }
  }

  return result;
}
