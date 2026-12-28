/**
 * Instagram adapter (#334).
 *
 * The card is the post; the caption is a footnote. Everything that decides what the post
 * says has already happened before this file sees a payload — this only turns a finished
 * payload into Instagram's request shape (spec: docs/specs/future/global-instagram-syndication.md).
 *
 * What is different from Bluesky and Mastodon:
 *
 * - **The image goes by URL.** The Graph API fetches `image_url` itself, so the card is put
 *   on public hosting first (`host.ts`, R2) and removed once Instagram has published it.
 * - **Two steps.** Create a media container, wait for it to finish processing, publish it.
 * - **No clickable links.** The caption points at the bio link instead of carrying a URL.
 * - **No idempotency key.** A publish that succeeds and loses its response would post twice
 *   on retry, so the account's most recent media are checked for the same caption first.
 * - **Deletion may not be offered by the API.** `retract` tries, and if Instagram refuses,
 *   fails with a message saying to delete by hand (owner decision, Q3).
 *
 * Credentials: `INSTAGRAM_USER_ID` and `INSTAGRAM_ACCESS_TOKEN` (a Business system-user
 * token that does not expire, Q2), plus the R2 variables `host.ts` reads.
 */

import { hostConfigFromEnv, R2Host, type CardHost } from "../host.ts";
import { CHANNEL_LIMITS } from "../budgets.ts";
import { displacedTag, mentionsForPost, type HandlesFile } from "../handles.ts";
import { TAG_LIMITS, tagsForChannel } from "../tags.ts";
import type { LedgerEntry, SyndicationPayload } from "../types.ts";
import type { Adapter, PostResult } from "./types.ts";

const GRAPH = "https://graph.facebook.com";
/** Overridable so a Graph version bump is configuration, not a code change. */
const GRAPH_VERSION = process.env.INSTAGRAM_GRAPH_VERSION ?? "v23.0";

/** Container processing is normally a few seconds; a minute means something is wrong. */
const POLL_INTERVAL_MS = 3_000;
const POLL_LIMIT = 20;
/** Video takes minutes, not seconds: check every 10 seconds, for 10 minutes at most. */
const REEL_POLL_INTERVAL_MS = 10_000;
const REEL_POLL_LIMIT = 60;

/**
 * The caption, the bio pointer, then one line of mentions and tags.
 *
 * Each mention takes the place of its own act's or room's hashtag, and the line never holds
 * more than the channel's five in all, so tagging an account can't make a caption longer
 * than the hashtags did by themselves.
 *
 * `handles` is a test seam, as in `composeBlueskyText`. Real calls read the committed file.
 */
export function composeInstagramCaption(payload: SyndicationPayload, handles?: HandlesFile): string {
  // The same words the other channels use ("Read the note →", "Setlist and the full
  // night →"), pointed at the bio link: an Instagram caption cannot carry a working URL.
  const pointer = payload.linkText
    ? `${payload.linkText.replace(/\s*→\s*$/, "")}: link in bio.`
    : "Link in bio.";
  const mentions = mentionsForPost(payload.refs, "instagram", { file: handles, text: payload.caption });
  const displaced = new Set(mentions.map((m) => displacedTag(m, payload)));
  const tags = tagsForChannel(
    payload.tags.filter((t) => !displaced.has(t)),
    "instagram"
  ).slice(0, TAG_LIMITS.instagram.max - mentions.length);
  const line = [...mentions.map((m) => `@${m.handle}`), ...tags].join(" ");
  return [payload.caption, pointer, line].filter(Boolean).join("\n\n");
}

/** A Reel, already on public hosting. Instagram fetches both files itself. */
export interface ReelPost {
  videoUrl: string;
  coverUrl: string;
  caption: string;
  /** The owner chose to publish even if Instagram finds a copyright match. Never sent to Instagram. */
  evenIfFlagged?: boolean;
}

/**
 * The fields that create a Reel, exactly as they are sent. The dry run prints this same
 * object, so what the owner approves and what goes out cannot differ.
 * There is no `alt_text`: the API refuses it on Reels.
 */
export function reelFields(reel: ReelPost): Record<string, string> {
  return {
    media_type: "REELS",
    video_url: reel.videoUrl,
    cover_url: reel.coverUrl,
    caption: reel.caption,
    share_to_feed: "true",
  };
}

type Fetch = typeof fetch;

export interface InstagramDeps {
  host?: CardHost;
  fetchImpl?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Instagram's copyright check did not clear the video. Trying again would not change that. */
export class CopyrightStop extends Error {}

export class InstagramAdapter implements Adapter {
  readonly channel = "instagram" as const;
  private readonly fetchImpl: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly hostOverride?: CardHost;

