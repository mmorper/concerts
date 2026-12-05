/**
 * The share card for a story note, in the house style.
 *
 * The plain card `og-image.ts` draws (white sans type over a darkened photo)
 * is not the archive's look. The look is the wide split the social cards use:
 * the photograph in a square on the left with its credit, and on the right the
 * act, the line in Playfair, the place and month, and the wordmark. This draws
 * a story note's share card with that same renderer, so a note's link preview
 * and its social card are one design.
 *
 * What goes on the card:
 *   - the line is the note's headline, which the owner approved
 *   - the act, place and month are those of the night the photograph was
 *     taken, because the credit under the picture names that night and a card
 *     that names another one beside it contradicts itself
 */
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { LinerNotesPost } from "../../src/types/liner-notes.ts";
import type { SyndicationPayload, PayloadCredit } from "../syndication/types.ts";
import { buildPayload, type PayloadSources } from "../syndication/payload.ts";
import { regionLabel } from "../syndication/region.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OG_DIR = join(ROOT, "public", "og", "liner-notes");

/** The card's inputs for a story note. Throws when the note has no picture to draw from. */
export function storyCardPayload(post: LinerNotesPost, sources: PayloadSources): SyndicationPayload {
  // The hold keeps a story off social channels; it does not stop its own share card.
  const { doNotSyndicate: _held, ...free } = post;
  const payload = buildPayload(free as LinerNotesPost, { ...sources, cardExists: () => true });
  if (!payload.media.some(m => m.role === "card")) throw new Error(`${post.slug}: no picture to draw a card from`);

  const night = post.image?.shotOn ? sources.concerts.find(c => c.date === post.image!.shotOn) : undefined;
  let credit: PayloadCredit = payload.credit;
  if (night) {
    const venue = sources.venuesMetadata[night.venueNormalized];
    const act = post.image?.ref ? sources.artistsMetadata[post.image.ref]?.name : undefined;
    const region = regionLabel(venue?.state ?? night.state).label || undefined;
    credit = {
      artists: [act ?? night.headliner],
      venue: venue?.name ?? night.venue,
      city: venue?.city ?? night.city,
      ...(region ? { region } : {}),
      date: night.date,
    };
  } else {
    // A venue picture has no night of its own, so the card names the night the
    // payload settled on. Its act line is that night's bill, narrowed to who
    // the headline names: every act the note mentions, set beside one night's
    // place and month, would put acts on a bill they never played.
    const anchor = sources.concerts.find(c => c.date === credit.date);
    if (anchor) {
      const bill = [anchor.headliner, ...(anchor.openers ?? [])];
      const headed = bill.filter(name => post.headline.includes(name));
      credit = { ...credit, artists: headed.length ? headed : [anchor.headliner] };
    }
  }
  return { ...payload, hook: post.headline, credit };
}

/** Draws the card over `public/og/liner-notes/<slug>.png`. */
export async function renderStoryCard(post: LinerNotesPost, sources: PayloadSources): Promise<string> {
  const { renderCard, FORMATS } = await import("../syndication/render-card.ts");
  const { launchBrowser } = await import("../utils/launch-browser.ts");
  const payload = storyCardPayload(post, sources);
  const browser = await launchBrowser();
  try {
    const drawn = await renderCard(payload, browser, FORMATS.wide);
    const out = join(OG_DIR, `${post.slug}.png`);
    mkdirSync(OG_DIR, { recursive: true });
    await sharp(readFileSync(drawn.path)).png().toFile(out);
    return out;
  } finally {
    await browser.close();
  }
}

// Redraw every story note's card, or the ones named: tsx scripts/liner-notes/story-card.ts [slug ...]
if (process.argv[1]?.endsWith("story-card.ts")) {
  const read = <T,>(rel: string) => JSON.parse(readFileSync(join(ROOT, "public", "data", rel), "utf8")) as T;
  const wanted = process.argv.slice(2);
  const sources = {
    concerts: read<{ concerts: PayloadSources["concerts"] }>("concerts.json").concerts,
    artistsMetadata: read<PayloadSources["artistsMetadata"]>("artists-metadata.json"),
    venuesMetadata: read<PayloadSources["venuesMetadata"]>("venues-metadata.json"),
  };
  const posts = read<{ posts: LinerNotesPost[] }>("liner-notes.json").posts
    .filter(p => (wanted.length ? wanted.includes(p.slug) : p.detector === "story"));
  for (const post of posts) {
    try {
      await renderStoryCard(post, sources);
      console.log(`drawn    ${post.slug}`);
    } catch (err) {
      console.log(`skipped  ${post.slug}: ${(err as Error).message}`);
    }
  }
}
