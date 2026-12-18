/**
 * The social writer: one brief in, one draft social post out.
 *
 *   brief (code)  →  writer (model)  →  gates (code)  →  judge (another model)
 *                        ↑______________ one or two revisions ______________|
 *
 * The same pattern as the note writer (`write.ts`), for the text that goes out
 * on social channels: the caption, the line on the card (`hook`) and the
 * optional carousel lines (`beats`). Two kinds of post use it:
 *
 *  - a post for a Liner Note: the brief is the note writer's own brief plus the
 *    drafted note
 *  - an On This Day post: the brief is one show on today's date in an earlier
 *    year, built by `scripts/on-this-day/brief.ts`
 *
 * Nothing here posts, schedules or publishes. A draft is written to
 * data/social-drafts/ for the owner to read; it carries the judge's scores, the
 * length each channel would see, and anything left unresolved.
 *
 * Run:  npm run write:social -- --id <note draft id>   (needs ANTHROPIC_API_KEY)
 *       npm run write:social                           (every passed note draft with no social draft)
 *       npm run write:social -- --id <id> --brief      (prints the brief; no model call)
 * On This Day has its own command: npm run generate:on-this-day
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { mastodonWeight } from "../syndication/adapters/mastodon";
import { BEATS_MAX, BEATS_MIN, CAPTION_MAX, CHANNEL_LIMITS, HOOK_MAX } from "../syndication/budgets";
import { LINK_TEXT, buildCredit, cardConcert, hookOffCard, pickedCardNight, type PayloadSources } from "../syndication/payload";
import type { LinerNotesPost } from "../../src/types/liner-notes";
import { graphemeLength } from "../syndication/text";
import { indoorWords, notAttended, unknownNames, unsourcedRecollection } from "./gates";
import { todayIn, type LeadConcert, type LeadPhoto, type LeadSetlist } from "./leads";
import { PROPOSALS_PATH, type ProposalFile } from "./propose";
import { checkSocial, venuePersonification } from "./voice-check";
import {
  askJson,
  buildBrief,
  DRAFTS_DIR as NOTE_DRAFTS_DIR,
  JUDGE_MODEL,
  JUDGEMENT_SCHEMA,
  MAX_REVISIONS,
  PASS_SCORE,
  passes,
  PROOF_SCHEMA,
  PROOFREADER_MODEL,
  renderBrief,
  WRITER_FALLBACK_MODEL,
  WRITER_MODEL,
  type Brief,
  type BriefSources,
  type Client,
  type Judgement,
  type NoteDraft,
  type ProofNote,
} from "./write";

export const SOCIAL_DRAFTS_DIR = "data/social-drafts";
/** Mastodon and Instagram add tags and do not trim them; this much is held back for that line. */
export const TAG_ALLOWANCE = 150;
/** X counts any link as this many characters. */
const X_LINK = 23;
/** How many earlier captions the writer is shown, so a run of posts does not share a shape. */
const RECENT_SHOWN = 6;

// ── The brief ────────────────────────────────────────────────────────────────

export interface SocialBrief {
  kind: "note" | "on-this-day";
  /** The shows, what the owner remembers of them and any verified outside fact: the note writer's brief. */
  base: Brief;
  /** kind "note": the drafted note the post points to. */
  note?: { headline: string; body: string };
  /** kind "on-this-day": years since the show, and counted lines about that night. */
  anniversary?: {
    age: number;
    facts: string[];
    /** The other shows he was at on this date in other years, on a date with more than one. `age` and `facts` are then the night the card's picture is from. */
    others?: Array<{ age: number; date: string; headliner: string; venue: string }>;
  };
  /**
   * kind "note", once the note is published: the one show the card's picture is from, whose
   * acts, venue and date are printed directly under the hook. Without it the writer, the judge
   * and the proofreader were told only that the card shows "the act, the venue and the date",
   * never which, and a hook about one night went out over another (2026-12-17).
   */
  card?: SocialCard;
  /** The words of the link the channel adapter appends; they count against the channel's limit. */
  linkText: string;
  /** Captions of earlier drafts. Shown to the writer; never a source of facts. */
  recent: string[];
}