  constructor(deps: InstagramDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.hostOverride = deps.host;
  }

  configured(): boolean {
    return Boolean(
      process.env.INSTAGRAM_USER_ID &&
        process.env.INSTAGRAM_ACCESS_TOKEN &&
        (this.hostOverride || hostConfigFromEnv())
    );
  }

  async post(payload: SyndicationPayload): Promise<PostResult> {
    const card =
      payload.media.find((m) => m.role === "card" && m.aspect === "4:5") ??
      payload.media.find((m) => m.role === "card");
    if (!card) throw new Error("no card asset — never bare type");

    const caption = composeInstagramCaption(payload);
    if (caption.length > CHANNEL_LIMITS.instagram) {
      throw new Error(`Instagram caption is ${caption.length} chars (max ${CHANNEL_LIMITS.instagram})`);
    }

    const user = this.userId();

    // A retry after a lost publish response must not post twice.
    const existing = await this.findRecentByCaption(user, caption);
    if (existing) return existing;

    const host = this.host();
    const hosted = await host.publish(card.path);
    try {
      const container = await this.graph<{ id: string }>("POST", `/${user}/media`, {
        image_url: hosted.url,
        caption,
        alt_text: card.alt,
      });
      await this.waitUntilFinished(container.id);
      const published = await this.graph<{ id: string }>("POST", `/${user}/media_publish`, {
        creation_id: container.id,
      });
      const permalink = await this.permalink(published.id);
      return { uri: published.id, permalink };
    } finally {
      // Instagram has its own copy once published; on failure there is nothing to keep.
      await host.remove(hosted.key);
    }
  }

  /** One approved video as a Reel. Only `scripts/syndication/reel.ts` calls this, by hand. */
  async postReel(reel: ReelPost): Promise<PostResult> {
    const user = this.userId();
    const existing = await this.findRecentByCaption(user, reel.caption);
    if (existing) return existing;

    const container = await this.graph<{ id: string }>("POST", `/${user}/media`, reelFields(reel));
    await this.waitUntilFinished(container.id, REEL_POLL_LIMIT, REEL_POLL_INTERVAL_MS);
    if (!reel.evenIfFlagged) await this.requireNoCopyrightMatch(container.id);
    const published = await this.graph<{ id: string }>("POST", `/${user}/media_publish`, {
      creation_id: container.id,
    });
    return { uri: published.id, permalink: await this.permalink(published.id) };
  }

  async retract(entry: LedgerEntry): Promise<void> {
    if (!entry.uri) throw new Error(`no media id for ${entry.slug} on instagram`);
    try {
      await this.graph("DELETE", `/${entry.uri}`);
    } catch (err) {
      /* Already deleted by hand in the app (2026-12-18: the owner took a post down himself,
         then asked for the corrected one). That is the outcome retraction wants, and treating
         it as a failure would leave the slug unable to be corrected. */
      if (await this.gone(entry.uri)) return;
      throw new Error(
        `Instagram would not delete ${entry.slug} (${(err as Error).message}). ` +
          `Manual action needed: delete it in the Instagram app (media id ${entry.uri}).`
      );
    }
  }

  // ── Internals ────────────────────────────────────────────────────────────

  /**
   * True only when the account's own media list, read in full, does not hold the post.
   *
   * Asking Graph for the media itself does not work: on 2026-12-20 a post the owner had
   * deleted in the app answered DELETE with "(#10) Insufficient permissions", the same answer
   * a live post gets, so the two cannot be told apart that way. The account's list can. A
   * failed read, an odd or empty answer, a next page we can't reach, or a list longer than we
   * page through, counts as "can't tell", which keeps
   * the manual-delete error: a live post must never be treated as gone and posted twice.
   */
  private async gone(id: string): Promise<boolean> {
    type MediaPage = { data?: unknown; paging?: { cursors?: { after?: string }; next?: string } };
    try {
      const path = `/${this.userId()}/media`;
      let params: Record<string, string> = { fields: "id", limit: "100" };
      let seen = 0;
      for (let page = 0; page < 10; page++) {
        const res: MediaPage = await this.graph("GET", path, params);
        // Anything but a list is a shape we don't trust: can't tell.
        if (!Array.isArray(res.data)) return false;
        const items = res.data as Array<{ id?: unknown }>;
        if (items.some((m) => String(m?.id) === id)) return false;
        seen += items.length;
        if (res.paging?.next) {
          const after = res.paging.cursors?.after;
          if (!after) return false; // more pages, but no way to reach them
          params = { ...params, after };
          continue;
        }
        // The end of the list. An empty list can't prove anything: the account has
        // other posts, so an empty answer means the read was wrong, not that ours is gone.
        return seen > 0;
      }
      return false;
    } catch {
      return false;
    }
  }

