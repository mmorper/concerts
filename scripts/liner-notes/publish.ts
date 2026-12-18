/**
 * Publish: one approved note draft becomes a Liner Note on the site.
 *
 *   data/note-drafts/<id>.json  →  public/data/liner-notes.json
 *
 * A draft is published only when the owner has approved it: the draft carries
 * `approvedOn`, set by hand on his word. The judge passing a draft is not
 * approval. Everything else is worked out from the shows the note stands on:
 * the picture (his own photograph of one of those nights where there is one,
 * otherwise the venue), the links, the share card and the feed.
 *
 * Publishing puts the note on the site. It writes no social copy and posts
 * nothing: the post carries a hold (`doNotSyndicate`) that keeps it out of the
 * social queue.
 *
 * Run:  npm run publish:note -- --id <proposal id>
 *       npm run publish:note -- --id <proposal id> --dry-run   (prints the post; writes nothing)
 *       npm run publish:note -- --id <proposal id> --date YYYY-MM-DD   (dates the note earlier than today)
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import type { DeepLink, LinerNotesData, LinerNotesPost, PostImage, PostSource } from "../../src/types/liner-notes.ts";
import { artistDeepLink, setlistDeepLink, venueDeepLink } from "../../src/utils/deepLinks.ts";
import { normalizeArtistName } from "../../src/utils/normalize.ts";
import { notAttended } from "./gates";
import { PLACEHOLDER_IMAGE_URL, STORY_DETECTOR, getVenueImageUrl, showByline, type ImageSources, type MediaIndexAsset } from "./image-refs.ts";
import { todayIn, type LeadConcert } from "./leads";
import { PROPOSALS_PATH, citationsOf, type ProposalFile } from "./propose";
import { DRAFTS_DIR, type NoteDraft } from "./write";
import { CAPTION_MAX, HOOK_MAX } from "../syndication/budgets.ts";
import { graphemeLength } from "../syndication/text.ts";
import { IMPLEMENTED_CHANNELS } from "../syndication/types.ts";

export { STORY_DETECTOR };
export const MAX_DEEP_LINKS = 20;
/** Most nights that get a setlist link of their own under the note. */
export const MAX_SETLIST_LINKS = 3;
/** Most links made for things the text names; past this the last-named are left out. */
export const MAX_NAMED_LINKS = MAX_DEEP_LINKS - MAX_SETLIST_LINKS;

export interface PublishConcert extends LeadConcert {
  headlinerNormalized: string;
}

export interface PlayedSong {
  name: string;
  /** Normalized name of the act whose set it was in: the headliner or an opener. */
  artist: string;
}

export interface PublishSources {
  concerts: PublishConcert[];
  media: Array<MediaIndexAsset & { source?: string }>;
  venuesMetadata: ImageSources["venuesMetadata"];
  /** Songs on record for each date, each with the act that played it. A night with none gets no setlist link. */
  songsByDate: Map<string, PlayedSong[]>;
  existingPosts: LinerNotesPost[];
  /** YYYY-MM-DD in California. */
  today: string;
  /** ISO timestamp stamped on the post. */
  now: string;
  /**
   * The day the note is dated, YYYY-MM-DD, when the owner wants it placed
   * earlier than today so the feed is not a pile of notes from one afternoon.
   * It may not be before the newest show the note stands on, nor in the future.
   */
  publishOn?: string;
  /** The pages the note's outside facts were verified on, from the proposal (`citationsOf`). */
  citations?: PostSource[];
}