/** The show a note's card shows, as the card prints it. */
export interface SocialCard {
  /** The acts on the card, the one in the picture first. */
  acts: string[];
  venue: string;
  /** "Hollywood, CA". */
  place: string;
  /** "October 2022". */
  month: string;
  /** Display names of every act and venue in the note, for the off-card check. */
  note: { acts: string[]; venues: string[] };
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * The show a published note's card shows, worked out the way the card itself works it out
 * (`cardConcert`, `buildCredit`), so the writer is told what the reader will see. Undefined
 * when no show resolves: the post-time check in `buildPayload` still holds it then.
 */
export function socialCardFor(post: LinerNotesPost, sources: Pick<PayloadSources, "concerts" | "artistsMetadata" | "venuesMetadata">): SocialCard | undefined {
  const picked = pickedCardNight(post, sources);
  const shown = picked.image ? { ...post, image: picked.image } : post;
  const concert = picked.concert ?? cardConcert(shown, sources.concerts, shown.image?.shotOn);
  if (!concert) return undefined;
  const credit = buildCredit(shown, concert, sources as PayloadSources);
  const [y, m] = credit.date.split("-").map(Number);
  return {
    acts: credit.onCard ?? credit.artists,
    venue: credit.venue,
    place: credit.region ? `${credit.city}, ${credit.region}` : credit.city,
    month: `${MONTH_NAMES[m - 1]} ${y}`,
    note: {
      acts: credit.artists,
      venues: post.venues.map(slug => sources.venuesMetadata[slug]?.name).filter((n): n is string => Boolean(n)),
    },
  };
}

/** The lines printed under the hook, as a reader sees them. */
export function cardLines(card: SocialCard): string {
  return `${card.acts.join(" · ")}\n${card.venue} · ${card.place}\n${card.month}`;
}

/** Everything the writer may take a fact, a name or a year from. */
export function renderSocialSources(brief: SocialBrief): string {
  const lines = [renderBrief(brief.base)];
  if (brief.note) {
    lines.push("", "The note this post goes out with. It is already written and checked, and the post links to it:", `Headline: ${brief.note.headline}`, "", brief.note.body);
  }
  if (brief.card) {
    lines.push(
      "",
      `The card's picture is from one show: ${brief.card.acts.join(", ")} at ${brief.card.venue}, ${brief.card.place}, ${brief.card.month}. The card prints this under the hook:`,
      cardLines(brief.card),
    );
  }
  if (brief.anniversary?.others?.length) {
    const years = (n: number) => `${n} ${n === 1 ? "year" : "years"} ago today`;
    const lead = brief.base.shows.find(s => !brief.anniversary!.others!.some(o => o.date === s.date));
    const nights = [
      ...(lead ? [{ age: brief.anniversary.age, date: lead.date, headliner: lead.headliner, venue: lead.venue }] : []),
      ...brief.anniversary.others,
    ].sort((a, b) => a.date.localeCompare(b.date));
    lines.push(
      "",
      `This is an On This Day post for a date I was at a show on in ${nights.length} different years. The card lists them all:`,
      ...nights.map(n => `- ${years(n.age)}, on ${n.date}: ${n.headliner} at ${n.venue}`),
      `The picture on the card is from ${lead?.date ?? "one of them"}. What my record of shows says about that night, counting only shows I was at:`,
      ...(brief.anniversary.facts.length ? brief.anniversary.facts.map(f => `- ${f}`) : ["- Nothing beyond the show itself."]),
    );
  } else if (brief.anniversary) {
    lines.push(
      "",
      `This is an On This Day post. The show was ${brief.anniversary.age} ${brief.anniversary.age === 1 ? "year" : "years"} ago today.`,
      "What my record of shows says about that night, counting only shows I was at:",
      ...(brief.anniversary.facts.length ? brief.anniversary.facts.map(f => `- ${f}`) : ["- Nothing beyond the show itself."]),
    );
  }
  return lines.join("\n");
}

export function renderSocialBrief(brief: SocialBrief): string {
  const lines = [renderSocialSources(brief)];
  if (brief.recent.length) {
    lines.push(
      "",
      "My last few posts. They are not facts for this one. Do not open the same way or reuse their wording:",
      ...brief.recent.map(r => `- ${r}`),
    );
  }
  return lines.join("\n");
}

// ── Writer ───────────────────────────────────────────────────────────────────

export interface SocialCopy {
  /** The line set in large type on the card. */
  hook: string;
  /** The text of the post on every channel. */
  caption: string;
  /** Carousel lines: none, or three to five. */
  beats: string[];
}

const COPY_SCHEMA = {
  type: "object",
  properties: { hook: { type: "string" }, caption: { type: "string" }, beats: { type: "array", items: { type: "string" } } },
  required: ["hook", "caption", "beats"],
  additionalProperties: false,
};

export const SOCIAL_WRITER_SYSTEM = `You are writing a short social post for one man's personal concert archive, in his voice. He has been going to shows since 1984 and keeps a record of every one. The post goes out under his name on Bluesky, Mastodon and Instagram, as a picture card with a few lines of text beside it. He stopped the earlier posts because they read like marketing copy produced to fill a slot. He wants a post that reads as a person who was at the show telling other people about it.

You are given a brief. It is everything you know. Write the post as him, in the first person.

What you return
- caption: the text of the post, at most ${CAPTION_MAX} characters, one or two sentences. People read it on its own, often before the picture loads, so it names the act and says what the post is about.
- hook: one line of at most ${HOOK_MAX} characters, set in large type on the card. The card shows the act, the venue, the city and the date underneath it. The line is a plain sentence that says the one thing most worth knowing. It is not a teaser, a slogan or a headline. Name the act or the venue in it if the sentence needs the name.
- beats: lines for a set of cards read in order. Return them only when the brief holds three to five separate things that each deserve a card, each a full sentence of at most ${HOOK_MAX} characters that makes sense alone. Otherwise return an empty list, which is the usual case. Never add a line to reach three.
The caption and the hook do not say the same thing twice. Neither repeats the note's headline or lifts a sentence from the note.
- The hook sits directly above the card's act, venue and date, so a reader takes it to be about that show. When the brief says which show the card's picture is from, write the hook about that show, or about the whole story in words that cannot be read as that one night. Never write it about a different single show: put that in the caption. When the hook covers things that happened at separate times, say they were separate, so it cannot read as one stretch or one night.

The two kinds of post
- For a note: the brief ends with the note. The post tells the same finding briefly, so that someone who never opens the note has still been told something. It does not announce the note or ask anyone to read it.
- On This Day: the show was on today's date in an earlier year, and the brief says how many years ago. These posts are short. The caption says so in a sentence ("N years ago today"), using the number of years the brief gives, names the act and the place, and adds one thing about that night: something he remembers if the brief has it, otherwise one plain fact the brief states (who opened, a song they played, that it was the first or the only time he saw them). With no memory in the brief, that is the whole post, and it is enough. Do not go looking for a number to make it sound like more, and prefer a fact about the act or the bill to a tally of visits to the venue.
- On This Day, the hook: when there is a memory, the hook can carry it. When there is none, the hook is simply the anniversary ("Twenty years ago today I saw The Band at The Venue.") and the caption says it again in its own sentence and adds the one fact. That much overlap between the card and the caption is expected in this kind of post; do not invent a second fact to avoid it.
- On This Day, counts: use a count only when the brief states that count in those words. Never add up a list, and never work out a rank or a position from one ("the first of twelve acts I saw that year", "my third show at the venue"). A list of other acts or other nights in the brief is background, not a tally to report.
- On This Day, a date with several shows: the brief says so and lists each show with its number of years. The post is about the date. The caption says he was at a show on today's date in each of those years and names each act with its year, in a sentence or two, and the hook says the same more briefly, or carries a memory if the brief has one. Nothing else is needed. Do not rank the nights, do not say which he liked more, and do not draw a meaning from the date coming up again.
- On This Day, endings: do not close on a clause that only says he was there ("and I was in the room", "and I was there for it"). The post is his; it already says so.

He was there
- He was at every show in the brief. Write as someone who was there, never as a reporter covering an event or a tool reporting on data. Say "I". Say "we" only where the brief says who the others were: a show he went to with his wife ("my wife"; for a show the brief says was before they married she is "my girlfriend" or "my girlfriend, now my wife", and never "my wife at the time"), or a memory of his that says who he was with.
- If the brief gives things he remembers, you may use one, in his meaning, in your own words and more briefly than he gave it. If the brief gives no memory of a show, state none: no feelings, no weather, no crowd, no "I remember", no impression of how anything looked or sounded.

Facts
- Use only facts in the brief. Dates, counts, song titles, who played and where all come from it. Do not add anything you know about a band, a song, a venue or a year from elsewhere, however sure you are.
- Do the arithmetic carefully. A number of years between two dates is worked out from the dates.
- Today's date is in the brief. Every show in it has already happened.

How it reads
- Plain sentences that say the thing. Start with the point.
- Use the words he would use telling a friend about the night. Do not step back and describe the pattern for the reader, and do not dress a plain act in a writer's verb or phrase ("I noticed it as it happened", "it registered", "it struck me", "marked the first time"). If a clause only announces what the next one says, cut it.
- No line written to be quoted. No closing clause that sums up, reflects or lands a flourish. Stop when the thing is said.
- No "not X but Y", no lists of three for rhythm, no questions, no addressing the reader, no exclamation marks.
- No superlatives or verdicts of your own ("legendary", "iconic", "unforgettable"), and nothing critical of any performer.
- Name performers. Name no one else: other people are "my wife", "my girlfriend", "my neighbor", "a friend", "the kids".
- Call a venue by its name, or "the venue" or "the stage". Use "room" or "hall" only for a venue the brief marks as indoors. A venue does not do things; people do.
- Nothing that could be untrue next year: no "still", "to this day", "has never since", "the last time".
- Say what happened. Never cite where the fact comes from: no "the archive", "the setlist", "my records", "on file", "the site". "They played Old Song", never "the setlist has Old Song".
- Count the way a person talks: "twice", "the first of four times I saw them", never "show number 1 of 4".
- No hashtags, links, emoji, "link in bio" or "read more". The link and the tags are added afterwards.
- Plain text, no formatting, and no dashes used as punctuation.
- The limits are counted in characters, spaces included. If a line is over, say less. Never abbreviate or drop words to fit.

Return the hook, the caption and the beats.`;

/** Years the text mentions that the sources do not. */
function strayYears(text: string, sources: string): string[] {
  const allowed = new Set(sources.match(/\b(?:19|20)\d{2}\b/g) ?? []);
  return [...new Set(text.match(/\b(?:19|20)\d{2}\b/g) ?? [])].filter(y => !allowed.has(y));
}

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** "41", "forty-one" or "forty one" as a number; null for anything else. */
function numberFrom(phrase: string): number | null {
  const p = phrase.trim().toLowerCase();
  if (/^\d+$/.test(p)) return Number(p);
  const [a, b] = p.split(/[-\s]+/);
  const tens = TENS.indexOf(a);
  if (tens > 1) {
    const unit = b === undefined ? 0 : UNITS.indexOf(b);
    return unit >= 0 && unit < 10 ? tens * 10 + unit : null;
  }
  const unit = UNITS.indexOf(a);
  return unit >= 0 && b === undefined ? unit : null;
}

/** "N years ago today" (or tonight, or to the day) stated with a number other than the real one. */
function wrongAnniversary(text: string, ages: number[]): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b((?:[a-z]+[- ])?[a-z]+|\d+) years? ago,? (?:today|tonight|to the day|this)/gi)) {
    const whole = numberFrom(m[1]);
    const n = whole ?? numberFrom(m[1].split(/[-\s]+/).pop()!);
    if (n !== null && !ages.includes(n)) out.push(m[0]);
  }
  return out;
}

