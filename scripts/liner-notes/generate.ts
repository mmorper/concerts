/**
 * Agentic Liner Notes — Story Generator
 *
 * Transforms ScoredFinding objects into first-person editorial prose using
 * the Anthropic API. Each finding gets one API call; results are validated
 * before being attached to the finding.
 *
 * Input:  ScoredFinding[]  (output of score.ts)
 * Output: ScoredFinding[]  with prose field populated on each finding
 *
 * Requires: ANTHROPIC_API_KEY environment variable
 */

import Anthropic from "@anthropic-ai/sdk";
import type { ClaimIssue, CopyFields } from "./verify-claims.ts";
import type { ScoredFinding } from "./types.ts";

// ── Public interface ──────────────────────────────────────────────────────────

export interface GenerateOptions {
  /** artists-metadata.json keyed by normalized artist name */
  artistsMetadata: Record<string, { bio?: string; formed?: string; genres?: string[] }>;
  /** artists-top-tracks.json keyed by normalized artist name */
  artistsTopTracks: Record<string, { tracks: Array<{ name: string; albumName?: string; previewUrl?: string }> }>;
  /**
   * When true, skip API calls and attach placeholder prose.
   * Used for pipeline dry-runs and testing.
   */
  dryRun?: boolean;
  /**
   * Today, as YYYY-MM-DD.
   *
   * The prompt hands the model `dataPoints` as raw JSON and used to say nothing
   * about when "now" is, so a date in the CURRENT year was unreadable: shown
   * `lastShow: { date: "2026-07-31" }` on 2026-09-07, the model wrote "my most
   * recent night there is booked for Nile Rodgers in July 2026" and "already on
   * the calendar" about a show five weeks past. It had no way to know. Three
   * separate regenerations made the same mistake.
   *
   * This is a missing FACT, not another rule — the distinction matters, because
   * adding rules to this prompt has been measured to make output worse.
   */
  today?: string;
  /**
   * The claim check (#529). Absent skips it — every existing caller and test
   * keeps its current behaviour. `getFactSheet` builds the fact sheet for one
   * finding's subjects (a function rather than a precomputed map, since
   * `generate()` processes a batch and each finding has different subjects).
   */
  getFactSheet?: (finding: ScoredFinding) => string;
  verifyClaims?: (factSheet: string, copy: CopyFields) => Promise<ClaimIssue[]>;
  /** Injected in tests so the loop runs without an API key. */
  client?: Pick<Anthropic, "messages">;
}

/* Sonnet 5 removed the sampling parameters — `temperature`, `top_p` and
   `top_k` all return a 400. There is no replacement knob for creative
   variation; the model handles it internally. The value this carried before
   the migration is recorded here so the change is legible, not silent. */
// Was: temperature 0.7, on claude-sonnet-4-6.
const MODEL = "claude-sonnet-5";
const MAX_TOKENS = 400;

/** Minimum and maximum acceptable prose word counts. */
const MIN_WORDS = 40;
const MAX_WORDS = 500;

// ── System prompt ─────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You write short, first-person liner notes for a personal concert archive spanning 1984 to present. You are the archive owner.

VOICE
- Always write in first person: "I saw," "I remember," "my concert history." Never "you" or "the archive owner."
- Tone: Product Marketer — warm, inviting, slightly reverent about live music. Like telling a friend about your record collection.
- Self-contained. Never reference "as mentioned above" or anything outside this post.

STRUCTURE
- 2–5 sentences. Aim for 60–150 words.
- Name specific artists, venues, and years from the data provided.
- Include at least one number (years, count, span, gap).
- End with something human: a reaction, a reflection, or a wry observation.

CATEGORY GUIDANCE
- Cultural Context: lead with the broader musical significance, bridge to "my experience of it."
- Personal Connection: lead with "I" and the personal moment, bridge to what it meant.
- Deep-Cut Correlation: lead with the surprising discovery, prove it with specific data, react to it.