function slugFor(headline: string, taken: Set<string>): string {
  const base = headline.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Everyone on a night's bill, headliner first, each with the name the archive files it under. */
function billOf(show: PublishConcert): Array<{ name: string; slug: string }> {
  return [
    { name: show.headliner, slug: show.headlinerNormalized },
    ...(show.openers ?? []).map(name => ({ name, slug: normalizeArtistName(name) })),
  ];
}

/**
 * The acts on these bills that the text names, headliners and openers alike,
 * in the order the text first mentions them. This is who a note is about: its
 * picture, its links and the artists it is filed under all start here.
 */
export function actsNamed(text: string, shows: PublishConcert[]): Array<{ name: string; slug: string }> {
  const first = new Map<string, { name: string; slug: string; at: number }>();
  for (const act of shows.flatMap(billOf)) {
    const at = text.indexOf(act.name);
    if (at >= 0 && at < (first.get(act.slug)?.at ?? Infinity)) first.set(act.slug, { ...act, at });
  }
  return [...first.values()].sort((a, b) => a.at - b.at).map(({ name, slug }) => ({ name, slug }));
}

/**
 * His own photograph of one of the nights the note is about, newest night
 * first; within a night, the headliner before the rest of the bill, then the
 * frame he marked, then the ranked order. Failing
 * that, a photograph of the venue of the newest night.
 */
export function pickImage(
  shows: PublishConcert[],
  sources: Pick<PublishSources, "media" | "venuesMetadata">,
  headline: string,
  /** Pictures other notes already run under. A night with several frames gives this note one of the others. */
  used: ReadonlySet<string> = new Set(),
): PostImage {
  const newestFirst = [...shows].sort((a, b) => b.date.localeCompare(a.date));
  // When the headline names acts on these bills, the note is about them, and a
  // frame of someone else who played that night is the wrong picture: a note
  // about the opener does not run under the headliner's photograph.
  const subjects = new Set(actsNamed(headline, shows).map(act => act.slug));
  for (const show of newestFirst) {
    const frames = sources.media
      .filter(a => a.kind === "image" && a.url && a.date === show.date && a.source === "personal")
      .filter(a => subjects.size === 0 || subjects.has(a.artistNormalized ?? show.headlinerNormalized))
      .sort(
        (a, b) =>
          // A frame no other note has, so two notes about one night do not share a picture.
          Number(used.has(a.url!)) - Number(used.has(b.url!)) ||
          // The headliner's frames before anyone else's on the bill.
          Number(b.artistNormalized === show.headlinerNormalized) - Number(a.artistNormalized === show.headlinerNormalized) ||
          Number(Boolean(b.signature)) - Number(Boolean(a.signature)) ||
          Number(Boolean(b.hero)) - Number(Boolean(a.hero)) ||
          Number(Boolean(a.derivedFrom)) - Number(Boolean(b.derivedFrom)) ||
          a.order - b.order,
      );
    const frame = frames[0];
    if (frame) {
      return {
        url: frame.url!,
        alt: `${frame.artist ?? show.headliner} at ${show.venue}`,
        source: "show",
        ref: frame.artistNormalized ?? show.headlinerNormalized,
        credit: showByline(frame.date),
        shotOn: frame.date,
        ...(frame.crop ? { crop: frame.crop } : {}),
      };
    }
  }
  // The venue the headline names, then a night one of its acts played, then the newest.
  const rank = (s: PublishConcert) =>
    headline.includes(s.venue) ? 0 : billOf(s).some(act => subjects.has(act.slug)) ? 1 : 2;
  for (const show of [...newestFirst].sort((a, b) => rank(a) - rank(b))) {
    const url = getVenueImageUrl(show.venueNormalized, { venuesMetadata: sources.venuesMetadata } as ImageSources);
    if (url) return { url, alt: show.venue, source: "venue", ref: show.venueNormalized };
  }
  return { url: PLACEHOLDER_IMAGE_URL, alt: headline, source: "placeholder" };
}

/**
 * Links into the archive for what the note talks about. The site turns a
 * link's label into a link wherever the note's text has those words, so:
 *
 *   - each act and venue the text names links to its page
 *   - each song the text names links to the setlist of the newest of the
 *     note's nights it was played on
 *   - the newest few nights the text names, where the headliner has songs on
 *     record, each get a setlist link under the note
 *
 * At least one link is always made.
 */
export function buildLinks(text: string, shows: PublishConcert[], songsByDate: Map<string, PlayedSong[]>): DeepLink[] {
  const named: Array<{ at: number; link: DeepLink }> = [];
  const seen = new Set<string>();
  const labels = new Set<string>();
  const add = (label: string, url: string, type: DeepLink["type"]) => {
    const at = text.indexOf(label);
    if (at < 0 || labels.has(label)) return;
    labels.add(label);
    seen.add(url);
    named.push({ at, link: { label, url, type } });
  };
  const newestFirst = [...shows].sort((a, b) => b.date.localeCompare(a.date));
  for (const s of shows) {
    for (const act of billOf(s)) add(act.name, artistDeepLink(act.slug), "artist");
    add(s.venue, venueDeepLink(s.venueNormalized), "venue");
  }
  for (const s of newestFirst) {
    for (const song of songsByDate.get(s.date) ?? []) {
      // A one-word title is too easily an ordinary word in the sentence.
      if (song.name.trim().split(/\s+/).length < 2) continue;
      // The link opens the set of the act that played it, which on a shared
      // bill is not always the headliner's.
      add(song.name, setlistDeepLink(song.artist, s.date), "setlist");
    }
  }
  // Over the limit, venues give way before acts and songs, last-named first: an
  // act left as plain text is the worse loss.
  const ordered = named.sort((a, b) => a.at - b.at).map(n => n.link);
  for (let i = ordered.length - 1; i >= 0 && ordered.length > MAX_NAMED_LINKS; i--) {
    if (ordered[i].type === "venue") ordered.splice(i, 1);
  }
  const links = ordered.slice(0, MAX_NAMED_LINKS);

  const month = (date: string) =>
    new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  // Whose set the link under the note opens: the act on that bill the note
  // is about. An act the headline names comes first, then the one the text
  // names most; that is the headliner unless the note is about someone lower
  // down. If that act has no songs on record the night gets no link: a
  // note about a support act must not send the reader to the headliner's set
  // because it happens to be the one on file.
  const mentions = (name: string) => text.split(name).length - 1;
  const heading = text.split("\n")[0];
  const setOf = (x: PublishConcert): { name: string; slug: string } | undefined => {
    const withSongs = new Set((songsByDate.get(x.date) ?? []).map(song => song.artist));
    const about = billOf(x)
      .map((act, i) => ({ ...act, headed: Number(heading.includes(act.name)), said: mentions(act.name), i }))
      .sort((a, b) => b.headed - a.headed || b.said - a.said || a.i - b.i)[0];
    return about && withSongs.has(about.slug) ? about : undefined;
  };
  // The night the headline is about goes first: the share card takes its show
  // from the first setlist link, and a note headed by one night must not be
  // carded with another.
  const inHeadline = (x: PublishConcert) =>
    Number(heading.includes(x.venue)) + Number(actsNamed(heading, [x]).length > 0);
  const toldNewestFirst = nightsTold(text, shows).sort((a, b) => inHeadline(b) - inHeadline(a) || b.date.localeCompare(a.date));
  for (const s of toldNewestFirst.filter(x => setOf(x)).slice(0, MAX_SETLIST_LINKS)) {
    const act = setOf(s)!;
    links.push({ label: `${act.name} setlist, ${month(s.date)}`, url: setlistDeepLink(act.slug, s.date), type: "setlist" });
  }
  if (links.length === 0) {
    const s = shows[shows.length - 1];
    links.push({ label: s.headliner, url: artistDeepLink(s.headlinerNormalized), type: "artist" });
  }
  return links;
}

/**
 * The nights the note actually tells: those whose headliner the text names. A
 * note about a busy year stands on every show of that year but names a few,
 * and its picture and setlist links should come from those. With none named,
 * every night counts.
 */
export function nightsTold(text: string, shows: PublishConcert[]): PublishConcert[] {
  const told = shows.filter(s => text.includes(s.headliner));
  return told.length ? told : shows;
}

/**
 * `replaces` names the slugs of older notes this one takes the place of. They
 * leave the feed when it is published, and their addresses open this note.
 */
export type ApprovedDraft = NoteDraft & { approvedOn?: string; replaces?: string[] };

/**
 * Why a story does not go out to social channels when it is first published:
 * it has no social copy. `withSocial` lifts this hold when it attaches copy the
 * owner approved.
 */
export const STORY_HOLD = "a story the owner approved for the site; its social copy has not been written";

/** Throws with the reason when the draft may not be published. */
export function buildPost(draft: ApprovedDraft, sources: PublishSources): LinerNotesPost {
  if (!draft.approvedOn) throw new Error(`"${draft.id}" has no approvedOn: the owner has not approved this draft`);
  if (!draft.headline.trim() || !draft.body.trim()) throw new Error(`"${draft.id}" has no headline or no body`);

  const shows = draft.shows.map(date => {
    const c = sources.concerts.find(x => x.date === date);
    if (!c) throw new Error(`"${draft.id}" stands on ${date}, which is not in the archive`);
    if (date >= sources.today) throw new Error(`"${draft.id}" stands on ${date}, which has not happened yet`);
    return c;
  });
  if (shows.length === 0) throw new Error(`"${draft.id}" stands on no show`);
  const absent = notAttended(shows);
  if (absent.length) throw new Error(`"${draft.id}": ${absent.map(a => a.detail).join("; ")}`);

  const on = sources.publishOn;
  if (on !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(`${on}T00:00:00Z`))) throw new Error(`"${on}" is not a date; give it as YYYY-MM-DD`);
    if (on > sources.today) throw new Error(`"${draft.id}" cannot be dated ${on}, which is in the future`);
    const newest = shows.map(s => s.date).sort().at(-1)!;
    if (on < newest) throw new Error(`"${draft.id}" cannot be dated ${on}: it tells of a show on ${newest}`);
  }

  const id = `${STORY_DETECTOR}-${draft.id}`;
  const previous = sources.existingPosts.find(p => p.id === id);
  // Two notes on one day read as a machine emptying a queue. One a day at most.
  const day = on ?? previous?.publishedAt.slice(0, 10) ?? sources.today;
  const former = previous?.formerSlugs ?? draft.replaces ?? [];
  const sameDay = sources.existingPosts.find(p => p.id !== id && !former.includes(p.slug) && p.publishedAt.slice(0, 10) === day);
  if (sameDay) throw new Error(`"${draft.id}" cannot be dated ${day}: "${sameDay.headline}" already has that day. Give another with --date`);
  const taken = new Set(sources.existingPosts.filter(p => p.id !== id).map(p => p.slug));
  const text = `${draft.headline}\n${draft.body}`;
  const uniq = <T,>(xs: T[]) => [...new Set(xs)];
  // A note is filed under the acts it names, wherever they stood on the bill:
  // one about the opener belongs on the opener's page. Only a note that names
  // no one falls back to who headlined its nights.
  const named = actsNamed(text, shows).map(act => act.slug);

  return {
    id,
    // A republished note keeps its address and its place in the feed.
    slug: previous?.slug ?? slugFor(draft.headline, taken),
    category: "personal",
    temporality: "evergreen",
    headline: draft.headline,
    prose: draft.body,
    image: pickImage(nightsTold(text, shows), sources, draft.headline, new Set(sources.existingPosts.filter(p => p.id !== id).map(p => p.image.url))),
    doNotSyndicate: previous ? previous.doNotSyndicate : STORY_HOLD,
    artists: named.length ? named : uniq(shows.map(s => s.headlinerNormalized)),
    venues: uniq(shows.map(s => s.venueNormalized)),
    years: uniq(shows.map(s => Number(s.date.slice(0, 4)))).sort((a, b) => a - b),
    tags: ["#story"],
    deepLinks: buildLinks(text, shows, sources.songsByDate),
    relatedSlugs: previous?.relatedSlugs ?? [],
    ...(former.length ? { formerSlugs: former } : {}),
    ...(sources.citations?.length ? { sources: sources.citations } : {}),
    // Detector scores rank automatic findings against each other. A story the
    // owner approved was not ranked; it takes the feed's average so it moves
    // nothing.
    score: previous?.score ?? averageScore(sources.existingPosts),
    detector: STORY_DETECTOR,
    // A date he gives wins, on a first publish or a later one. Midday UTC is
    // the same calendar day in California and in Europe.
    publishedAt: on ? `${on}T12:00:00.000Z` : (previous?.publishedAt ?? sources.now),
    ...(previous ? { factsAsOf: sources.now } : {}),
    // Republishing a note changes its prose, not the post that was approved for it.
    ...(previous?.social ? { social: previous.social } : {}),
  };
}

