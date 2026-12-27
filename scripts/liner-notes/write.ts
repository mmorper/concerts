/**
 * The note writer: one accepted story proposal in, one draft Liner Note out.
 *
 *   brief (code)  →  writer (model)  →  gates (code)  →  judge (another model)
 *                        ↑______________ one or two revisions ______________|
 *
 * The brief is everything the writer may use: the finding, the shows it rests
 * on (bill, venue, setlist, photos), what the owner has said he remembers of
 * those shows, and any outside fact someone has verified. The writer is told
 * the rules of the Writing Standard (.claude/skills/liner-notes-voice/SKILL.md)
 * and nothing about tone beyond them.
 *
 * Nothing here publishes. A draft is written to data/note-drafts/ for the owner
 * to read; it carries the judge's scores and anything left unresolved.
 *
 * Run:  npm run write:note -- --id <proposal id>   (needs ANTHROPIC_API_KEY)
 *       npm run write:note                         (every accepted proposal with no draft)
 *       npm run write:note -- --id <id> --brief    (prints the brief; no model call)
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { loadOwnerFacts, memoriesOf, type OwnerFact } from "./fact-sheet";
import { indoorWords, notAttended, unknownNames, unsourcedRecollection, venueSetting, type VenueSetting } from "./gates";
import { ownerAttended } from "../utils/attendance";
import { normalizeArtistName } from "../../src/utils/normalize.ts";
import { EMPTY_ALIAS_MAP, billingsOf, buildAliasMap, canonicalOf, relatedActs, type AliasMap } from "./artist-aliases";
import { todayIn, type LeadConcert, type LeadSetlist, type LeadPhoto } from "./leads";
import { PROPOSALS_PATH, factText, type Proposal, type ProposalFile } from "./propose";

export const WRITER_MODEL = "claude-fable-5-2";
/** Used once if the writer model declines the request. */
export const WRITER_FALLBACK_MODEL = "claude-opus-5-5";
/** A different model from the writer, so a draft is not marked by its own author. */
export const JUDGE_MODEL = "claude-opus-5-5";
/** Reads the finished note cold, with no brief. See PROOFREADER_SYSTEM. */
export const PROOFREADER_MODEL = "claude-opus-5-5";
export const DRAFTS_DIR = "data/note-drafts";
export const MAX_REVISIONS = 2;
export const MIN_WORDS = 20;
export const MAX_WORDS = 450;
/** Every rubric score must reach this for a draft to pass. */
export const PASS_SCORE = 4;

// ── The brief ────────────────────────────────────────────────────────────────

export interface BriefShow {
  date: string;
  weekday: string;
  headliner: string;
  openers: string[];
  venue: string;
  cityState: string;
  setting: VenueSetting;
  /** "me": the owner went without his wife. "both": they went together. */
  attendedBy?: LeadConcert["attendedBy"];
  /** One line per act with a setlist on file. */
  setlists: string[];
  photos: number;
}

/** A night the note is not about, listed so that a count or a gap in it comes out right. */
export interface OtherNight {
  date: string;
  headliner: string;
  openers: string[];
  venue: string;
  cityState: string;
  attendedBy?: LeadConcert["attendedBy"];
}

export interface Brief {
  today: string;
  title: string;
  finding: string;
  shows: BriefShow[];
  /**
   * Every other night he saw an act on these bills, under any of its names, or
   * an act that shares a member with one. A proposal lists the nights that
   * caught its eye, not every one that bears on it, and a writer shown four of
   * eight will count four.
   */
  otherNights: OtherNight[];
  memories: OwnerFact[];
  /** Notes already on the site that tell one of these nights. The new note does not tell it again. */
  told?: Array<{ headline: string; body: string }>;
  /** Facts from outside the archive that have been verified. Unverified ones are not passed on. */
  checked: string[];
}

export interface BriefSources {
  concerts: LeadConcert[];
  setlists: LeadSetlist[];
  photos: LeadPhoto[];
  ownerFacts: unknown;
  today: string;
  settingOf?: (venueNormalized: string) => VenueSetting;
  /** Which billings are one act, and which acts share a member. Without it only exact names match. */
  aliases?: AliasMap;
  /** Notes on the site, so a new note does not tell again what one of them tells. */
  published?: PublishedNote[];
}

/** As much of a published note as the brief needs. */
export interface PublishedNote {
  id: string;
  headline: string;
  prose: string;
  detector?: string;
  deepLinks?: Array<{ url: string }>;
}