  private userId(): string {
    const id = process.env.INSTAGRAM_USER_ID;
    if (!id) throw new Error("INSTAGRAM_USER_ID not set");
    return id;
  }

  private host(): CardHost {
    if (this.hostOverride) return this.hostOverride;
    const config = hostConfigFromEnv();
    if (!config) throw new Error("R2 hosting not configured (R2_* variables)");
    return new R2Host(config);
  }

  private async findRecentByCaption(user: string, caption: string): Promise<PostResult | undefined> {
    const recent = await this.graph<{ data?: Array<{ id: string; caption?: string; permalink?: string }> }>(
      "GET",
      `/${user}/media`,
      { fields: "id,caption,permalink", limit: "5" }
    );
    const match = recent.data?.find((m) => m.caption === caption);
    if (!match) return undefined;
    console.log(`   ↺ instagram already has this post (${match.id}) — recording it, not posting again`);
    return { uri: match.id, permalink: match.permalink };
  }

  private async waitUntilFinished(
    containerId: string,
    limit = POLL_LIMIT,
    intervalMs = POLL_INTERVAL_MS
  ): Promise<void> {
    for (let i = 0; i < limit; i++) {
      // `status` says why a container failed; `status_code` only says that it did.
      const { status_code, status } = await this.graph<{ status_code?: string; status?: string }>(
        "GET",
        `/${containerId}`,
        { fields: "status_code,status" }
      );
      if (status_code === "FINISHED") return;
      if (status_code === "ERROR" || status_code === "EXPIRED") {
        throw new Error(`Instagram container ${containerId} ${status_code}${status ? ` (${status})` : ""}`);
      }
      await this.sleep(intervalMs);
    }
    throw new Error(`Instagram container ${containerId} still processing after ${limit} checks`);
  }

  /**
   * Instagram checks an uploaded video for known recordings before it is published, and says
   * whether it found one. Only a finished check with no match passes: a published Reel can't be
   * deleted through the API, while an unpublished container just expires after a day.
   *
   * "Finished" is spelled two ways: Meta's field list says `completed`, but its sample answers
   * and the live API (2026-12-27) say `complete`.
   */
  private async requireNoCopyrightMatch(containerId: string): Promise<void> {
    type Check = { status?: string; matches_found?: boolean };
    let last: Check | undefined;
    for (let i = 0; i < REEL_POLL_LIMIT; i++) {
      const res = await this.graph<{ copyright_check_status?: Check }>("GET", `/${containerId}`, {
        fields: "copyright_check_status",
      });
      last = res.copyright_check_status;
      if (last?.matches_found === true) {
        throw new CopyrightStop("Instagram found a copyright match in this video. Nothing was published.");
      }
      const finished = last?.status === "complete" || last?.status === "completed";
      if (finished && last?.matches_found === false) return;
      if (last?.status !== "in_progress" && last?.status !== "not_started") break;
      await this.sleep(REEL_POLL_INTERVAL_MS);
    }
    const message = `Instagram's copyright check gave no clear answer (${JSON.stringify(last ?? null)}). Nothing was published.`;
    // Still running after every look is worth another try later. Any other answer is final.
    const unfinished = last?.status === "in_progress" || last?.status === "not_started";
    throw unfinished ? new Error(message) : new CopyrightStop(message);
  }

  private async permalink(mediaId: string): Promise<string | undefined> {
    try {
      const { permalink } = await this.graph<{ permalink?: string }>("GET", `/${mediaId}`, {
        fields: "permalink",
      });
      return permalink;
    } catch {
      // Posted is posted; a missing permalink only costs the run log a link.
      return undefined;
    }
  }

  private async graph<T = unknown>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: Record<string, string> = {}
  ): Promise<T> {
    const token = process.env.INSTAGRAM_ACCESS_TOKEN;
    if (!token) throw new Error("INSTAGRAM_ACCESS_TOKEN not set");

    const url = new URL(`${GRAPH}/${GRAPH_VERSION}${path}`);
    const init: RequestInit = { method, headers: { Authorization: `Bearer ${token}` } };
    if (method === "POST") {
      init.body = new URLSearchParams(params);
    } else {
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    }

    const res = await this.fetchImpl(url, init);
    if (!res.ok) throw new Error(`Instagram ${method} ${path} failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }
}