// Things only he could know about a night. Each is allowed when the brief's own
// text has the word (a song called "Purple Rain", a memory that it rained).
const SUPPLIED_ONLY: Array<[RegExp, string]> = [
  [/\b(?:rain(?:ed|ing|y)?|pouring|drizzl\w+|storm\w*|snow\w*|wind(?:y)?|fog(?:gy)?|humid|sweltering|freezing|chilly|cold|hot|sunny|sunset|sunburn\w*)\b/i, "the weather"],
  [/\b(?:the|a|that) (?:\w+ )?(?:crowd|audience) (?:was|were|went|sang|roared|cheered|loved|danced|knew)\b|\b(?:sold[- ]out|packed|half[- ]empty|standing room)\b|\b(?:crowd|everyone|everybody) (?:sang|roared|cheered|danced|went wild)\b/i, "the crowd"],
  [/\b(?:I|we) (?:\w+ )?(?:loved|adored|hated|enjoyed|was (?:blown away|thrilled|moved|stunned|amazed|floored|hooked|disappointed)|were (?:blown away|thrilled|moved|stunned|amazed|floored|hooked|disappointed)|couldn['’]t believe|got emotional|was in awe)\b|\bblew (?:me|us) away\b|\b(?:my|our) (?:favou?rite|heart)\b/i, "a feeling"],
  [/\b(?:loud|deafening|ear-?splitting|sweaty|smoky|muddy|dusty)\b|\b(?:sounded|looked|smelled|smelt|tasted) \w+/i, "how it sounded or looked"],
];

// A verdict against a performer has no brief that allows it.
const CRITICAL = /\b(?:tired|sloppy|boring|bored|dull|flat|off[- ]key|out of tune|phoned[- ]in|phoning it in|lazy|terrible|awful|bad|worst|weak|mediocre|disappointing|let[- ]?down|past (?:his|her|their) (?:prime|best)|washed[- ]up|forgettable|lifeless|going through the motions)\b/i;

/** Detail the brief does not supply, and criticism or "still", which no brief supplies. */
export function unsuppliedDetail(text: string, sources: string): string[] {
  const out: string[] = [];
  // As whole words: "hot" is not supplied by "photos", nor "cold" by an act called Coldplay.
  const inSources = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(sources);
  for (const [re, what] of SUPPLIED_ONLY) {
    const hit = text.match(re);
    if (hit && !inSources(hit[0])) out.push(`"${hit[0]}" is ${what}, and the brief does not give it. Say only what the brief says.`);
  }
  const harsh = text.match(CRITICAL);
  if (harsh && !inSources(harsh[0])) out.push(`"${harsh[0]}" reads as criticism. Nothing critical of a performer goes out.`);
  const still = text.match(/\b(?:still|to this day|ever since|never since)\b/i);
  if (still && !inSources(still[0])) out.push(`"${still[0]}" may not be true next year. Say what happened then.`);
  return out;
}

export type ChannelLengths = Record<keyof typeof CHANNEL_LIMITS, number>;

/**
 * What each channel counts for this caption once its adapter has added the link
 * line, in that channel's own unit. Tags and mentions are added per channel
 * later: Bluesky trims them to fit; Mastodon and Instagram do not, so
 * `TAG_ALLOWANCE` is added for those two.
 */
export function channelLengths(caption: string, linkText: string): ChannelLengths {
  return {
    bluesky: graphemeLength(`${caption}\n${linkText}`),
    mastodon: mastodonWeight(`${caption}\n\n${linkText} https://example.org/`) + TAG_ALLOWANCE,
    x: graphemeLength(caption) + 1 + X_LINK,
    instagram: `${caption}\n\n${linkText.replace(/\s*→\s*$/, "")}: link in bio.`.length + TAG_ALLOWANCE,
  };
}

const WE = /\b[Ww]e\b|\b[Oo]ur\b|\b[Uu]s\b/;

/** The checks code can make. Each string is one problem, worded for the writer to fix. */
export function gateSocial(copy: SocialCopy, brief: SocialBrief): string[] {
  const { base } = brief;
  const sources = renderSocialSources(brief);
  const fields: Array<[string, string, number]> = [
    ["hook", copy.hook, HOOK_MAX],
    ["caption", copy.caption, CAPTION_MAX],
    ...copy.beats.map((b, i): [string, string, number] => [`beat ${i + 1}`, b, HOOK_MAX]),
  ];
  const text = fields.map(([, t]) => t).join("\n");
  const problems: string[] = [];

  // Length: each field against its budget, then the caption as each channel will count it.
  for (const [label, t, max] of fields) {
    if (!t.trim()) problems.push(`The ${label} is empty.`);
    else if (graphemeLength(t) > max) problems.push(`The ${label} is ${graphemeLength(t)} characters; the limit is ${max}. Say less.`);
  }
  if (copy.beats.length && (copy.beats.length < BEATS_MIN || copy.beats.length > BEATS_MAX)) {
    problems.push(`There are ${copy.beats.length} beats. Give ${BEATS_MIN} to ${BEATS_MAX}, or none.`);
  }
  const lengths = channelLengths(copy.caption, brief.linkText);
  for (const [channel, limit] of Object.entries(CHANNEL_LIMITS) as Array<[keyof ChannelLengths, number]>) {
    if (lengths[channel] > limit) problems.push(`With its link the caption comes to ${lengths[channel]} on ${channel}; the limit there is ${limit}. Shorten the caption.`);
  }

  const cited = text.match(/\b(?:archives?|setlists?|my records?|on file|database)\b/i);
  if (cited) problems.push(`It says "${cited[0]}". Say what happened; do not cite where the fact is kept.`);
  if (/[—–]|\s-\s/.test(text)) problems.push("It uses a dash as punctuation. Use a full stop or a comma.");
  if (/[*_]{2}|^#|\[[^\]]+\]\(/m.test(text)) problems.push("It has formatting. Plain text only.");
  // A title in the brief may end in "?" or "!"; anything else is a question or a shout.
  const marks = (text.match(/[\p{L}\p{N}'’]+[!?]/gu) ?? []).filter(m => !sources.includes(m));
  if (marks.length) problems.push(`It has a question or an exclamation mark ("${marks[0]}"). Use plain statements.`);
  for (const y of strayYears(text, sources)) problems.push(`It mentions ${y}, which is not in the brief.`);

  // Only shows he was at, and only ones that are over.
  for (const i of notAttended(base.shows)) problems.push(i.detail);
  for (const s of base.shows.filter(s => s.date >= base.today)) problems.push(`${s.date}: this show has not happened yet`);

  for (const i of indoorWords(text, base.shows.map(s => s.setting))) problems.push(i.detail);
  for (const i of unknownNames(text, [sources])) problems.push(i.detail);
  const unremembered = base.shows.filter(s => !base.memories.some(m => m.show === s.date)).map(s => s.date);
  for (const i of unsourcedRecollection(text, unremembered.length === 0)) problems.push(i.detail);
  problems.push(...unsuppliedDetail(text, sources));
  const company = base.shows.some(s => s.attendedBy === "both") || base.memories.some(m => WE.test(m.fact));
  if (WE.test(text) && !company) problems.push('It says "we", but the brief does not say who else was there. Use "I".');
  if (!/\b(?:I|I'd|I've|I'm|my|me|we|our)\b/.test(copy.caption)) problems.push('The caption is not in the first person. He was there; say "I".');

  if (brief.anniversary) {
    const ages = [brief.anniversary.age, ...(brief.anniversary.others ?? []).map(o => o.age)];
    for (const wrong of wrongAnniversary(text, ages)) {
      problems.push(`"${wrong}" is the wrong count. ${ages.length > 1 ? `The shows were ${ages.sort((a, b) => b - a).join(", ")} years ago today.` : `The show was ${ages[0]} years ago today.`}`);
    }
  }

  if (brief.card) {
    for (const off of hookOffCard(copy.hook, brief.card, brief.card.note)) {
      problems.push(`${off[0].toUpperCase()}${off.slice(1)}. Write the hook about that show or about the whole story, and put the other show in the caption.`);
    }
  }

  for (const venue of new Set(base.shows.map(s => s.venue))) {
    const acted = fields.map(([, t]) => venuePersonification(t, venue)).find(Boolean);
    if (acted) problems.push(`"${acted}": a venue is a building and does not act. Give the verb to a person.`);
  }

  // The rules already kept in voice-check.ts: phrases the owner has struck out,
  // claims that go out of date, verdicts on performers, hashtags and links, a hook
  // that restates the headline, a sentence lifted from the note or from a memory,
  // and an On This Day caption that never says it is one.
  const names = base.shows.flatMap(s => [s.headliner, ...s.openers, s.venue, s.cityState]);
  const lifted = [brief.note?.body ?? "", ...base.memories.map(m => m.fact)].filter(Boolean).join("\n");
  for (const issue of checkSocial({
    hook: copy.hook,
    caption: copy.caption,
    ...(copy.beats.length ? { beats: copy.beats } : {}),
    ...(brief.note ? { headline: brief.note.headline } : {}),
    ...(lifted ? { derivedFrom: { prose: lifted, names } } : {}),
    ...(brief.anniversary ? { anniversary: { age: brief.anniversary.age } } : {}),
  })) {
    // Lengths and the first person are reported above in the writer's terms.
    if (issue.severity === "error" && !["budget", "empty", "venue-personification"].includes(issue.rule)) problems.push(issue.detail);
  }
  return [...new Set(problems)];
}

// ── Judge ────────────────────────────────────────────────────────────────────

export const SOCIAL_JUDGE_SYSTEM = `You are the editor who decides whether a short social post is fit to go out under one man's name. It is for his personal concert archive: a picture card with a line of large type on it (the hook), a caption beside it, and sometimes a few further card lines (beats). You did not write it. He stopped the earlier posts because they did not read as though a person wrote them for other people, so be hard to please: a post that is merely free of errors is not good enough, and a post that sounds like a brand account fails.

You are given the brief the writer worked from and the draft. The brief is the only source of truth. Check every statement in the draft against it. The list of his recent posts in the brief is there for comparison only and is not a source of facts.

Score each of these from 1 to 5. A 4 means you would post it as it stands; a 3 means it needs work.

- worthTelling: would someone who goes to a lot of concerts say this to a friend, and would the friend be glad to hear it? Does the caption stand on its own, naming the act and saying what happened? Mark down a hook and caption that say the same thing twice (except an On This Day post with no memory in the brief, where the hook is rightly just the anniversary and the caption repeats it and adds one fact, and one for a date with several shows, where both rightly name the shows), a post that teases instead of telling, beats that pad, and a post that opens or runs like one of his recent posts.
- wasThere: does it read as someone who was at these shows, and never as coverage of an event, a summary of data or an account run by a tool? Is it "I", with "we" only where the brief says who was with him (his wife, or the people in one of his memories)?
- plain: are the sentences plain and direct? Mark down any line written to be quoted, a closing clause that sums up or lands a flourish, "not X but Y", threes for rhythm, questions, addressing the reader, superlatives, marketing warmth, or a hook that is a slogan or a teaser.
- faithful: is every fact in the brief, with the arithmetic right? For an On This Day post, is the number of years the one the brief gives? Is every memory or feeling one the brief gives, in the same meaning and not enlarged? With no memory of a show in the brief there must be none in the draft.

List under mustFix anything that cannot go out, quoting the words:
- a fact, number, date, name or song that is not in the brief, or is wrong against it
- a memory, feeling or sensory detail the brief does not give
- a person named who is not a performer
- anything critical of a performer, or praise of one that is not his own word from a memory in the brief
- a claim that could stop being true ("still", "to this day", "has never since")
- "room" or "hall" for a venue the brief does not mark as indoors
- a line that exists only to sound good
- a sentence copied from the note or from one of his memories
- when the brief says which show the card's picture is from: a hook about a different single show, or a hook that reads as though separate times happened at once
- a count, a rank or a position the brief does not state in those words, worked out from a list in it ("the first of twelve acts I saw that year")
- a clause that only says he was there ("and I was in the room"), or wording nobody uses in conversation
- citing the archive, the setlist, his records or the site in place of saying what happened, or counting the way a database does ("number 1 of 4")
An empty list means nothing must change. Then give a summary of one or two sentences for the owner.`;

/**
 * The proofreader sees the post and nothing else, as someone scrolling past it
 * would. The judge reads with the brief beside it and forgives a line that is
 * true to the brief but says nothing to a stranger.
 */
export const SOCIAL_PROOFREADER_SYSTEM = `You are proofreading a short social post before it goes out under one man's name, for his personal concert archive. You have only the post, exactly as someone scrolling past it would: a line of large type on a picture card (the hook), the caption beside it, and sometimes a few further card lines (beats). The card also shows the act, the venue, the city and the date. You cannot check its facts and should not try. Your job is to find the places where a reader would stop and wonder what a sentence means or why it is there.

Test every sentence and clause:

- Can it be understood by someone who knows nothing else about him? Flag anything that leans on something the post does not say.
- Is every "he", "it", "they", "there" and "that" clear about what it stands for?
- Does it tell the reader something? Flag a clause that only says he was at the show, or one that restates what the words before it already said.
- Do the hook and the caption say the same thing twice? One case is fine: a hook that only says how many years ago today he saw the act, with a caption that says so again and adds something.
- Does anything in it contradict anything else in it?
- When the post shows what is printed under the hook, read the hook with it, as a reader would. Flag a hook that seems to be about a different show from the one printed under it, or that makes separate times sound like one stretch or one night.
- Is there a typo, a dropped or doubled word, or a sentence that does not parse?

Do not flag style, word choice, length, or anything you would merely have written differently. Do not ask for more detail or more feeling. A plain sentence that can be understood and says one thing is fine.

List each problem with the exact words quoted from the post and one sentence saying what a reader would trip on. An empty list means the post reads cleanly, and most finished posts should.`;

/** Formats the post the way the proofreader is shown it: with the card's own lines under the hook, when they are known. */
export function socialProofText(copy: SocialCopy, card?: SocialCard): string {
  return [
    `Hook: ${copy.hook}`,
    ...(card ? ["", "Printed on the card under the hook:", cardLines(card)] : []),
    "",
    `Caption: ${copy.caption}`,
    ...(copy.beats.length ? ["", "Beats:", ...copy.beats.map((b, i) => `${i + 1}. ${b}`)] : []),
  ].join("\n");
}

// ── The loop ─────────────────────────────────────────────────────────────────

export interface SocialDraft extends SocialCopy {
  id: string;
  kind: SocialBrief["kind"];
  shows: string[];
  status: "draft";
  /** True when the gates, the judge and the proofreader were all satisfied. */
  passed: boolean;
  writtenOn: string;
  writer: string;
  judge: string;
  revisions: number;
  judgement: Judgement | null;
  /** What the proofreader tripped on in the final draft: empty when it read cleanly, null when it was never proofread. */
  proof?: ProofNote[] | null;
  /** Gate and proofreading problems left in the final draft, if any. */
  unresolved: string[];
  /** The caption with its link line as each channel counts it, against that channel's limit. */
  lengths: Record<string, { length: number; limit: number }>;
}

export interface WriteSocialOptions {
  client?: Client;
}

const clean = (c: SocialCopy): SocialCopy => ({
  hook: c.hook.trim(),
  caption: c.caption.trim(),
  beats: (c.beats ?? []).map(b => b.trim()).filter(Boolean),
});

export async function writeSocial(id: string, brief: SocialBrief, options: WriteSocialOptions = {}): Promise<SocialDraft> {
  const client = options.client ?? new Anthropic();
  const briefText = renderSocialBrief(brief);
  const turns: Anthropic.MessageParam[] = [{ role: "user", content: briefText }];
  let model = WRITER_MODEL;
  let copy: SocialCopy = { hook: "", caption: "", beats: [] };
  let judgement: Judgement | null = null;
  let proof: ProofNote[] | null = null;
  let problems: string[] = [];
  let revisions = 0;

  for (let attempt = 0; attempt <= MAX_REVISIONS; attempt++) {
    // Thinking is left to the writer model: Fable rejects an explicit "disabled".
    const ask = (m: string) =>
      askJson<SocialCopy>(client, { model: m, system: SOCIAL_WRITER_SYSTEM, output_config: { format: { type: "json_schema", schema: COPY_SCHEMA } }, messages: turns }, "Social writer");
    let reply = await ask(model);
    if (reply.refused && model === WRITER_MODEL) {
      model = WRITER_FALLBACK_MODEL;
      reply = await ask(model);
    }
    if (reply.refused) {
      // A refusal part-way keeps the draft already paid for; it is saved as not passed.
      if (attempt === 0) throw new Error("Social writer: both models declined the request");
      problems = [...problems, "The writer declined to revise this draft."];
      break;
    }
    copy = clean(reply.value);
    revisions = attempt;

    problems = gateSocial(copy, brief);
    judgement = null;
    proof = null;
    if (problems.length === 0) {
      const judged = await askJson<Judgement>(
        client,
        {
          model: JUDGE_MODEL,
          thinking: { type: "adaptive" },
          system: SOCIAL_JUDGE_SYSTEM,
          output_config: { format: { type: "json_schema", schema: JUDGEMENT_SCHEMA } },
          messages: [{ role: "user", content: `THE BRIEF\n\n${briefText}\n\nTHE DRAFT\n\nHook: ${copy.hook}\n\nCaption: ${copy.caption}\n\nBeats: ${copy.beats.length ? copy.beats.map((b, i) => `\n${i + 1}. ${b}`).join("") : "none"}` }],
        },
        "Social judge",
      );
      if (judged.refused) {
        problems = ["The judge declined to read this draft, so nobody has checked it."];
        break;
      }
      judgement = judged.value;
      if (passes(judgement)) {
        // Only now, and without the brief: the last reader has what a stranger has.
        const read = await askJson<{ problems: ProofNote[] }>(
          client,
          {
            model: PROOFREADER_MODEL,
            thinking: { type: "adaptive" },
            system: SOCIAL_PROOFREADER_SYSTEM,
            output_config: { format: { type: "json_schema", schema: PROOF_SCHEMA } },
            messages: [{ role: "user", content: socialProofText(copy, brief.card) }],
          },
          "Social proofreader",
        );
        if (read.refused) {
          problems = ["The proofreader declined to read this draft, so nobody has proofread it."];
          break;
        }
        proof = read.value.problems;
        if (proof.length === 0) break;
      }
    }
    if (attempt === MAX_REVISIONS) break;

    const proofNotes = (proof ?? []).map(f => `"${f.quote}": ${f.problem}`);
    const notes = problems.length
      ? problems
      : proofNotes.length
        ? ["A proofreader who had only the post, and not the brief, tripped on these. Keep everything else as it is.", ...proofNotes]
        : [
          ...judgement!.mustFix.map(f => `"${f.quote}": ${f.problem}`),
          ...Object.entries(judgement!.scores).filter(([, s]) => s < PASS_SCORE).map(([k, s]) => `An editor scored "${k}" ${s} of 5.`),
          `The editor's summary: ${judgement!.summary}`,
        ];
    turns.push(
      { role: "assistant", content: JSON.stringify(copy) },
      { role: "user", content: `An editor read that draft and it cannot go out yet.\n\n${notes.map(n => `- ${n}`).join("\n")}\n\nWrite it again from the brief. Fix these by changing what the post says, not by rewording the same thing. If a line cannot be fixed, say something else that is in the brief.` },
    );
  }

  const lengths = channelLengths(copy.caption, brief.linkText);
  return {
    id,
    kind: brief.kind,
    hook: copy.hook,
    caption: copy.caption,
    beats: copy.beats,
    shows: brief.base.shows.map(s => s.date),
    status: "draft",
    passed: problems.length === 0 && judgement !== null && passes(judgement) && proof !== null && proof.length === 0,
    writtenOn: brief.base.today,
    writer: model,
    judge: JUDGE_MODEL,
    revisions,
    judgement,
    proof,
    unresolved: [...problems, ...(proof ?? []).map(f => `Proofreading: "${f.quote}": ${f.problem}`)],
    lengths: Object.fromEntries((Object.keys(CHANNEL_LIMITS) as Array<keyof ChannelLengths>).map(c => [c, { length: lengths[c], limit: CHANNEL_LIMITS[c] }])),
  };
}

// ── Drafts on disk ───────────────────────────────────────────────────────────

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

/** Captions of the newest passed drafts, newest first, leaving out the one being written. */
export function recentCaptions(root: string, exceptId: string): string[] {
  const dir = join(root, SOCIAL_DRAFTS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => f.endsWith(".json"))
    .map(f => readJson<SocialDraft | null>(join(dir, f), null))
    .filter((d): d is SocialDraft => d !== null && d.passed && d.id !== exceptId && Boolean(d.caption))
    .sort((a, b) => b.writtenOn.localeCompare(a.writtenOn) || a.id.localeCompare(b.id))
    .slice(0, RECENT_SHOWN)
    .map(d => d.caption);
}

export function saveSocialDraft(root: string, draft: SocialDraft): string {
  mkdirSync(join(root, SOCIAL_DRAFTS_DIR), { recursive: true });
  const path = join(root, SOCIAL_DRAFTS_DIR, `${draft.id}.json`);
  writeFileSync(path, JSON.stringify(draft, null, 2) + "\n");
  return path;
}

export function printSocialDraft(draft: SocialDraft): void {
  console.log(`\n${draft.passed ? "PASSED" : "NOT PASSED"} after ${draft.revisions} revision(s), written by ${draft.writer}\n`);
  console.log(`Hook (${graphemeLength(draft.hook)}/${HOOK_MAX}): ${draft.hook}`);
  console.log(`Caption (${graphemeLength(draft.caption)}/${CAPTION_MAX}): ${draft.caption}`);
  draft.beats.forEach((b, i) => console.log(`Beat ${i + 1} (${graphemeLength(b)}/${HOOK_MAX}): ${b}`));
  console.log(`With the link: ${Object.entries(draft.lengths).map(([c, l]) => `${c} ${l.length}/${l.limit}`).join(", ")}`);
  if (draft.judgement) console.log(`Scores: ${JSON.stringify(draft.judgement.scores)}\nEditor: ${draft.judgement.summary}`);
  for (const f of draft.judgement?.mustFix ?? []) console.log(`Must fix: "${f.quote}": ${f.problem}`);
  console.log(draft.proof == null ? "Proofread: not reached" : draft.proof.length ? "Proofread: tripped" : "Proofread: clean");
  for (const p of draft.unresolved) console.log(`Unresolved: ${p}`);
}

// ── CLI: posts for drafted notes ─────────────────────────────────────────────

/**
 * The brief for a post about a drafted note. The note must be ready: either it passed its own
 * gates and judge, or the owner approved it. A note he edited by hand after the judge is
 * approved without being judged again, and it is as ready as one that passed.
 */
export function buildNoteSocialBrief(note: NoteDraft, proposals: ProposalFile["proposals"], sources: BriefSources, recent: string[] = [], card?: SocialCard): SocialBrief {
  if (!note.passed && !note.approvedOn) throw new Error(`The note "${note.id}" has not passed; a post is not written for a note that is not ready`);
  const proposal = proposals.find(p => p.id === note.id);
  if (!proposal) throw new Error(`No proposal "${note.id}" in ${PROPOSALS_PATH}`);
  return {
    kind: "note",
    base: buildBrief(proposal, sources),
    note: { headline: note.headline, body: note.body },
    ...(card ? { card } : {}),
    linkText: LINK_TEXT.linerNote,
    recent,
  };
}

async function main() {
  const root = process.cwd();
  const data = (name: string) => join(root, "public/data", name);
  const arg = (flag: string) => {
    const i = process.argv.indexOf(flag);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const id = arg("--id");
  const notesDir = join(root, NOTE_DRAFTS_DIR);
  const notes = (existsSync(notesDir) ? readdirSync(notesDir) : [])
    .filter(f => f.endsWith(".json"))
    .map(f => readJson<NoteDraft>(join(notesDir, f), null as never));
  const socialId = (n: NoteDraft) => `note-${n.id}`;

  // Named: that note. Unnamed: every passed or approved note with no social draft yet.
  const chosen = id ? notes.filter(n => n.id === id) : notes.filter(n => (n.passed || n.approvedOn) && !existsSync(join(root, SOCIAL_DRAFTS_DIR, `${socialId(n)}.json`)));
  if (id && chosen.length === 0) throw new Error(`No note draft "${id}" in ${NOTE_DRAFTS_DIR}`);
  if (chosen.length === 0) {
    console.log("No passed note is waiting for a social draft.");
    return;
  }

  const proposals = readJson<ProposalFile>(join(root, PROPOSALS_PATH), { proposals: [] }).proposals;
  const sources: BriefSources = {
    concerts: readJson<{ concerts: LeadConcert[] }>(data("concerts.json"), { concerts: [] }).concerts,
    setlists: readJson<{ entries: LeadSetlist[] }>(data("setlists-cache.json"), { entries: [] }).entries,
    photos: readJson<{ assets: LeadPhoto[] }>(data("media-index.json"), { assets: [] }).assets,
    ownerFacts: readJson<unknown>(join(root, "data/owner-facts.json"), {}),
    today: todayIn(),
  };

  // The card is drawn from the published note, so a note that is not on the site yet has none,
  // and its hook is checked against the card again when it is about to post.
  const published = readJson<{ posts: LinerNotesPost[] }>(data("liner-notes.json"), { posts: [] }).posts;
  const cardSources = {
    concerts: readJson<{ concerts: PayloadSources["concerts"] }>(data("concerts.json"), { concerts: [] }).concerts,
    artistsMetadata: readJson<PayloadSources["artistsMetadata"]>(data("artists-metadata.json"), {}),
    venuesMetadata: readJson<PayloadSources["venuesMetadata"]>(data("venues-metadata.json"), {}),
  };

  for (const note of chosen) {
    const post = published.find(p => p.id === `story-${note.id}`);
    const card = post ? socialCardFor(post, cardSources) : undefined;
    const brief = buildNoteSocialBrief(note, proposals, sources, recentCaptions(root, socialId(note)), card);
    if (process.argv.includes("--brief")) {
      console.log(renderSocialBrief(brief), "\n");
      continue;
    }
    const draft = await writeSocial(socialId(note), brief);
    saveSocialDraft(root, draft);
    printSocialDraft(draft);
  }
}

if (process.argv[1]?.endsWith("write-social.ts")) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