/**
 * Story notes on the site that tell one of the nights he has a memory of. His
 * memory of a night is told once: three drafts in a row retold the same day on
 * a lawn because each brief carried it as if new.
 */
export function alreadyTold(proposal: Proposal, memories: OwnerFact[], published: PublishedNote[]): Array<{ headline: string; body: string }> {
  const remembered = new Set(memories.map(m => m.show));
  return published
    .filter(n => n.detector === "story" && n.id !== `story-${proposal.id}`)
    .filter(n => (n.deepLinks ?? []).some(l => [...remembered].some(d => l.url.includes(`show=${d}`))))
    .map(n => ({ headline: n.headline, body: n.prose }));
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function setlistLine(s: LeadSetlist): string | null {
  const songs = (s.setlist?.sets?.set ?? []).flatMap(set => set.song ?? []).filter(song => song.name && !song.tape);
  if (!songs.length) return null;
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const names = songs.map(song => {
    // setlist.fm sometimes credits an act's own song back to the act; that is not a cover.
    const cover = song.cover && !same(song.cover.name, s.artistName) ? `${song.cover.name} cover` : "";
    const marks = [cover, song.with ? `with ${song.with.name}` : ""].filter(Boolean);
    return marks.length ? `${song.name} (${marks.join(", ")})` : song.name!;
  });
  const partial = s.setlist?.partial ? " (incomplete: the rest of the set and the order are unknown)" : "";
  return `${s.artistName}${partial}: ${names.join("; ")}`;
}

/** A proposal that names a show missing from the archive cannot be briefed. */
/** Every billing that is, or shares a member with, an act on one of these bills. */
function kin(bills: Array<{ headliner: string; openers?: string[] }>, aliases: AliasMap): Set<string> {
  const slugs = new Set<string>();
  for (const b of bills) {
    for (const name of [b.headliner, ...(b.openers ?? [])]) {
      const slug = canonicalOf(aliases, normalizeArtistName(name));
      for (const act of [slug, ...relatedActs(aliases, slug)]) {
        const canonical = canonicalOf(aliases, act);
        slugs.add(canonical);
        for (const billing of billingsOf(aliases, canonical)) slugs.add(billing);
      }
    }
  }
  return slugs;
}

/** The nights outside the proposal that he attended and that an act on its bills, or its kin, played. */
export function otherNightsOf(proposal: Proposal, sources: BriefSources): OtherNight[] {
  const aliases = sources.aliases ?? EMPTY_ALIAS_MAP;
  const cited = new Set(proposal.shows);
  const family = kin(sources.concerts.filter(c => cited.has(c.date)), aliases);
  return sources.concerts
    .filter(c => !cited.has(c.date) && c.date < sources.today && ownerAttended(c.attendedBy))
    .filter(c => [c.headliner, ...(c.openers ?? [])].some(name => family.has(normalizeArtistName(name)) || family.has(canonicalOf(aliases, normalizeArtistName(name)))))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(c => ({ date: c.date, headliner: c.headliner, openers: c.openers ?? [], venue: c.venue, cityState: c.cityState, attendedBy: c.attendedBy }));
}

export function buildBrief(proposal: Proposal, sources: BriefSources): Brief {
  const settingOf = sources.settingOf ?? venueSetting;
  const shows = proposal.shows.map(date => {
    const c = sources.concerts.find(x => x.date === date);
    if (!c) throw new Error(`"${proposal.title}" cites ${date}, which is not in the archive`);
    return {
      date,
      weekday: WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()],
      headliner: c.headliner,
      openers: c.openers ?? [],
      venue: c.venue,
      cityState: c.cityState,
      setting: settingOf(c.venueNormalized),
      attendedBy: c.attendedBy,
      setlists: sources.setlists.filter(s => s.date === date).map(setlistLine).filter((l): l is string => l !== null),
      photos: sources.photos.filter(p => p.date === date && p.source === "personal").length,
    };
  });
  const memories = memoriesOf(loadOwnerFacts(sources.ownerFacts), proposal.shows);
  const told = alreadyTold(proposal, memories, sources.published ?? []);
  return {
    today: sources.today,
    title: proposal.title,
    finding: proposal.finding,
    shows,
    otherNights: otherNightsOf(proposal, sources),
    memories,
    ...(told.length ? { told } : {}),
    checked: (proposal.checked ?? []).map(factText),
  };
}

