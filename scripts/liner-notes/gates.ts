/**
 * Writing gates: mechanical checks every piece of published text must pass,
 * whatever wrote it. They sit beside `voice-check.ts` (phrase bans, perishable
 * claims, critical verdicts) and cover the rules of the shared writing standard
 * in `.claude/skills/liner-notes-voice/SKILL.md` that code can decide:
 *
 *  - a venue that is not indoors is never called a room or a hall
 *  - no person is named except performers
 *  - recollection ("I remember…") appears only where the owner supplied it
 *  - a first-person note is only written about a show the owner attended
 *
 * Whether a note is worth telling, or reads as coverage, is a judgement and
 * belongs to the rubric, not here.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { ownerAttended, type AttendedBy } from "../utils/attendance";

export type VenueSetting = "indoor" | "outdoor" | "unsure";

export interface GateIssue {
  rule: "indoor-word" | "unknown-name" | "unsourced-recollection" | "not-attended";
  detail: string;
}

const settingsByPath = new Map<string, Record<string, VenueSetting>>();

/** Indoors or outdoors, by normalized venue name. Unlisted venues are "unsure". */
export function venueSetting(venueNormalized: string, path = join(process.cwd(), "data/venue-settings.json")): VenueSetting {
  let settings = settingsByPath.get(path);
  if (!settings) {
    settings = (JSON.parse(readFileSync(path, "utf8")) as { venues: Record<string, VenueSetting> }).venues;
    settingsByPath.set(path, settings);
  }
  return settings[venueNormalized] ?? "unsure";
}

// Words that put a roof over the audience. "house" and "floor" are left out:
// "full house" and "the floor" are said of stadiums too.
const INDOOR_WORDS: Array<[RegExp, string]> = [
  [/\b(?:the|that|this|a|same|whole|every) (?:\w+ )?rooms?\b/i, "room"],
  [/\brooms? (?:I|we|that|where|like)\b/i, "room"],
  [/\b(?:the|that|this|a) (?:\w+ )?hall\b/i, "hall"],
  [/\bceilings?\b/i, "ceiling"],
  [/\bindoors?\b/i, "indoors"],
  [/\bunder (?:the|one|that) roof\b/i, "roof"],
  [/\bfour walls\b/i, "walls"],
];

/**
 * Indoor words are allowed only where every venue in play is known to be indoors.
 * Pass the setting of each venue the text is about.
 */
export function indoorWords(text: string, venues: VenueSetting[]): GateIssue[] {
  if (venues.length > 0 && venues.every(v => v === "indoor")) return [];
  const seen = new Set<string>();
  for (const [re, word] of INDOOR_WORDS) if (re.test(text)) seen.add(word);
  return [...seen].map(word => ({
    rule: "indoor-word" as const,
    detail: `"${word}" used of a venue that is outdoors or not known to be indoors`,
  }));
}

const NOT_NAMES = new Set(
  ("I I'd I'll I'm I've The A An And But So It He She We They That This Those These There Then When Where What Who Why How " +
    "My Our His Her Their Its In On At By For From Of To With Without After Before During Until Since Not No Yes If As Or " +
    "One Two Three Four Five Six Seven Eight Nine Ten Both Each Every Some Most Many All Only Even Still Just Later Years " +
    "January February March April May June July August September October November December " +
    "Monday Tuesday Wednesday Thursday Friday Saturday Sunday GA VIP UK US DC LA " +
    "Everything Everyone Everybody Nothing Nobody Somebody Someone Something Anyone Anything Tonight Today Yesterday " +
    "Dad Mom Mum Grandma Grandpa " +
    "First Second Third Fourth Fifth Sixth Seventh Eighth Ninth Tenth Year New Christmas Halloween Thanksgiving " +
    "Easter Memorial Labor Independence " +
    "North South East West Northern Southern Eastern Western America American Europe European British English Scottish Irish").split(" "),
);

const HOLIDAY_BEFORE = /^(?:Christmas|Year['’]s|Valentine['’]s|Memorial|Labor|Independence|Thanksgiving)$/;

// What a person does at the start of a sentence: "Hortense drove us", "Ignatius and I went".
// Kept to verbs of doing: "was" and "had" follow ordinary words too ("Parking was a mess").
const AFTER_A_PERSON = /^(?:and|drove|came|took|went|said|bought|brought|met|joined|picked|paid|told)$/i;
// "Zebulon was there", "Zebulon had driven": the two words after the name, where they place a person.
const PLACES_A_PERSON = /^(?:was|is) (?:there|with|along|driving|standing|sitting|waiting)$|^had (?:come|driven|bought|brought|told|taken|met|picked|paid)$/i;