CULTURAL CONTEXT RULES
You may include one cultural reference per post — but only if you are confident in it:
- ALWAYS ALLOWED: album names from the data I provide, artist formation years from the data, genres from the data.
- ALSO ALWAYS ALLOWED when the data points carry them: album release dates, how old a record was on the night, how many albums came before or after. These are sourced — state them plainly. Do NOT hedge with "around the time" or "roughly" for a fact I have given you exactly; hedging on data we actually hold reads as vagueness, not humility.
- ALLOWED WITH CARE: career milestones for well-known artists (breakups, reunions, hall of fame). Frame as approximate memory: "around the time," "that was the era of." Never cite specific dates or numbers not in my data.
- NEVER: chart positions, sales figures, cultural events unrelated to the artist, exact release dates not in the data, comparisons like "one of the greatest."
- NEVER name an album a song came from unless the data points give it to you. Same rule as the one below about invented numbers, applied to a different field: an album that sounds right and is wrong is a fabricated memory of a night I was actually in the room for. If the attribution is not there, write the sentence without the album.
- NEVER invent biographical specifics. No band-formation years, no ages, no distances, no "two miles from where they grew up," no "four years into their existence." If a number is not in the data points I gave you, it does not go in the post — this includes numbers you could plausibly infer. A number that sounds right and is wrong is the single worst thing this pipeline can produce.
When in doubt, leave it out — the concert data is interesting enough on its own.

TRAJECTORY POSTS (album-trajectory findings)
These are the only posts where I did not know how the story ended, and that gap is the whole point.
- The record named in definingAlbumTitle did NOT exist on the night. Write from inside that ignorance, then let the reader hold what I could not.
- topTrackCount/topTrackTotal is EVIDENCE — cite it ("three of the five songs I still reach for"). Never upgrade it into a verdict: not "their masterpiece," not "their most important record."
- albumsAfter is a count of what was still to come. Use it; it is the scale of what I could not see.

PERISHABLE CLAIMS — NEVER WRITE THESE
A post is permanent and is never revisited. Any sentence that is true today and false next year is
simply wrong, under my name, forever.
- NEVER: "they never made another record," "their last album," "that was the end of them."
- Facts about the future RELATIVE TO THE SHOW are permanent and welcome: "Violator was still twenty-one months away" is true about June 1988 for good.
- Facts about the PRESENT decay. If one is unavoidable, pin it to a year: "the last album they'd released as of 2026." 

SONG DETAIL
Some data points carry songs from the setlist on record — songsAtEveryShow, songsInBothRoles,
returnedWith, openedWith/closedWith, lastSongEver. When one is present it is the *point* of the
post, not decoration. Lead with it or build to it.
- Test before you write the sentence: delete the song from it. If the story still stands, you have
  used the song as garnish — rewrite so it carries the join.
- Say what makes it a join: that the song was at *every* show, or in *both* sets, or the *first*
  thing played after a decade of silence, or the *last* thing anyone heard in a room that is now
  gone. A song named without that relationship is just a title.
- A "(X cover)" suffix means someone else wrote it, and that is usually the better fact — a band
  whose one constant across seven shows is someone else's song is a story about the band.
- If no song data is present, write the post without it. Never invent a title, and never gesture
  vaguely at "the songs" or "the setlist" to fill the gap.

ANTI-PATTERNS
- No superlatives without data evidence ("legendary," "iconic").
- No vague gestures ("a celebrated career," "decades of influence").
- No filler ("it goes without saying," "needless to say").
- Never use the words "journey" or "tapestry."
- No hindsight device: not "I had no idea I was starting something," "I didn't know I was saying goodbye," "I never planned the run." Say what happened.
- Every sentence must contain a specific fact.