/** The month the owner and his wife married, as YYYY-MM. Before it she was his girlfriend. */
export const MARRIED_MONTH = "1995-07";

/**
 * How a show they went to together says who she was to him then. The day of
 * the wedding is not on file; they went to no show together that month.
 */
export function companionOn(date: string): string {
  return date.slice(0, 7) < MARRIED_MONTH
    ? `I went with my girlfriend, who is now my wife (we married in ${MARRIED_MONTH.slice(0, 4)})`
    : "I went with my wife";
}

export function renderBrief(brief: Brief): string {
  const lines = [`Today is ${brief.today}.`, "", `Working title: ${brief.title}`, `The finding: ${brief.finding}`, "", "The shows:"];
  for (const s of brief.shows) {
    const who = s.attendedBy === "both" ? companionOn(s.date) : "I went";
    const where = s.setting === "indoor" ? "indoors" : s.setting === "outdoor" ? "outdoors" : "indoors or outdoors not known";
    lines.push(
      `- ${s.weekday} ${s.date}: ${s.headliner}${s.openers.length ? `, with ${s.openers.join(", ")}` : ""}. ${s.venue}, ${s.cityState} (${where}). ${who}. ${s.photos} of my own photos.`,
    );
    for (const l of s.setlists) lines.push(`    Setlist, ${l}`);
    if (!s.setlists.length) lines.push("    No setlist on file.");
  }
  if (brief.otherNights.length) {
    lines.push("", "Every other night I saw one of these acts, under any name it has used, or an act that shares a member with one. The note is not about these nights and need not mention them, but any count, first, last or gap it states must be right against this whole list:");
    for (const n of brief.otherNights) {
      const who = n.attendedBy === "both" ? companionOn(n.date) : "I went";
      lines.push(`- ${n.date}: ${n.headliner}${n.openers.length ? `, with ${n.openers.join(", ")}` : ""}. ${n.venue}, ${n.cityState}. ${who}.`);
    }
  }
  lines.push("", "What I have said I remember of these shows:");
  if (brief.memories.length) {
    for (const m of brief.memories) lines.push(`- (${m.show}) ${m.fact}`);
    for (const s of brief.shows.filter(s => !brief.memories.some(m => m.show === s.date))) {
      lines.push(`- (${s.date}) Nothing. I have not been asked about this show, so the note states no memory, feeling or impression of it.`);
    }
  } else lines.push("- Nothing. I have not been asked about these shows, so the note states no memory, feeling or impression.");
  if (brief.told?.length) {
    lines.push(
      "",
      "Notes already on the site that tell some of these nights. A reader may have read them. Do not tell again what they tell: none of their memories, details or sentences. If this note needs one of those nights, name it in a clause and go on to what is new here:",
    );
    for (const t of brief.told) lines.push(`- "${t.headline}": ${t.body.replace(/\s*\n+\s*/g, " ")}`);
  }
  lines.push("", "Verified facts from outside the archive:");
  lines.push(...(brief.checked.length ? brief.checked.map(c => `- ${c}`) : ["- None."]));
  return lines.join("\n");
}

// ── Writer ───────────────────────────────────────────────────────────────────

export interface Draft {
  headline: string;
  body: string;
}

const DRAFT_SCHEMA = {
  type: "object",
  properties: { headline: { type: "string" }, body: { type: "string" } },
  required: ["headline", "body"],
  additionalProperties: false,
};