/**
 * Capitalised words that are neither a known proper noun nor ordinary sentence
 * furniture. In a note about a show, what is left is almost always a person's
 * name, and the standard allows none: people appear as "my wife", "my neighbor",
 * "a friend".
 *
 * `known` must carry every proper noun the text is entitled to: acts and their
 * members, venues, cities and regions, song and album titles, brands. Anything
 * capitalised that is missing from it is reported, by design: a false alarm
 * costs a retry, a missed name is published.
 *
 * The first word of a sentence is capitalised whatever it is, so it is reported
 * only when what follows is something a person does ("Hortense drove us", "Hortense was there").
 * A name before a bare "was" or "had" ("Hortense was late") still gets through; the
 * judge is the backstop for that.
 */
export function unknownNames(text: string, known: string[]): GateIssue[] {
  const knownWords = new Set<string>();
  for (const k of known) for (const w of k.split(/[^\p{L}\p{N}']+/u)) if (w) knownWords.add(w.toLowerCase());
  const found = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?:])\s+|\n+/)) {
    const words = sentence.match(/[\p{L}][\p{L}'’]*/gu) ?? [];
    words.forEach((raw, i) => {
      const w = raw.replace(/['’]s$/, "");
      if (!/^\p{Lu}\p{Ll}/u.test(w)) return;
      // "Let's Dance" is known as "let's", not "let"; "Saturdays" is a weekday.
      if (NOT_NAMES.has(w) || /^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days$/.test(w) || knownWords.has(w.toLowerCase())) return;
      if (knownWords.has(raw.toLowerCase().replace(/’/g, "'"))) return;
      // "Eve", "Day" and "Valentine" are also people's names, so they pass only as part of a holiday.
      if ((w === "Eve" || w === "Day") && HOLIDAY_BEFORE.test(words[i - 1] ?? "")) return;
      if (w === "Valentine" && /['’]s$/.test(raw) && words[i + 1] === "Day") return;
      const next = words[1] ?? "";
      if (i === 0 && !(/['’]s$/.test(raw) || AFTER_A_PERSON.test(next) || PLACES_A_PERSON.test(`${next} ${words[2] ?? ""}`))) return;
      found.add(w);
    });
  }
  return [...found].map(w => ({ rule: "unknown-name" as const, detail: `"${w}" is not a known act, venue, place or title — a person's name?` }));
}

const RECOLLECTION: RegExp[] = [
  /\b(?:I|we)(?:'ll|’ll| will| can)? (?:still |always )*(?:remember(?:ed)?|recall(?:ed)?)\b/i,
  /\b(?:I|we) can still (?:see|hear|feel|smell|picture)\b/i,
  /\b(?:I|we)(?:'ll|'d|'ve| will| would| have)? never (?:forget|forgot|forgotten)\b/i,
  /\bmade me cry\b|\b(?:I|we) teared up\b|\bchills down my spine\b/i,
  /\bwhat (?:I|we) remember\b/i,
  /\bmy (?:clearest |only |first )?memory\b/i,
  /\b(?:I|we) (?:felt|cried|wept|shivered|froze)\b/i,
  /\b(?:gave|give|gives) me (?:chills|goosebumps)\b/i,
  /\b(?:I|we) (?:had|got) (?:chills|goosebumps)\b/i,
  /\bmoved (?:me )?to tears\b/i,
];

/**
 * Memory is the owner's to supply. Without an interview answer behind the
 * note, text that claims to remember or to have felt something is invented.
 * (Whether sourced recollection matches the answer is the fact-checker's job.)
 */
export function unsourcedRecollection(text: string, hasOwnerMemory: boolean): GateIssue[] {
  if (hasOwnerMemory) return [];
  const hit = RECOLLECTION.find(re => re.test(text));
  return hit ? [{ rule: "unsourced-recollection", detail: `claims a memory or feeling (${hit.source}) with no owner interview behind it` }] : [];
}

/**
 * A first-person note needs the owner at every show it stands on. A show with
 * no attendance recorded does not count as attended: the standard says "only
 * shows the owner attended", and unknown is not a yes.
 */
export function notAttended(shows: Array<{ date: string; attendedBy?: AttendedBy }>): GateIssue[] {
  return shows
    .filter(s => !ownerAttended(s.attendedBy))
    .map(s => ({
      rule: "not-attended" as const,
      detail: s.attendedBy ? `${s.date}: the owner was not at this show` : `${s.date}: attendance is not recorded for this show`,
    }));
}
