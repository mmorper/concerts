/**
 * On This Day: the plain post, written by code from the archive's own records.
 *
 * No model is called and nothing is remembered. The words are fixed sentence
 * shapes filled from concerts.json: how long ago, who played, where, who
 * opened, and where the night falls among the times the owner has seen the act.
 * A sentence that cannot be filled from the data is left out, so the post can
 * be short but cannot say anything the archive does not hold.
 *
 * This is what goes out on a day that qualifies when the owner has not
 * approved a post of his own for it. An approved draft always wins
 * (index.ts, `--auto`).
 *
 * Three opening shapes are used in turn so the stream does not read as one
 * form letter. Which one a day gets is worked out from its date, never drawn
 * at random: the same day always produces the same words.
 */
import { CAPTION_MAX, HOOK_MAX } from "../syndication/budgets.ts";
import { graphemeLength } from "../syndication/text.ts";
import { normalizeArtistName } from "../../src/utils/normalize.ts";
import type { PostSocial } from "../../src/types/liner-notes.ts";
import type { Concert } from "../../src/types/concert.ts";
import type { BuiltPost } from "./build.ts";

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ORDINALS = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** A whole number in words, to ninety-nine; digits past that. */
export function inWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 99) return String(n);
  if (n < 20) return ONES[n];
  return n % 10 ? `${TENS[Math.floor(n / 10)]}-${ONES[n % 10]}` : TENS[n / 10];
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : xs.length === 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const yearsAgo = (age: number) => (age === 1 ? "a year ago today" : `${inWords(age)} years ago today`);

/** "Irvine Meadows" needs no "in Irvine" after it. */
function place(venue: string, city: string): string {
  return !city || venue.toLowerCase().includes(city.toLowerCase()) ? venue : `${venue} in ${city}`;
}

/** Every night the owner saw this act, as headliner or on the bill, oldest first. */
function nightsSeen(slug: string, concerts: Concert[]): Concert[] {
  return concerts
    .filter((c) => c.headlinerNormalized === slug || (c.openers ?? []).some((o) => normalizeArtistName(o) === slug))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Where this night sits among the times the owner has seen the act: "for the only time",
 * "for the first of four times", "for the third and most recent time". Never a judgement, only a
 * count, and nothing at all when the count cannot be put in words.
 */
function countPhrase(post: BuiltPost["post"], concerts: Concert[]): string {
  const nights = nightsSeen(post.artistNormalized, concerts);
  const index = nights.findIndex((c) => c.date === post.showDate);
  const n = nights.length;
  const nth = ORDINALS[index + 1];
  if (index === -1 || !nth) return "";
  if (n === 1) return " for the only time";
  if (index === n - 1) return ` for the ${nth} and most recent time`;
  return ` for the ${nth} of ${inWords(n)} times`;
}

function openerLine(openers: string[]): string | undefined {
  if (openers.length === 0) return undefined;
  if (openers.length <= 3) return `${list(openers)} opened.`;
  return `There were ${inWords(openers.length)} other acts on the bill.`;
}

function opening(post: BuiltPost["post"], concerts: Concert[]): string {
  const where = place(post.venue, post.city);
  const year = post.showDate.slice(0, 4);
  const seen = `I saw ${post.artist}${countPhrase(post, concerts)}`;
  // With a count the place is set off by a comma; without one it follows the name directly.
  const at = seen.endsWith(post.artist) ? ` at ${where}` : `, at ${where}`;
  // The shape turns on the date, so neighbouring posts differ and a day never changes its words.
  const shape = (post.age + Number(post.day.slice(3))) % 3;
  if (shape === 0) return `${capital(yearsAgo(post.age))} ${seen}${at}.`;
  if (shape === 1) return `On this day in ${year} ${seen}${at}.`;
  return `${seen} ${yearsAgo(post.age)}${at}.`;
}

/** The longest run of whole sentences, in order, that fits the caption budget. The first always stays. */
function fit(sentences: string[]): string {
  const kept = [sentences[0]];
  for (const s of sentences.slice(1)) {
    if (graphemeLength([...kept, s].join(" ")) <= CAPTION_MAX) kept.push(s);
  }
  return kept.join(" ");
}

/**
 * The plain hook and caption for a day's post.
 *
 * `concerts` must be the shows the owner attended (`attendedShows`): every count here is "times I
 * have seen them", and a show he was not at is not one.
 */
export function plainSocial(post: BuiltPost["post"], concerts: Concert[], now: string): PostSocial {
  const also = post.also ?? [];
  if (also.length) {
    // A day with several shows lists them, oldest first, and says no more.
    const nights = [{ showDate: post.showDate, artist: post.artist, venue: post.venue, city: post.city }, ...also].sort((a, b) =>
      a.showDate.localeCompare(b.showDate),
    );
    const each = nights.map((n) => `${n.artist} at ${n.venue} in ${n.showDate.slice(0, 4)}`);
    const caption = `On this day I saw ${list(each)}.`;
    const hook = `${capital(inWords(nights.length))} shows on this day, ${nights[0].showDate.slice(0, 4)} to ${nights[nights.length - 1].showDate.slice(0, 4)}.`;
    return checked({ hook, caption, authoredAt: now });
  }

  const show = concerts.find((c) => c.date === post.showDate && c.headlinerNormalized === post.artistNormalized);
  const sentences = [opening(post, concerts), openerLine(show?.openers ?? [])].filter((s): s is string => Boolean(s));
  const hook = `${post.artist} at ${post.venue}, ${yearsAgo(post.age)}.`;
  return checked({ hook, caption: fit(sentences), authoredAt: now });
}

/** A post over its budget is refused, not trimmed mid-sentence: the day then publishes nothing. */
function checked(social: PostSocial): PostSocial {
  if (graphemeLength(social.caption) > CAPTION_MAX) throw new Error(`the plain caption is ${graphemeLength(social.caption)} characters, over ${CAPTION_MAX}`);
  if (graphemeLength(social.hook) > HOOK_MAX) throw new Error(`the plain hook is ${graphemeLength(social.hook)} characters, over ${HOOK_MAX}`);
  return social;
}