export const WRITER_SYSTEM = `You are writing a short note for one man's personal concert archive, in his voice. He has been going to shows since 1984 and keeps a record of every one. The notes are read by friends and by strangers who like live music. He was disappointed by earlier notes because they read like marketing copy produced to fill a slot, and he wants ones that read as a person telling another person something worth hearing.

You are given a brief. It is everything you know. Write the note as him, in the first person.

What a note is
- It is built on the finding in the brief: something the record of his shows turns up, such as a pattern across years or a connection between two nights. The note makes that finding clear to a reader who has never heard of the bands.
- He was at every show in the brief. Write as someone who was there, never as a reporter covering an event. Say "I". Say "we" only where the brief says who the others were: a show he went to with his wife ("my wife"; for a show the brief says was before they married she is "my girlfriend" or "my girlfriend, now my wife", and never "my wife at the time"), or a memory of his that says who he was with.
- If the brief lists notes already on the site, a reader may have read them. A memory he has told there is told: do not tell it again here, however good it is, and do not borrow that note's details to fill this one out. Naming the night in a clause is enough ("the fifteen-act day at Hyundai Pavilion"). This note earns its place with what those notes do not say.
- If the brief gives things he remembers, use them where they belong, in his meaning and without embroidering them. The note is still about the finding; it is not a retelling of what he remembers. Tell what he remembers in your own words and more briefly than he gave it, keeping the particulars that make it his: who he met (a performer by name; anyone else as "my neighbor", "a friend"), how he got there, what went wrong. Leave out only what has nothing to do with the finding or the night. Do not copy his sentences. If the brief gives no memories, state none: no feelings, no weather, no crowd, no "I remember", no impression of how anything looked or sounded.

Facts
- Use only facts in the brief. Dates, counts, song titles, who played and where all come from it. Do not add anything you know about a band, a song, a venue or a year from elsewhere, however sure you are. The "verified facts" list is the only outside knowledge you may use.
- Do the arithmetic carefully. If you state a number of years between two dates, work it out from the dates.
- Today's date is in the brief. Every show in it has already happened.

How it reads
- Plain sentences that say the thing. Start with the point; do not build up to it.
- Tell it as what happened, never as what his records show. The brief is built from his archive and from setlists, but he would not say so, and neither do you: write "he played several Stray Cats songs", never "my archive credits these songs to Stray Cats"; write "Lee Rocker came out for one song", never "the setlist has Lee Rocker joining". Do not mention the archive, his records, a setlist, an entry or data. Where he has said he does not remember something that happened, say it happened and that he does not remember it.
- Use the words he would use telling a friend about the night. Say what the band did and what he did: "they played two of his solo songs", "I remember that". Do not step back and describe the pattern for the reader ("this time the borrowing went the other way", "the roles were reversed", "the two nights mirror each other"), and do not dress a plain act in a writer's verb or phrase ("I noticed it as it happened", "it registered", "it struck me"). If a sentence only announces what the next sentence then says, cut it.
- Count the way a person talks. "Almost two years", "a long dry stretch", "a lot". Give an exact date, or a count of days, only where that number is the point of the note.
- No sentence written to be quoted. No closing line that sums up or reflects on what the note just said; stop when the story is told.
- No "not X but Y" constructions, no lists of three for rhythm, no questions put to the reader, no addressing the reader.
- No superlatives or verdicts of your own ("legendary", "iconic", "unforgettable"), and nothing critical of any performer. If one of his memories praises a performer, you may give that as his opinion, in his word.
- Name performers. Name no one else: other people are "my wife", "my girlfriend", "my neighbor", "a friend", "the kids".
- Call a venue by its name, or "the venue" or "the stage". Use "room" or "hall" only for a venue the brief marks as indoors.
- Nothing that could be untrue next year: no "still", "to this day", "has never since", "the last time".
- Length follows the story. Two or three sentences is a fine note, and most run under 250 words. Use paragraphs only if there is more than one thing to tell. Never pad, and cut any sentence the note reads as well without.
- Plain text. An album title may be wrapped in single asterisks. No other formatting, and no dashes used as punctuation.

The headline
- A plain label for the story, the way a person would title a photo album page. No colon-and-number formula, no pun, no teaser.

Return the headline and the body.`;

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Years the text mentions that are neither a show's year nor present in the brief's own text. */
function strayYears(text: string, briefText: string): string[] {
  const allowed = new Set(briefText.match(/\b(?:19|20)\d{2}\b/g) ?? []);
  return [...new Set(text.match(/\b(?:19|20)\d{2}\b/g) ?? [])].filter(y => !allowed.has(y));
}

const COPIED_WORDS = 10;

/**
 * The first run of ten words the text shares with a memory, or null. Retelling
 * is wanted; transcription is not. A run that is half or more names from the bill is
 * let through: who played can only be said one way.
 */
function copiedRun(text: string, memories: string[], names: string[]): string | null {
  const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];
  // "The", "and" and "of" sit inside act and venue names but are not names.
  const named = new Set(names.flatMap(words).filter(w => !/^(?:the|and|of|at|in|on|a|an|for|to|with|by)$/.test(w)));
  const body = words(text);
  const sources = memories.map(m => ` ${words(m).join(" ")} `);
  for (let i = 0; i + COPIED_WORDS <= body.length; i++) {
    const slice = body.slice(i, i + COPIED_WORDS);
    if (slice.filter(w => named.has(w)).length >= COPIED_WORDS / 2) continue;
    const run = slice.join(" ");
    if (sources.some(m => m.includes(` ${run} `))) return run;
  }
  return null;
}