/** A note's social draft, as the owner approves it: the same field, set the same way, as on the note. */
export interface ApprovedSocial {
  id: string;
  kind: string;
  hook: string;
  caption: string;
  beats: string[];
  approvedOn?: string;
}

/**
 * The published note with its approved social copy on it, and the story hold lifted.
 *
 * The owner's approval is the gate, as it is for the note: a post he edited by hand is
 * approved without the judge reading it again. A hold placed for any other reason stays.
 * This writes the copy onto the post and nothing more. Whether anything goes out is
 * syndication's decision, and it posts nothing while it is paused.
 */
export function withSocial(post: LinerNotesPost, draft: ApprovedSocial, now: string): LinerNotesPost {
  if (draft.kind !== "note" || `${STORY_DETECTOR}-${draft.id.replace(/^note-/, "")}` !== post.id) {
    throw new Error(`"${draft.id}" is not the social draft for "${post.headline}"`);
  }
  if (!draft.approvedOn) throw new Error(`"${draft.id}" has no approvedOn: the owner has not approved this post`);
  if (!draft.hook.trim() || !draft.caption.trim()) throw new Error(`"${draft.id}" has no hook or no caption`);
  if (graphemeLength(draft.hook) > HOOK_MAX) throw new Error(`"${draft.id}": the hook is ${graphemeLength(draft.hook)} characters; the limit is ${HOOK_MAX}`);
  if (graphemeLength(draft.caption) > CAPTION_MAX) throw new Error(`"${draft.id}": the caption is ${graphemeLength(draft.caption)} characters; the limit is ${CAPTION_MAX}`);
  const { doNotSyndicate, ...rest } = post;
  return {
    ...rest,
    ...(doNotSyndicate && doNotSyndicate !== STORY_HOLD ? { doNotSyndicate } : {}),
    // The card night is the owner's choice about the card, not part of the copy: a new draft keeps it.
    social: { hook: draft.hook, caption: draft.caption, ...(draft.beats.length ? { beats: draft.beats } : {}), authoredAt: now, ...(post.social?.cardNight ? { cardNight: post.social.cardNight } : {}) },
  };
}