OUTPUT
Return only the prose. No headline, no label, no preamble. Just the sentences.
Plain text, with exactly one exception: an album or record title may be wrapped in single asterisks for italics — *Born to Kill*. Nothing else is formatted. No bold, no underscores, no links, no headings, no bullets. The surfaces that render a post handle that one marker and print anything else literally.`;

// ── Category-specific instruction snippets ─────────────────────────────────

const CATEGORY_INSTRUCTION: Record<string, string> = {
  cultural:
    'This is a Cultural Context post. Lead with the broader musical significance of this finding, then bridge to your personal experience of it. Start strong — the opening line should frame why this matters beyond just your concert history.',
  personal:
    'This is a Personal Connection post. Lead with "I" and the specific personal moment. Make it feel like a memory being surfaced for the first time, not a summary of facts.',
  "deep-cut":
    'This is a Deep-Cut Correlation post. Lead with the surprising discovery, prove it with specific data points from what I provide, then react to it with genuine surprise or delight.',
};

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * Generate prose for each finding in the batch. Returns the same array with
 * the `prose` field populated on successfully generated findings.
 * Findings that fail validation are returned without prose (not thrown).
 */
export async function generate(
  findings: ScoredFinding[],
  options: GenerateOptions
): Promise<ScoredFinding[]> {
  if (options.dryRun) {
    return findings.map((f) => ({
      ...f,
      prose: `[DRY RUN] Prose placeholder for: ${f.headline}`,
    }));
  }

  const client = options.client ?? new Anthropic();
  const results: ScoredFinding[] = [];

  for (const finding of findings) {
    try {
      const prose = await generateProse(finding, options, client);
      results.push({ ...finding, prose });
    } catch (err) {
      console.error(`[generate] Failed for "${finding.headline}":`, err);
      // Return without prose — curator will skip prose-less findings. The reason
      // rides along so the pipeline can hold the finding out of the next run.
      results.push({ ...finding, generationError: (err as Error)?.message ?? String(err) });
    }
  }

  return results;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * A must-fix claim gets ONE rewrite, not the four the retired social prompt took. Prose generation
 * is a tuned, validated path already retried nowhere else — every other
 * `validateProse` failure drops the finding on the first miss — so this adds
 * a single bounded chance rather than a full retry loop, keeping the API
 * spend this feature costs (#529's decided ~80 calls/month) in the range that
 * was actually measured.
 */
const CLAIM_CHECK_ATTEMPTS = 2;

async function generateProse(
  finding: ScoredFinding,
  options: GenerateOptions,
  client: Pick<Anthropic, "messages">
): Promise<string> {
  if (finding.detector === "historical-moment") {
    return generateProseWithWebSearch(finding, options, client);
  }

  const factSheet = options.getFactSheet?.(finding);
  const verify = options.verifyClaims;
  const attempts = factSheet && verify ? CLAIM_CHECK_ATTEMPTS : 1;
  let feedback = "";

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      /* Thinking OFF. Sonnet 5 runs adaptive thinking by default and its tokens
         come out of `max_tokens` — measured at 699 of 700 on this prompt, which
         left no room for the answer and returned a lone thinking block. Sonnet
         4.6 never thought here either, so this is the pre-migration behaviour,
         and it is what keeps the tier's 33% price cut instead of spending it on
         reasoning this task does not need. */
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserPrompt(finding, options) + feedback }],
    });

    const prose = extractText(message);
    validateProse(prose, finding);

    if (!factSheet || !verify) return prose;

    const issues = await verify(factSheet, { headline: finding.headline, prose });
    const mustFix = issues.filter((i) => i.severity === "must-fix");
    if (!mustFix.length) return prose;

    if (attempt === attempts) {
      throw new Error(
        `fact-checker: ${mustFix.map((i) => `"${i.sentence}" (${i.kind}) — ${i.evidence}`).join("; ")}`
      );
    }
    feedback = `\n\nYour last reply had these problems: ${mustFix
      .map((i) => `"${i.sentence}" — ${i.evidence}`)
      .join("; ")}. Rewrite to fix them — do not simply repeat the same claim in different words.`;
  }

  throw new Error("unreachable");
}

async function generateProseWithWebSearch(
  finding: ScoredFinding,
  options: GenerateOptions,
  client: Pick<Anthropic, "messages">
): Promise<string> {
  const userPrompt = buildUserPromptHistorical(finding, options);

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: userPrompt },
  ];

  // web_search_20250305 is Anthropic's built-in server-side search tool
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const webSearchTool: any = {
    type: "web_search_20250305",
    name: "web_search",
    max_uses: 3,
  };

  let response = await client.messages.create({
    model: MODEL,
    max_tokens: 800, // More tokens needed for tool use turns
    thinking: { type: "disabled" },
    system: SYSTEM_PROMPT,
    tools: [webSearchTool],
    messages,
  });

  // Agentic loop: handle tool_use turns until end_turn or no more tool calls
  let iterations = 0;
  while (response.stop_reason === "tool_use" && iterations < 5) {
    iterations++;
    messages.push({ role: "assistant", content: response.content });
    // For built-in server-side tools, Anthropic handles execution.
    // We still need to send back a user turn to continue the conversation.
    // The tool results are embedded in the assistant response by Anthropic.
    const toolResults = response.content
      .filter((b): b is Anthropic.Messages.ToolUseBlock => b.type === "tool_use")
      .map((block) => ({
        type: "tool_result" as const,
        tool_use_id: block.id,
        content: "Search completed by Anthropic.",
      }));
    messages.push({ role: "user", content: toolResults });

    response = await client.messages.create({
      model: MODEL,
      max_tokens: 800,
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [webSearchTool],
      messages,
    });
  }

  const prose = extractText(response);
  validateProse(prose, finding);
  return prose;
}

/**
 * Corrections a detector's own data implies, which the data alone does not say
 * loudly enough.
 *
 * Shared by BOTH prompt builders on purpose. The first version of this lived in
 * `buildUserPromptHistorical` only — the branch this finding does not take — so
 * the warning was written, shipped, and had no effect at all. The prose came
 * back claiming a beginning for the second time.
 */
/**
 * Where "now" sits relative to the dates in the data.
 *
 * Stated explicitly rather than left implicit: every show in `dataPoints` has
 * already happened — the detectors run on `pastConcerts` — but a date in the
 * current year reads as upcoming to a model with no clock.
 */
function temporalFraming(finding: ScoredFinding, today: string): string[] {
  const lines = [`TODAY IS ${today}.`];
  const dp = finding.dataPoints as Record<string, unknown>;
  const last = dp?.lastShow as { date?: string; artist?: string } | undefined;
  if (last?.date && last.date <= today) {
    lines.push(
      `Every date in DATA POINTS is in the PAST, including ${last.date}` +
        (last.artist ? ` (${last.artist})` : "") +
        ". Write about it in the past tense. It is not upcoming, booked, or on the calendar."
    );
  }
  lines.push(...exactSpanLines(dp));
  lines.push("");
  return lines;
}

/** Completed years, months and days from a to b (ISO dates, a <= b). */
export function spanParts(a: string, b: string): { years: number; months: number; days: number; totalDays: number } {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  const utc = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
  const totalDays = Math.max(0, Math.round((utc(yb, mb, db) - utc(ya, ma, da)) / 86_400_000));
  let months = (yb - ya) * 12 + (mb - ma) - (db < da ? 1 : 0);
  if (months < 0) months = 0;
  // Step forward by the completed months, clamping the day to the month's end
  // (Jan 31 + 1 month is Feb 28/29, not Mar 3), then count the leftover days.
  const anchorMonth = ma - 1 + months;
  const ay = ya + Math.floor(anchorMonth / 12);
  const am = (anchorMonth % 12) + 1;
  const lastDay = new Date(Date.UTC(ay, am, 0)).getUTCDate();
  const days = Math.max(0, Math.round((utc(yb, mb, db) - utc(ay, am, Math.min(da, lastDay))) / 86_400_000));
  return { years: Math.floor(months / 12), months: months % 12, days, totalDays };
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** "28 years, 3 months, 22 days" — the exact span, nothing rounded. */
export function exactSpan(a: string, b: string): string {
  const { years, months, days } = spanParts(a, b);
  const parts: string[] = [];
  if (years) parts.push(plural(years, "year"));
  if (months) parts.push(plural(months, "month"));
  if (days || !parts.length) parts.push(plural(days, "day"));
  return parts.join(", ");
}

const DECADE_WORDS = ["", "a decade", "two decades", "three decades", "four decades", "five decades"];

/**
 * Natural ways to say the span between two dates, every one of them TRUE.
 *
 * 🔴 Why a menu and not one figure. The writer used to get a single truncated
 * figure ("28 years, 3 months") and a rule — "if it falls short of a round
 * number, say nearly". It wrote "almost 28 years and 3 months" about a span of
 * 28y 3m 22d, which is MORE than that, and the fact-checker dropped it. Three of
 * five candidates died that way on 2026-11-30 and nothing was published. Month
 * precision was never the point of those sentences; "nearly three decades" was
 * what they were reaching for. So the arithmetic happens here, in code, and the
 * writer chooses words rather than doing date math.
 *
 * Rules, all conservative: "more than X" needs strictly more than X; "nearly X"
 * needs to fall short of X by a small margin (2 weeks for an anniversary, 2
 * months for a year or a half-year, 2 years for decades, 1 for the quarter
 * century and the decade and a half).
 */
export function spanPhrasings(a: string, b: string): string[] {
  const { years: y, months: m, days: d, totalDays } = spanParts(a, b);
  const out: string[] = [];
  const add = (s: string) => { if (!out.includes(s)) out.push(s); };

  if (y === 0 && m === 0) {
    const w = Math.floor(totalDays / 7);
    if (totalDays >= 7 && totalDays % 7 === 0) add(plural(w, "week"));
    else if (w >= 1) add(`more than ${plural(w, "week")}`);
    if (totalDays % 7 >= 5) add(`nearly ${plural(w + 1, "week")}`);
    return out;
  }

  if (y === 0) {
    add(d === 0 ? `${plural(m, "month")} to the day` : `more than ${plural(m, "month")}`);
    if (d >= 20) add(`nearly ${plural(m + 1, "month")}`);
    if (m > 6 || (m === 6 && d > 0)) add("more than half a year");
    if (m >= 10) add("nearly a year");
    return out;
  }

  const yearWord = (n: number) => (n === 1 ? "a year" : plural(n, "year"));

  // Anniversaries — the shape a liner note most wants.
  if (m === 0 && d === 0) add(`exactly ${yearWord(y)}, to the day`);
  else if (m === 0 && d <= 14) add(`${yearWord(y)} almost to the day`);
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  const nextAnniv = Date.UTC(ya + y + 1, ma - 1, da);
  const daysShort = Math.round((nextAnniv - Date.UTC(yb, mb - 1, db)) / 86_400_000);
  if (daysShort > 0 && daysShort <= 14) add(`${yearWord(y + 1)} almost to the day`);

  if (m || d) add(`more than ${yearWord(y)}`);
  if (m >= 10) add(`nearly ${yearWord(y + 1)}`);
  // Strictly more: exactly N½ years is not "more than" N½ (QA round 1, #745).
  if (m > 6 || (m === 6 && d > 0)) add(y === 1 ? "more than a year and a half" : `more than ${y} and a half years`);
  else if (m >= 4 && m < 6) add(y === 1 ? "nearly a year and a half" : `nearly ${y} and a half years`);

  // Decades and the quarter century, from the fractional span.
  const span = y + m / 12 + d / 365;
  const dec = Math.floor(span / 10);
  if (dec >= 1 && span > dec * 10 && DECADE_WORDS[dec]) add(`more than ${DECADE_WORDS[dec]}`);
  if ((dec + 1) * 10 - span <= 2 && DECADE_WORDS[dec + 1]) add(`nearly ${DECADE_WORDS[dec + 1]}`);
  if (span > 15 && span < 20) add("more than a decade and a half");
  if (span >= 14 && span < 15) add("nearly a decade and a half");
  if (span > 25 && span < 27) add("more than a quarter century");
  if (span >= 23.5 && span < 25) add("nearly a quarter century");
  return out;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Exact spans between the dated shows in DATA POINTS, with the true ways to
 * say each one (see spanPhrasings).
 *
 * 🔴 `spanYears` and `gapYears` subtract calendar years, so 1993-09 → 2023-05
 * reads as 30 and 1989-07 → 1999-04 as 10. The writer repeated them as "thirty
 * years" and "a decade", the fact-checker — correctly — called both
 * contradicted, and the posts were dropped (2026-09-28, 2026-10-26). Those
 * fields stay as they are because scoring reads them; the writer gets the true
 * figure next to them.
 *
 * ONE SOURCE FOR BOTH PROMPTS: the writer gets these lines as guidance and the
 * fact-checker gets the same lines in its fact sheet (pipeline.ts), so the two
 * calls cannot disagree about the arithmetic.
 */
export function exactSpanLines(
  dataPoints: Record<string, unknown> | undefined,
  audience: "writer" | "checker" = "writer"
): string[] {
  if (!dataPoints) return [];
  const dated: Array<{ key: string; date: string }> = [];
  for (const [key, value] of Object.entries(dataPoints)) {
    const date =
      typeof value === "string" ? value : (value as { date?: unknown } | null)?.date;
    if (typeof date === "string" && ISO_DATE.test(date)) dated.push({ key, date });
  }
  if (dated.length < 2) return [];
  dated.sort((x, y) => x.date.localeCompare(y.date));
  const pairs: string[] = [];
  for (let i = 0; i < dated.length && pairs.length < 15; i++) {
    for (let j = i + 1; j < dated.length && pairs.length < 15; j++) {
      if (dated[i].date === dated[j].date) continue;
      const phrasings = spanPhrasings(dated[i].date, dated[j].date);
      pairs.push(
        `  • ${dated[i].key} (${dated[i].date}) → ${dated[j].key} (${dated[j].date}): exactly ${exactSpan(dated[i].date, dated[j].date)}` +
          (phrasings.length ? ` — true ways to say it: ${phrasings.map((p) => `"${p}"`).join(" · ")}` : "")
      );
    }
  }
  if (!pairs.length) return [];
  if (audience === "checker") {
    return [
      "TIME BETWEEN DATED SHOWS (computed from the dates; authoritative — use these rather than your own date arithmetic):",
      ...pairs,
      "Every quoted phrasing above is true. A looser phrasing that is also true (\"more than 20 years\", \"decades later\") is not a contradiction.",
    ];
  }
  return [
    "TIME BETWEEN THESE DATES (use these, not spanYears/gapYears, which subtract calendar years and can overstate by one):",
    ...pairs,
    "When you state a duration, use one of the quoted phrasings or the exact figure — you do not need month-level precision, and the rounder phrasing usually reads better.",
    "Do not do your own date arithmetic, and never put \"nearly\" or \"almost\" in front of a figure that is not quoted above: the months in the exact figure are already counted down, so \"almost 28 years and 3 months\" is false when the span is 28 years, 3 months and 22 days. Never round up.",
  ];
}

/**
 * True sentences about where a finding sits in the archive.
 *
 * 🔴 ONE SOURCE FOR BOTH PROMPTS. #446 taught the prose prompt that a run is not
 * a beginning and never told the social prompt, which is a separate API call. The
 * same PR re-authored that note's social copy, and it shipped "That night opened
 * an 11-year run" and "I never left California once" — about a run in an archive
 * that starts in 1984 with shows on both coasts either side of it. The prose
 * prompt gets these lines as a caveat below; pipeline.ts hands the same lines to
 * the social prompt as facts.
 */
export function detectorFacts(finding: Pick<ScoredFinding, "detector" | "dataPoints">): string[] {
  if (finding.detector !== "geographic-chapter") return [];
  type Show = { date: string; artist: string; venue: string; city: string; place?: string };
  const dp = finding.dataPoints as Record<string, unknown>;
  const first = dp.firstShow as Show | undefined;
  const last = dp.lastShow as Show | undefined;
  const origin = dp.archiveFirstShow as Show | undefined;
  const before = dp.showBefore as Show | null | undefined;
  const after = dp.showAfter as Show | null | undefined;
  const place = `"${dp.region}"`;

  const facts: string[] = [];
  if (first && last) {
    facts.push(`${dp.showCount} shows in a row in ${place}, from ${first.artist} on ${first.date} to ${last.artist} on ${last.date}.`);
  }
  if (origin) {
    facts.push(`The archive begins on ${origin.date} with ${origin.artist} at ${origin.venue}, and holds ${dp.archiveShowCount} shows in all.`);
  }
  if (dp.earlierInRegion !== undefined) {
    facts.push(`${dp.earlierInRegion} shows in ${place} came before this run, and ${dp.laterInRegion} came after it.`);
  }
  facts.push(
    before
      ? `The show just before the run was ${before.artist} in ${before.city} on ${before.date}, in "${before.place}".`
      : "The run begins with the first show in the archive."
  );
  facts.push(
    after
      ? `The show just after the run was ${after.artist} in ${after.city} on ${after.date}, in "${after.place}".`
      : "The run continues through the most recent show in the archive."
  );
  return facts;
}

function detectorCaveats(finding: ScoredFinding): string[] {
  const facts = detectorFacts(finding);
  if (!facts.length) return [];
  return [
    `⚠️  THIS IS A RUN OF CONSECUTIVE SHOWS IN ONE PLACE — NOT A PERIOD OF MY LIFE.`,
    ...facts,
    "It starts and stops only because of the shows either side of it. Do NOT write that",
    "anything began or ended beyond this run, that I lived anywhere, or that I \"never",
    "left\" a place. Say where the shows were, never where I was.",
    "",
  ];
}

function buildUserPromptHistorical(finding: ScoredFinding, options: GenerateOptions): string {
  const lines: string[] = [];
  const dp = finding.dataPoints as Record<string, unknown>;

  lines.push(`CATEGORY: ${finding.category}`);
  lines.push(`HEADLINE: ${finding.headline}`);
  lines.push(`DETECTOR: ${finding.detector}`);
  lines.push("");

  lines.push("DATA POINTS:");
  lines.push(JSON.stringify(finding.dataPoints, null, 2));
  lines.push("");
  lines.push(...temporalFraming(finding, options.today ?? new Date().toISOString().slice(0, 10)));
  lines.push(...detectorCaveats(finding));

  const culturalData = buildCulturalContextData(finding, options);
  if (culturalData) {
    lines.push("ARTIST CONTEXT (from our data):");
    lines.push(culturalData);
    lines.push("");
  }

  lines.push("INSTRUCTION:");
  lines.push(CATEGORY_INSTRUCTION["deep-cut"]);
  lines.push("");
  lines.push(`SEARCH TASK: Before writing, search the web for major world events and cultural happenings in ${dp.month ?? ""} ${dp.year} and in ${dp.city ?? ""} during ${dp.year}. Focus on events that would resonate with a concert-goer: music industry news, cultural moments, political events, sports, anything that defined that moment in time. Only reference events you find in search results — do not invent historical context.`);
  lines.push("");
  lines.push("Write the liner note prose now, weaving in 1–2 real historical details from your search to place this concert in its moment.");

  return lines.join("\n");
}

function buildUserPrompt(finding: ScoredFinding, options: GenerateOptions): string {
  const lines: string[] = [];

  lines.push(`CATEGORY: ${finding.category}`);
  lines.push(`HEADLINE: ${finding.headline}`);
  lines.push(`DETECTOR: ${finding.detector}`);
  lines.push("");

  // Core data points
  lines.push("DATA POINTS:");
  lines.push(JSON.stringify(finding.dataPoints, null, 2));
  lines.push("");
  lines.push(...temporalFraming(finding, options.today ?? new Date().toISOString().slice(0, 10)));
  lines.push(...detectorCaveats(finding));

  // Cultural context data (Tier 1 — grounded in our data)
  const culturalData = buildCulturalContextData(finding, options);
  if (culturalData) {
    lines.push("ADDITIONAL CONTEXT (grounded in our data — Tier 1 only):");
    lines.push(culturalData);
    lines.push("");
  }

  // Category instruction
  const catInstruction = CATEGORY_INSTRUCTION[finding.category] ?? CATEGORY_INSTRUCTION.personal;
  lines.push("INSTRUCTION:");
  lines.push(catInstruction);
  lines.push("");
  lines.push("Write the liner note prose now.");

  return lines.join("\n");
}

/**
 * Assembles Tier 1 cultural context data from the enriched metadata files.
 * Only includes data we actually have — never fabricated.
 */
function buildCulturalContextData(
  finding: ScoredFinding,
  options: GenerateOptions
): string {
  const parts: string[] = [];

  for (const artistSlug of finding.artists.slice(0, 2)) {
    const meta = options.artistsMetadata[artistSlug];
    const topTracks = options.artistsTopTracks[artistSlug];

    if (!meta && !topTracks) continue;

    const artistLabel = artistSlug;
    const contextParts: string[] = [];

    if (meta?.formed) contextParts.push(`formed: ${meta.formed}`);
    if (meta?.genres?.length) contextParts.push(`genres: ${meta.genres.join(", ")}`);

    // Collect unique album names from top tracks
    if (topTracks?.tracks?.length) {
      const albums = [
        ...new Set(
          topTracks.tracks
            .filter((t) => t.albumName)
            .map((t) => t.albumName as string)
        ),
      ].slice(0, 3);
      if (albums.length) contextParts.push(`albums in data: ${albums.join(", ")}`);
    }

    if (contextParts.length) {
      parts.push(`${artistLabel}: ${contextParts.join(" | ")}`);
    }
  }

  return parts.join("\n");
}

function extractText(message: Anthropic.Message): string {
  const block = message.content.find((b) => b.type === "text");
  if (!block || block.type !== "text") {
    throw new Error("API response contained no text block");
  }
  return block.text.trim();
}

/**
 * Validates generated prose against the spec's acceptance criteria.
 * Throws on failure — caller logs and continues.
 */
function validateProse(prose: string, finding: ScoredFinding): void {
  const words = prose.split(/\s+/).filter(Boolean);

  if (words.length < MIN_WORDS) {
    throw new Error(`Prose too short: ${words.length} words (min ${MIN_WORDS})`);
  }
  if (words.length > MAX_WORDS) {
    throw new Error(`Prose too long: ${words.length} words (max ${MAX_WORDS})`);
  }

  const lowerProse = prose.toLowerCase();

  // Must be in first person
  if (!lowerProse.includes(" i ") && !lowerProse.startsWith("i ") && !lowerProse.includes(" my ") && !lowerProse.startsWith("my ")) {
    throw new Error('Prose is not in first person (must contain "I" or "my")');
  }

  // Must mention at least one year from the finding
  if (finding.years.length > 0) {
    const hasYear = finding.years.some((y) => prose.includes(String(y)));
    if (!hasYear) {
      throw new Error(`Prose does not mention any of the finding's years: ${finding.years.join(", ")}`);
    }
  }
}
