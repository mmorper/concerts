/**
 * On This Day: the card kept in the repo for a published post.
 *
 * `public/og/on-this-day/<slug>.png`, 1200x630, in the house style. It is the wide card
 * syndication draws for the same post (`render-card.ts`, from `buildOnThisDayPayload`), so a
 * post has one look wherever it is seen: a one-show day leads with the act, a day with
 * several shows leads with the date and lists them.
 *
 * Until late 2026 this file composited its own card with sharp and an SVG, in system type.
 * Syndication had already stopped using that card; this is the same change for the file on disk.
 */
import sharp from "sharp";
import { mkdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { buildOnThisDayPayload } from "../syndication/payload.ts";
import type { OnThisDayPost } from "./types.ts";
import type { Concert } from "../../src/types/concert.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CARD_DIR = join(ROOT, "public", "og", "on-this-day");

/** Repo-relative, as `OnThisDayPost.cardPath` records it. */
export function cardPath(slug: string): string {
  return `public/og/on-this-day/${slug}.png`;
}

/**
 * Draws the card and returns its repo-relative path.
 *
 * Throws when the post has no picture or the picture cannot be read: a card of bare type is
 * not published, and the caller stops the day rather than write one.
 */
export async function renderCard(post: OnThisDayPost, concerts: Concert[]): Promise<string> {
  const { renderCard: draw, FORMATS } = await import("../syndication/render-card.ts");
  const { launchBrowser } = await import("../utils/launch-browser.ts");
  const payload = buildOnThisDayPayload(post, concerts);
  const browser = await launchBrowser();
  try {
    const drawn = await draw(payload, browser, FORMATS.wide);
    mkdirSync(CARD_DIR, { recursive: true });
    await sharp(readFileSync(drawn.path)).png().toFile(join(ROOT, cardPath(post.slug)));
    return cardPath(post.slug);
  } finally {
    await browser.close();
  }
}