/** The checks code can make. Each string is one problem, worded for the writer to fix. */
export function gateDraft(draft: Draft, brief: Brief): string[] {
  const text = `${draft.headline}\n${draft.body}`;
  const briefText = renderBrief(brief);
  const problems: string[] = [];
  const words = wordCount(draft.body);
  if (!draft.headline.trim()) problems.push("There is no headline.");
  if (words < MIN_WORDS) problems.push(`The body is ${words} words; that is too short to tell the finding.`);
  if (words > MAX_WORDS) problems.push(`The body is ${words} words; cut it to under ${MAX_WORDS}.`);
  if (/[—–]|\s-\s/.test(draft.body)) problems.push("The body uses a dash as punctuation. Use a full stop or a comma.");
  if (/[*_]{2}|^#|\[[^\]]+\]\(/m.test(draft.body)) problems.push("The body has formatting other than single asterisks around an album title.");
  for (const y of strayYears(text, briefText)) problems.push(`It mentions ${y}, which is not in the brief.`);
  for (const i of notAttended(brief.shows)) problems.push(i.detail);
  for (const i of indoorWords(text, brief.shows.map(s => s.setting))) problems.push(i.detail);
  for (const i of unknownNames(text, [briefText])) problems.push(i.detail);
  // A memory of one show is no licence to remember another. With a memory behind
  // every show, whether the draft keeps to what he said is the judge's to decide.
  const unremembered = brief.shows.filter(s => !brief.memories.some(m => m.show === s.date)).map(s => s.date);
  for (const i of unsourcedRecollection(text, unremembered.length === 0)) {
    problems.push(
      brief.memories.length
        ? `${i.detail}. The brief has no memory of ${unremembered.join(", ")}; tell the shows he does remember without "I remember" or "I felt".`
        : i.detail,
    );
  }
  const cited = text.match(/\b(?:archives?|setlists?|my records?|databases?|spreadsheets?)\b/i);
  if (cited) problems.push(`It says "${cited[0]}". He would not cite his records; say what happened.`);
  const copied = copiedRun(
    draft.body,
    brief.memories.map(m => m.fact),
    brief.shows.flatMap(s => [s.headliner, ...s.openers, s.venue, s.cityState]),
  );
  if (copied) problems.push(`"${copied}…" is copied from what he said. Retell it in fewer words of your own, or leave it out.`);
  const retold = copiedRun(
    draft.body,
    (brief.told ?? []).map(t => t.body),
    brief.shows.flatMap(s => [s.headliner, ...s.openers, s.venue, s.cityState]),
  );
  if (retold) problems.push(`"${retold}…" is already in a note on the site. Do not tell that part again; say what is new here.`);
  const WE = /\b[Ww]e\b|\b[Oo]ur\b|\b[Uu]s\b/;
  const company = brief.shows.some(s => s.attendedBy === "both") || brief.memories.some(m => WE.test(m.fact));
  if (WE.test(text) && !company) {
    problems.push('It says "we", but the brief does not say who else was there. Use "I".');
  }
  return problems;
}

// ── Judge ────────────────────────────────────────────────────────────────────

export interface Judgement {
  /** 1 to 5 each. */
  scores: { worthTelling: number; wasThere: number; plain: number; faithful: number };
  /** Things that must change before the note could be shown to anyone. */
  mustFix: Array<{ quote: string; problem: string }>;
  /** One or two sentences for the owner on what the note does and does not do. */
  summary: string;
}

export const JUDGEMENT_SCHEMA = {
  type: "object",
  properties: {
    scores: {
      type: "object",
      properties: {
        worthTelling: { type: "integer" },
        wasThere: { type: "integer" },
        plain: { type: "integer" },
        faithful: { type: "integer" },
      },
      required: ["worthTelling", "wasThere", "plain", "faithful"],
      additionalProperties: false,
    },
    mustFix: {
      type: "array",
      items: {
        type: "object",
        properties: { quote: { type: "string" }, problem: { type: "string" } },
        required: ["quote", "problem"],
        additionalProperties: false,
      },
    },
    summary: { type: "string" },
  },
  required: ["scores", "mustFix", "summary"],
  additionalProperties: false,
};

export const JUDGE_SYSTEM = `You are the editor who decides whether a short first-person note is fit to go on one man's personal concert archive. You did not write it. He has rejected earlier notes because they did not read as though a person wrote them for other people to read, so be hard to please: a note that is merely free of errors is not good enough.

You are given the brief the writer worked from and the draft. The brief is the only source of truth. Check every statement in the draft against it.

Score each of these from 1 to 5. A 4 means you would publish it as it stands; a 3 means it needs work.

- worthTelling: would someone who goes to a lot of concerts say this to a friend, and would the friend be glad to hear it? Is the finding clear to a reader who does not know the bands? Does every sentence earn its place? Mark down a note that could lose a third of its words and say the same thing, particulars included.
- wasThere: does it read as someone who was at these shows, and never as coverage of an event or a summary of data? Is it "I" throughout, with "we" only where the brief says who was with him (his wife, or the people in one of his memories)?
- plain: are the sentences plain and direct? Mark down any build-up before a point, any line written to be quoted, a closing sentence that sums up or reflects, "not X but Y", threes for rhythm, questions to the reader, superlatives, marketing warmth, or a headline that is a formula or a teaser.
- faithful: is every fact in the brief, with the arithmetic right? Where the brief lists other nights he saw these acts, is every count, first, last and gap right against the whole list and not only the shows the note is about? Is every memory or feeling one the brief gives, in the same meaning and not enlarged? With no memories in the brief there must be none in the draft.

List under mustFix anything that cannot be published, quoting the words:
- a fact, number, date, name or song that is not in the brief, or is wrong against it
- a memory, feeling or sensory detail the brief does not give
- a person named who is not a performer
- anything critical of a performer, or praise of one that is not his own word from a memory in the brief. His own preference for one kind of show over another, given in a memory, is neither.
- a claim that could stop being true ("still", "to this day", "has never since")
- "room" or "hall" for a venue the brief does not mark as indoors
- a sentence that exists only to sound good
- a sentence that describes the pattern instead of telling what happened ("this time the borrowing went the other way"), or wording nobody uses in conversation ("I noticed it as it happened")
- a fact attributed to his archive, his records, a setlist or data ("the setlist has", "my archive credits") instead of simply stated
- a memory from the brief copied out sentence for sentence
- a memory or detail that a note already on the site tells (the brief lists them), told again here beyond a clause naming the night
An empty list means nothing must change. Then give a summary of one or two sentences for the owner.`;

export function passes(j: Judgement): boolean {
  return j.mustFix.length === 0 && Object.values(j.scores).every(s => s >= PASS_SCORE);
}

// ── The proofreader ──────────────────────────────────────────────────────────

/** One thing a cold reader tripped on: the words, and what is wrong with them. */
export interface ProofNote {
  quote: string;
  problem: string;
}

export const PROOF_SCHEMA = {
  type: "object",
  properties: {
    problems: {
      type: "array",
      items: {
        type: "object",
        properties: { quote: { type: "string" }, problem: { type: "string" } },
        required: ["quote", "problem"],
        additionalProperties: false,
      },
    },
  },
  required: ["problems"],
  additionalProperties: false,
};

/**
 * The proofreader sees the note and nothing else. The judge reads with the
 * brief beside it, so a sentence that is true to the brief passes even when it
 * has no business where it sits; a reader has only the page.
 */
export const PROOFREADER_SYSTEM = `You are proofreading a short first-person note before it goes on one man's personal concert archive. You have only the note, exactly as a visitor to the site would. You cannot check its facts and should not try. Your job is to find the places where a reader would stop and wonder why a sentence is there or what it means.

Read it once straight through, then go back paragraph by paragraph. For each paragraph, say to yourself what it is about. Then test every sentence in it:

- Does it belong to what the paragraph is about? A sentence about something else, however interesting, is a problem, and so is an aside that the note never connects to anything.
- Does it follow from the sentence before it? Flag a jump the reader has to guess their way across.
- Does it lean on something the note has not said yet, or says only later? Flag "that night", "the third one", "also", "again" and the like when the reader cannot tell what they point back to.
- Is every "he", "it", "they", "there" and "that" clear about what it stands for?
- Is anything said twice?
- Does it contradict another sentence in the note?
- Is there a typo, a dropped or doubled word, or a sentence that does not parse?

Also check that the headline is about what the note is actually about.

Do not flag style, word choice, length, or anything you would merely have written differently. Do not ask for more detail or more feeling. A plain sentence that belongs where it is and can be understood is fine.

List each problem with the exact words quoted from the note and one sentence saying what a reader would trip on. An empty list means the note reads cleanly, and most finished notes should.`;

/** Formats the note the way the proofreader is shown it. */
export function proofText(draft: Draft): string {
  return `Headline: ${draft.headline}\n\n${draft.body}`;
}

// ── The loop ─────────────────────────────────────────────────────────────────

export type Client = Pick<Anthropic, "messages">;

export async function askJson<T>(client: Client, params: Record<string, unknown>, label: string): Promise<{ value: T; refused: boolean }> {
  const message = await client.messages.create({
    max_tokens: 16000,
    ...params,
  } as Anthropic.MessageCreateParamsNonStreaming);
  if (message.stop_reason === "refusal") return { value: undefined as T, refused: true };
  if (message.stop_reason !== "end_turn") throw new Error(`${label}: stopped with "${message.stop_reason}", no usable answer`);
  const text = message.content.flatMap(b => (b.type === "text" ? [b.text] : [])).join("");
  return { value: JSON.parse(text) as T, refused: false };
}

export interface NoteDraft extends Draft {
  id: string;
  shows: string[];
  status: "draft" | "published";
  /** True when the gates, the judge and the proofreader were all satisfied. */
  passed: boolean;
  writtenOn: string;
  /** The day the owner approved the draft. Set by hand on his word, never by a model. */
  approvedOn?: string;
  writer: string;
  judge: string;
  revisions: number;
  judgement: Judgement | null;
  /**
   * What the proofreader found in the final draft. Empty means it read
   * cleanly; null means the draft never got as far as a proofread. Absent on
   * drafts written before the proofreader existed.
   */
  proof?: ProofNote[] | null;
  /** Gate and proofreading problems left in the final draft, if any. */
  unresolved: string[];
}

export interface WriteOptions {
  client?: Client;
}

export async function writeNote(id: string, brief: Brief, options: WriteOptions = {}): Promise<NoteDraft> {
  const client = options.client ?? new Anthropic();
  const briefText = renderBrief(brief);
  const turns: Anthropic.MessageParam[] = [{ role: "user", content: briefText }];
  let model = WRITER_MODEL;
  let draft: Draft = { headline: "", body: "" };
  let judgement: Judgement | null = null;
  let proof: ProofNote[] | null = null;
  let problems: string[] = [];
  let revisions = 0;

  for (let attempt = 0; attempt <= MAX_REVISIONS; attempt++) {
    // Thinking is left to the writer model: Fable rejects an explicit "disabled".
    const ask = (m: string) =>
      askJson<Draft>(client, { model: m, system: WRITER_SYSTEM, output_config: { format: { type: "json_schema", schema: DRAFT_SCHEMA } }, messages: turns }, "Note writer");
    let reply = await ask(model);
    if (reply.refused && model === WRITER_MODEL) {
      model = WRITER_FALLBACK_MODEL;
      reply = await ask(model);
    }
    if (reply.refused) {
      // A refusal part-way keeps the draft already paid for; it is saved as not passed.
      if (attempt === 0) throw new Error("Note writer: both models declined the request");
      problems = [...problems, "The writer declined to revise this draft."];
      break;
    }
    draft = { headline: reply.value.headline.trim(), body: reply.value.body.trim() };
    revisions = attempt;

    problems = gateDraft(draft, brief);
    judgement = null;
    proof = null;
    if (problems.length === 0) {
      const judged = await askJson<Judgement>(
        client,
        {
          model: JUDGE_MODEL,
          thinking: { type: "adaptive" },
          system: JUDGE_SYSTEM,
          output_config: { format: { type: "json_schema", schema: JUDGEMENT_SCHEMA } },
          messages: [{ role: "user", content: `THE BRIEF\n\n${briefText}\n\nTHE DRAFT\n\nHeadline: ${draft.headline}\n\n${draft.body}` }],
        },
        "Note judge",
      );
      if (judged.refused) {
        problems = ["The judge declined to read this draft, so nobody has checked it."];
        break;
      }
      judgement = judged.value;
      if (passes(judgement)) {
        // Only now, and without the brief: the last reader has what a visitor has.
        const read = await askJson<{ problems: ProofNote[] }>(
          client,
          {
            model: PROOFREADER_MODEL,
            thinking: { type: "adaptive" },
            system: PROOFREADER_SYSTEM,
            output_config: { format: { type: "json_schema", schema: PROOF_SCHEMA } },
            messages: [{ role: "user", content: proofText(draft) }],
          },
          "Note proofreader",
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
        ? [
            "A proofreader who had only the note, and not the brief, tripped on these. Keep everything else as it is.",
            ...proofNotes,
          ]
        : [
            ...judgement!.mustFix.map(f => `"${f.quote}": ${f.problem}`),
            ...Object.entries(judgement!.scores).filter(([, s]) => s < PASS_SCORE).map(([k, s]) => `An editor scored "${k}" ${s} of 5.`),
            `The editor's summary: ${judgement!.summary}`,
          ];
    turns.push(
      { role: "assistant", content: JSON.stringify(draft) },
      { role: "user", content: `An editor read that draft and it cannot run yet.\n\n${notes.map(n => `- ${n}`).join("\n")}\n\nWrite it again from the brief. Fix these by changing what the note says, not by rewording the same thing. If a sentence cannot be fixed, leave it out.` },
    );
  }

  return {
    id,
    headline: draft.headline,
    body: draft.body,
    shows: brief.shows.map(s => s.date),
    status: "draft",
    passed: problems.length === 0 && judgement !== null && passes(judgement) && proof !== null && proof.length === 0,
    writtenOn: brief.today,
    writer: model,
    judge: JUDGE_MODEL,
    revisions,
    judgement,
    proof,
    unresolved: [...problems, ...(proof ?? []).map(f => `Proofreading: "${f.quote}": ${f.problem}`)],
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

async function main() {
  const root = process.cwd();
  const data = (name: string) => join(root, "public/data", name);
  const arg = (flag: string) => {
    const i = process.argv.indexOf(flag);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const id = arg("--id");
  const proposals = readJson<ProposalFile>(join(root, PROPOSALS_PATH), { proposals: [] }).proposals;
  const draftPath = (p: Proposal) => join(root, DRAFTS_DIR, `${p.id}.json`);

  // Named: any idea the owner has not declined. Unnamed: accepted ideas with no draft yet.
  const chosen = id
    ? proposals.filter(p => p.id === id && p.status !== "declined")
    : proposals.filter(p => p.status === "accepted" && !existsSync(draftPath(p)));
  if (id && chosen.length === 0) throw new Error(`No proposal "${id}" in ${PROPOSALS_PATH}, or the owner declined it`);
  // A published note's draft file holds the text he approved. Writing over it
  // would lose that; a new version starts from a new proposal.
  for (const p of chosen) {
    const kept = readJson<{ status?: string } | null>(draftPath(p), null);
    if (kept?.status === "published") throw new Error(`"${p.id}" is published; its approved draft is not written over`);
  }
  if (chosen.length === 0) {
    console.log("No accepted proposal is waiting for a draft.");
    return;
  }

  const sources: BriefSources = {
    concerts: readJson<{ concerts: LeadConcert[] }>(data("concerts.json"), { concerts: [] }).concerts,
    setlists: readJson<{ entries: LeadSetlist[] }>(data("setlists-cache.json"), { entries: [] }).entries,
    photos: readJson<{ assets: LeadPhoto[] }>(data("media-index.json"), { assets: [] }).assets,
    ownerFacts: readJson<unknown>(join(root, "data/owner-facts.json"), {}),
    published: readJson<{ posts: PublishedNote[] }>(data("liner-notes.json"), { posts: [] }).posts,
    today: todayIn(),
    aliases: buildAliasMap(readJson<unknown>(join(root, "data/artist-aliases.json"), {})),
  };

  for (const proposal of chosen) {
    const brief = buildBrief(proposal, sources);
    if (process.argv.includes("--brief")) {
      console.log(renderBrief(brief), "\n");
      continue;
    }
    const note = await writeNote(proposal.id, brief);
    mkdirSync(join(root, DRAFTS_DIR), { recursive: true });
    writeFileSync(draftPath(proposal), JSON.stringify(note, null, 2) + "\n");
    console.log(`\n${note.passed ? "PASSED" : "NOT PASSED"} after ${note.revisions} revision(s), written by ${note.writer}\n`);
    console.log(`${note.headline}\n\n${note.body}\n`);
    if (note.judgement) console.log(`Scores: ${JSON.stringify(note.judgement.scores)}\nEditor: ${note.judgement.summary}`);
    for (const f of note.judgement?.mustFix ?? []) console.log(`Must fix: "${f.quote}": ${f.problem}`);
    for (const p of note.unresolved) console.log(`Unresolved: ${p}`);
  }
}

if (process.argv[1]?.endsWith("write.ts")) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