/**
 * A note may lose its hold only once the syndication ledger knows it. A note
 * with no row there is new to the 10:00 run, which would post it at once, up
 * to three in a run. Seeded, it waits its turn in the spaced drip.
 */
export function assertSeeded(slug: string, ledger: { entries?: Array<{ slug: string; platform?: string }> }): void {
  const seeded = new Set((ledger.entries ?? []).filter(e => e.slug === slug).map(e => e.platform));
  const missing = IMPLEMENTED_CHANNELS.filter(c => !seeded.has(c));
  if (missing.length) {
    throw new Error(`"${slug}" has no row in data/syndication-log.json for ${missing.join(", ")}. Seed it first (npm run syndicate -- --seed-ledger), so it leaves through the spaced drip and is not posted at once`);
  }
}

function averageScore(posts: LinerNotesPost[]): number {
  if (posts.length === 0) return 0;
  return Math.round((posts.reduce((sum, p) => sum + p.score, 0) / posts.length) * 10) / 10;
}

/** The feed with the post in it, newest first by the date each note carries. */
export function withPost(data: LinerNotesData, post: LinerNotesPost): LinerNotesData {
  // The notes it replaces leave the feed, and a note that pointed at one of them points here.
  const former = new Set(post.formerSlugs ?? []);
  const kept = data.posts
    .filter(p => !former.has(p.slug))
    .map(p => (p.relatedSlugs.some(s => former.has(s))
      ? { ...p, relatedSlugs: [...new Set(p.relatedSlugs.map(s => (former.has(s) ? post.slug : s)))].filter(s => s !== p.slug) }
      : p));
  const at = kept.findIndex(p => p.id === post.id);
  const merged = at >= 0 ? kept.map(p => (p.id === post.id ? post : p)) : [post, ...kept];
  // A stable sort: notes that share a moment keep the order they had.
  const posts = [...merged].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return {
    ...data,
    posts,
    metadata: { ...data.metadata, totalPosts: posts.length, averageScore: averageScore(posts) },
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

async function main() {
  const root = process.cwd();
  const data = (name: string) => join(root, "public/data", name);
  const at = process.argv.indexOf("--id");
  const id = at > -1 ? process.argv[at + 1] : undefined;
  if (!id) throw new Error("Give the draft to publish: npm run publish:note -- --id <proposal id>");

  // --social: the note is already published; put its approved social post on it.
  if (process.argv.includes("--social")) {
    const feedPath = data("liner-notes.json");
    const feed = readJson<LinerNotesData>(feedPath);
    const post = feed.posts.find(p => p.id === `${STORY_DETECTOR}-${id}`);
    if (!post) throw new Error(`"${id}" is not published yet. Publish the note first.`);
    const socialPath = join(root, "data/social-drafts", `note-${id}.json`);
    if (!existsSync(socialPath)) throw new Error(`No social draft for "${id}". Write it with: npm run write:social -- --id ${id}`);
    assertSeeded(post.slug, readJson<{ entries?: Array<{ slug: string; platform?: string }> }>(join(root, "data/syndication-log.json")));
    const next = withSocial(post, readJson<ApprovedSocial>(socialPath), new Date().toISOString());
    writeFileSync(feedPath, JSON.stringify(withPost(feed, next), null, 2) + "\n");
    console.log(`"${post.headline}" has its social post and is no longer held. Nothing was posted.`);
    return;
  }
  const draftPath = join(root, DRAFTS_DIR, `${id}.json`);
  if (!existsSync(draftPath)) throw new Error(`No draft at ${DRAFTS_DIR}/${id}.json`);
  const draft = readJson<ApprovedDraft>(draftPath);

  const feedPath = data("liner-notes.json");
  const feed = readJson<LinerNotesData>(feedPath);
  const setlists = readJson<{ entries: Array<{ date: string; artistName: string; setlist?: { sets?: { set?: Array<{ song?: Array<{ name?: string }> }> } } | null }> }>(data("setlists-cache.json")).entries;
  const songsByDate = new Map<string, PlayedSong[]>();
  for (const entry of setlists) {
    const artist = normalizeArtistName(entry.artistName);
    const songs = (entry.setlist?.sets?.set ?? []).flatMap(set => set.song ?? []).filter(x => x.name).map(x => ({ name: x.name!, artist }));
    if (songs.length) songsByDate.set(entry.date, [...(songsByDate.get(entry.date) ?? []), ...songs]);
  }
  const citationsFor = (proposalId: string): PostSource[] => {
    const path = join(root, PROPOSALS_PATH);
    const proposal = existsSync(path) ? readJson<ProposalFile>(path).proposals.find(p => p.id === proposalId) : undefined;
    return proposal ? citationsOf(proposal) : [];
  };
  const post = buildPost(draft, {
    concerts: readJson<{ concerts: PublishConcert[] }>(data("concerts.json")).concerts,
    media: readJson<{ assets: PublishSources["media"] }>(data("media-index.json")).assets,
    venuesMetadata: readJson<ImageSources["venuesMetadata"]>(data("venues-metadata.json")),
    songsByDate,
    existingPosts: feed.posts,
    today: todayIn(),
    now: new Date().toISOString(),
    publishOn: process.argv.includes("--date") ? process.argv[process.argv.indexOf("--date") + 1] : undefined,
    citations: citationsFor(id),
  });

  if (process.argv.includes("--dry-run")) {
    console.log(JSON.stringify(post, null, 2));
    return;
  }

  const next = withPost(feed, post);
  writeFileSync(feedPath, JSON.stringify(next, null, 2) + "\n");
  writeFileSync(draftPath, JSON.stringify({ ...draft, status: "published" }, null, 2) + "\n");

  const proposalsPath = join(root, PROPOSALS_PATH);
  if (existsSync(proposalsPath)) {
    const file = readJson<ProposalFile>(proposalsPath);
    const proposals = file.proposals.map(p => (p.id === id ? { ...p, status: "written" as const } : p));
    writeFileSync(proposalsPath, JSON.stringify({ proposals }, null, 2) + "\n");
  }

  // The share card and the feed are made from the post, so they follow it.
  const { generateOgImages } = await import("./og-image.ts");
  const { generateRss } = await import("./rss.ts");
  const cards = await generateOgImages([post], { force: [post.slug] });
  for (const old of post.formerSlugs ?? []) {
    const card = join(root, "public/og/liner-notes", `${old}.png`);
    if (existsSync(card)) unlinkSync(card);
  }
  generateRss(next.posts);
  // The plain card above is the fallback. A story's card is drawn in the house
  // style, the same wide split the social cards use.
  try {
    const { renderStoryCard } = await import("./story-card.ts");
    await renderStoryCard(post, {
      concerts: readJson<{ concerts: never[] }>(data("concerts.json")).concerts,
      artistsMetadata: readJson(data("artists-metadata.json")),
      venuesMetadata: readJson(data("venues-metadata.json")),
    });
  } catch (err) {
    console.log(`The share card is the plain one, not the house style: ${(err as Error).message}`);
  }

  console.log(`Published "${post.headline}" at /liner-notes/${post.slug}`);
  console.log(`Picture: ${post.image.source}${post.image.credit ? `, ${post.image.credit}` : ""}`);
  const dropped = post.deepLinks.filter(l => !l.label.includes(" setlist, ")).length >= MAX_NAMED_LINKS;
  if (dropped) console.log(`The note reached the limit of ${MAX_NAMED_LINKS} links for things it names; anything named after that has none.`);
  if (cards.fellBack.length) console.log("The share card has no picture behind it: the image could not be fetched.");
}

if (process.argv[1]?.endsWith("publish.ts")) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
