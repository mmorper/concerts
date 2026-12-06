/**
 * On This Day: from an approved draft to a published post.
 *
 * A draft in data/social-drafts/ becomes a row in public/data/on-this-day.json
 * only when all of these hold: the owner approved it (`approvedOn`, set by hand
 * on his word, never by a model); it is about the show the archive has on that day; and today is that
 * day. The copy says "today", so a post entered early would go out early and
 * one entered late can only be wrong.
 *
 * The scheduled run does not need an approved draft: without one it publishes the plain post,
 * which is written by code from the archive's records (`autoPost`).
 *
 * Nothing here posts. Syndication reads the store, and only when it is not paused.
 */
import type { SocialDraft } from "../liner-notes/write-social.ts";
import type { BuiltPost } from "./build.ts";
import { plainSocial } from "./plain.ts";
import type { OnThisDayData, OnThisDayPost } from "./types.ts";
import type { Concert } from "../../src/types/concert.ts";

export type ApprovedSocialDraft = SocialDraft & { approvedOn?: string };

/**
 * Throws with the reason when the draft may not be published today.
 *
 * The owner's approval is the gate, as it is for a note: a draft edited by hand is approved
 * without the judge reading it again, so `passed` is not asked for here.
 */
export function checkDraft(draft: ApprovedSocialDraft, built: BuiltPost["post"], today: string): void {
  const day = draft.id.replace(/^otd-/, "");
  if (draft.kind !== "on-this-day" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`"${draft.id}" is not an On This Day draft`);
  if (!draft.approvedOn) throw new Error(`"${draft.id}" has no approvedOn: the owner has not approved this draft`);
  if (day !== today) throw new Error(`"${draft.id}" says "today" about ${day}, and today is ${today}`);
  if (built.slug !== draft.id) throw new Error(`"${draft.id}" does not match the post for this day (${built.slug})`);
  const shows = [built.showDate, ...(built.also ?? []).map(s => s.showDate)].sort();
  if ([...draft.shows].sort().join() !== shows.join()) {
    throw new Error(`"${draft.id}" was written about ${draft.shows.join(", ") || "no show"}, but ${shows.length > 1 ? "the shows" : "the show"} for this day ${shows.length > 1 ? "are" : "is"} ${shows.join(", ")}`);
  }
  if (!draft.hook.trim() || !draft.caption.trim()) throw new Error(`"${draft.id}" has no hook or no caption`);
}

/** The published row: what the archive says about the night, with the approved words. */
export function toPost(draft: ApprovedSocialDraft, built: BuiltPost["post"], cardPath: string, now: string): OnThisDayPost {
  return {
    ...built,
    cardPath,
    social: {
      hook: draft.hook,
      caption: draft.caption,
      ...(draft.beats.length ? { beats: draft.beats } : {}),
      authoredAt: now,
    },
    publishedAt: now,
  };
}

/**
 * The post the scheduled run puts on file for today.
 *
 * The owner's approved draft for the day goes out as he approved it. Any other day gets the
 * plain post (plain.ts). A draft that is on file but may not be used (not approved, or written
 * about another show) is left alone and its reason returned, so the run log says why the
 * plain words went out.
 */
export function autoPost(
  built: BuiltPost["post"],
  concerts: Concert[],
  draft: ApprovedSocialDraft | undefined,
  today: string,
  cardPath: string,
  now: string,
): { post: OnThisDayPost; words: "approved" | "plain"; unused?: string } {
  let unused: string | undefined;
  if (draft) {
    try {
      checkDraft(draft, built, today);
      return { post: toPost(draft, built, cardPath, now), words: "approved" };
    } catch (err) {
      unused = (err as Error).message;
    }
  }
  const post: OnThisDayPost = { ...built, cardPath, social: plainSocial(built, concerts, now), publishedAt: now };
  return { post, words: "plain", ...(unused ? { unused } : {}) };
}

/** The store with this post first, as the file keeps its newest row, replacing an earlier row for the same day. */
export function withPost(store: OnThisDayData, post: OnThisDayPost, now: string): OnThisDayData {
  return { generatedAt: now, posts: [post, ...store.posts.filter(p => p.slug !== post.slug)] };
}
