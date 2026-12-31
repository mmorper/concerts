/**
 * Now Spinning's matching rules — a thin layer over the archive's own.
 *
 * Titles are compared with `foldSongTitle` / `songIndexKeys` and acts with `actKey`, the same
 * fail-closed rules the rest of the archive uses. Nothing here re-decides what makes two titles
 * the same song. This file adds only what Shazam's input needs:
 *
 *   - `actKeysFor`: try the act name as given, then with a featured act dropped
 *   - `archiveKeysFor`: the same, for a name that may be written in Cyrillic
 *   - `tidyTitle` / `stripFeat`: tidy what goes on screen
 *   - `nearKeys`: looser keys that may only ever SOFTEN a "never heard" claim
 *   - `rulesFingerprint`: lets the Worker tell when the index was built with different rules
 *
 * The index builder (scripts/build-now-spinning-index.ts) and the Worker both import this file,
 * so the two sides of every comparison are folded by the same code.
 *
 * Spec: docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md §Data
 */

import { foldSongTitle, songIndexKeys } from "../../../scripts/utils/song-title.js";
import { actKey } from "../../../scripts/utils/act-name.js";

export { actKey, foldSongTitle };

/**
 * Every strict key a title answers to: the fold of the whole title first, then each part of a
 * medley written with a spaced slash ("Head Over Heels / Broken" answers to "Head Over Heels").
 * Strict keys decide every positive statement on the screen.
 */
export function titleKeys(title: string): string[] {
  const whole = foldSongTitle(title);
  const keys = new Set<string>(whole ? [whole] : []);
  for (const k of songIndexKeys(title)) if (k) keys.add(k);
  return [...keys];
}

/** Bracketed text, removed outright — only for near-miss keys, never for strict ones. */
const ANY_BRACKETS = /\s*[([][^)\]]*[)\]]\s*/g;

/**
 * Looser keys, used for ONE purpose: to stop the screen saying "never heard this one live" when
 * something close is on a setlist ("Mr. DNA" against "Smart Patrol/Mr. DNA"). They never make
 * the screen say "heard". All bracketed text goes, any slash splits, and a part must have four
 * letters or more, so "Let/s Get Lost" doesn't answer to "Let".
 */
export function nearKeys(title: string): string[] {
  const keys = new Set<string>();
  const add = (s: string) => {
    const k = foldSongTitle(s.replace(ANY_BRACKETS, " ")).replace(/ /g, "");
    if (k.length >= 4) keys.add(k);
  };
  add(title);
  for (const part of title.split("/")) add(part);
  for (const k of titleKeys(title)) if (k.replace(/ /g, "").length >= 4) keys.add(k.replace(/ /g, ""));
  return [...keys];
}

/** The near-miss key for Shazam's title, compared against `nearKeys` of setlist titles. */
export function nearKey(title: string): string {
  return foldSongTitle(title.replace(ANY_BRACKETS, " ")).replace(/ /g, "");
}

/**
 * The act as Shazam names it, reduced to `actKey`s, full name first. The second key drops a
 * featured or paired act ("Depeche Mode feat. X" → Depeche Mode, "Queen & David Bowie" → Queen).
 * It is only a fallback: "Echo & the Bunnymen" must be tried whole before it becomes "Echo".
 */
export function actKeysFor(artist: string): string[] {
  const keys = [actKey(artist), actKey(cleanArtist(artist))].filter(Boolean);
  return [...new Set(keys)];
}

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};
/** Cyrillic in Latin letters, as Discogs often lists a song that Shazam names in Cyrillic. */
export const latin = (s: string) => s.normalize("NFC").toLowerCase().replace(/[а-яё]/g, (c) => CYRILLIC[c]);

/** A letter of another script. Marks, digits and punctuation shared between scripts don't count. */
const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;

/**
 * A Cyrillic name or title spelled out, or null when part of it can't be: a letter Russian doesn't have
 * ("Є", "ї") would be dropped, and what's left could be another name altogether.
 */
function spelledOut(s: string): string | null {
  const plain = latin(s);
  return OTHER_SCRIPT.test(plain) ? null : plain;
}

/**
 * One act under two names, as `actKey`s, where nothing in the spelling says so: the archive has the one,
 * and records or Shazam the other. Only names that no other act of note goes by.
 */
const SAME_ACT = [
  ["omd", "orchestralmanoeuvresindark"],
  ["yaz", "yazoo"],
  // Not one name but one singer: Mike counts his Adam Ant shows as Adam and the Ants.
  ["adamant", "adamants"],
];
/** The names above that are a band's in their own right: a record of theirs keeps the name on its sleeve. */
const KEEPS_NAME = ["adamants"];
export const keepsName = (artist: string): boolean => actKeysFor(stripFeat(artist)).some((k) => KEEPS_NAME.includes(k));
/** The archive's name for an act whose Discogs name is shared, by the exact Discogs name, number included. */
const DISCOGS_NAMES = new Map([["The Beat (2)", "The English Beat"]]);
/**
 * Names Shazam uses for more than one act, and the one Mike means. "The Beat" is The English Beat at
 * home (his call, 2026-12-30), and an American band too: a record of theirs would be taken for the
 * wrong band. Discogs numbers its namesakes, so its names never go through this list (`discogsKeysFor`).
 */
const SHARED_NAMES = new Map([["beat", "englishbeat"]]);
/** Only as "The Beat": `actKey` drops "the", and BEAT is another band again. */
const isTheBeat = (artist: string): boolean => /^the beat$/i.test(cleanArtist(artist));

