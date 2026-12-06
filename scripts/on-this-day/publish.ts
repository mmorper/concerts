/**
 * On This Day: from an approved draft to a published post.
 *
 * A draft in data/social-drafts/ becomes a row in public/data/on-this-day.json
 * only when all of these hold: the owner approved it (`approvedOn`, set by hand
 * on his word, never by a model); it is about the show the archive has on that day; and today is that
 * day. The copy says "today", so a post entered early would go out early and
 * one entered late can only be wrong.
 *
 * Nothing here posts. Syndication reads the store, and only when it is not paused.
 */
import type { SocialDraft } from "../liner-notes/write-social.ts";
import type { BuiltPost } from "./build.ts";
import type { OnThisDayData, OnThisDayPost } from "./types.ts";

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

/** The store with this post first, as the file keeps its newest row, replacing an earlier row for the same day. */
export function withPost(store: OnThisDayData, post: OnThisDayPost, now: string): OnThisDayData {
  return { generatedAt: now, posts: [post, ...store.posts.filter(p => p.slug !== post.slug)] };
}