/**
 * The keys to look an act up in the archive by. The archive files acts under a–z, so a name written in
 * Cyrillic, even in part, is spelled out: "Бумага" is looked up as "bumaga". There is more than one way
 * to spell a name out, so when `sure` is false a hit is a hit, but a miss proves nothing. What a–z the
 * name has of its own is tried last ("Бумага (Paper)" may be filed as "Paper"). Nor does a miss prove
 * anything for a name that several acts share.
 */
export function archiveKeysFor(artist: string): { keys: string[]; sure: boolean } {
  const own = actKeysFor(artist);
  const other = OTHER_SCRIPT.test(artist);
  const keys = (other ? [...actKeysFor(spelledOut(artist) ?? ""), ...own] : own).flatMap((k) => SAME_ACT.find((names) => names.includes(k)) ?? (isTheBeat(artist) && SHARED_NAMES.has(k) ? [SHARED_NAMES.get(k)!, k] : k));
  return { keys: [...new Set(keys)], sure: !other && (isTheBeat(artist) || !keys.some((k) => SHARED_NAMES.has(k))) };
}

/** `archiveKeysFor` a name as Discogs gives it, whose number tells namesakes apart. A miss proves nothing for a shared one. */
export function discogsKeysFor(name: string): { keys: string[]; sure: boolean } {
  const known = DISCOGS_NAMES.get(name.replace(/\*$/, ""));
  const own = actKeysFor(cleanName(name));
  if (!known && own.some((k) => SHARED_NAMES.has(k))) return { keys: own, sure: false };
  return archiveKeysFor(known ?? cleanName(name));
}

/** Discogs adds " (2)" to a name to tell namesakes apart, and "*" to a credited variation. */
export const cleanName = (name: string): string => name.replace(/\*$/, "").replace(/ \(\d+\)$/, "");

/**
 * Compares a song's title with setlist titles. Setlists name songs in a–z, so a title in Cyrillic is
 * spelled out and both sides are brought to one spelling where two are common ("Tsvety" and "Cvety",
 * "Ryzhyi" and "Ryzhiy"). As with an act's name, a miss then proves nothing (`sure`).
 */
export function titleMatcher(title: string): { key: string; near: string; sure: boolean; fold: (key: string) => string } {
  if (!OTHER_SCRIPT.test(title)) return { key: foldSongTitle(title), near: nearKey(title), sure: true, fold: (k) => k };
  // Another script's title is compared by the a–z it has of its own, as in "灯 (Lantern)".
  if (!/\p{Script=Cyrillic}/u.test(title)) return { key: foldSongTitle(title), near: nearKey(title), sure: false, fold: (k) => k };
  const plain = spelledOut(title) ?? "";
  const fold = (k: string) => k.replace(/ts/g, "c").replace(/y/g, "i");
  return { key: fold(foldSongTitle(plain)), near: fold(nearKey(plain)), sure: false, fold };
}

/** Drop a featured or paired act. Matching fallback only; never used for display. */
export function cleanArtist(artist: string): string {
  return artist.replace(/\s+(feat\.?|featuring|ft\.?|with|&|and)\s+.*$/i, "").trim();
}

/** For display: drop only "feat. X". "&" and "and" are part of real names (Kool & the Gang). */
export function stripFeat(artist: string): string {
  return artist.replace(/\s+[([]?(feat\.?|featuring|ft\.)\s+.*$/i, "").trim();
}

const NOISE = /\b(remaster(ed)?|live|version|mix|edit|mono|stereo|single|demo|bonus|deluxe|anniversary|explicit)\b/i;

/**
 * For display, when the archive has no spelling of its own: drop only Shazam's noise
 * ("(Remastered 2006)", "- Single Version"), never real words like "(Don't Fear) The Reaper".
 */
export function tidyTitle(title: string): string {
  const out = title
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (m, inner: string) => (NOISE.test(inner) ? "" : m))
    .replace(/\s+[-–—]\s+[^-–—]*$/, (m) => (NOISE.test(m) ? "" : m))
    .trim();
  return out || title.trim();
}

/**
 * A short hash of the rules applied to fixed samples. The site and the Worker deploy separately
 * and both contain these rules; if one deploys a change first, their keys stop agreeing and real
 * matches are missed without any error. The builder writes this into the manifest, the Worker
 * computes it from its own copy, and a mismatch reads as "index unavailable".
 */
export function rulesFingerprint(): string {
  const samples = [
    "Everything Counts (Remastered 2006)", "Smart Patrol/Mr. DNA", "Head Over Heels / Broken",
    "(Don't Fear) The Reaper", "[10 Good Reasons for Modern Drugs]", "Dancing With Myself",
    "Song (feat. Someone) - Live", "With or Without You", "Just Can’t Get Enough", "Salt & Pepper",
  ];
  const acts = ["Echo & the Bunnymen", "Run‐D.M.C.", "The Beach Boys", "Depeche Mode feat. X", "Tone-Lōc"];
  const parts = [
    ...samples.map((s) => `${titleKeys(s).join(",")}|${nearKeys(s).join(",")}`),
    ...acts.map((a) => actKeysFor(a).join(",")),
  ];
  return fnv1a(parts.join("\n"));
}

/** FNV-1a, 32-bit. Small, pure, and identical in Node and a Worker. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
