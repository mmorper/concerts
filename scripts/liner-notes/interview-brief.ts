/**
 * The interview brief: everything the owner is asked in one sitting, each
 * question next to what the archive already knows about the night.
 *
 * Two kinds of item:
 *  - a story proposal that is still open, with its own questions;
 *  - a recent show he attended that has no memory on file yet.
 *
 * A show that has not happened is never in the brief, and neither is one the
 * owner was not at. `/interview` (.claude/commands/interview.md) runs this and
 * records the answers.
 *
 * Run:  npm run interview:brief
 */
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { askedAbout, loadOwnerFacts, memoriesOf, type OwnerFactsMap } from "./fact-sheet";
import { eligibleConcerts, todayIn, type LeadConcert, type LeadInput, type LeadSetlist } from "./leads";
import { MAX_QUESTIONS, PROPOSALS_PATH, type Proposal, type ProposalFile } from "./propose";

export interface BriefItem {
  heading: string;
  /** What the archive already has, one line each. */
  context: string[];
  questions: string[];
  /** Site paths of the owner's own photos from the night, as memory prompts. */
  photos: string[];
}

export interface BriefInput extends LeadInput {
  photos: Array<{ date: string; source?: string; url?: string }>;
  proposals: Proposal[];
  ownerFacts: OwnerFactsMap;
}

/** Asked of any recent show with nothing on file. */
export const STANDARD_QUESTIONS = ["Who did you go with?", "What do you remember most about the night?"];

const longDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });

/** Empty for a partial set: its first, last and count aren't the night's. */
function songs(setlists: LeadSetlist[], date: string, act: string): string[] {
  const entry = setlists.find(s => s.date === date && s.artistName.toLowerCase() === act.toLowerCase());
  if (entry?.setlist?.partial) return [];
  return (entry?.setlist?.sets?.set ?? []).flatMap(s => s.song ?? []).filter(s => s.name && !s.tape).map(s => s.name!);
}

function showContext(c: LeadConcert, input: BriefInput, attended: LeadConcert[]): string[] {
  const lines = [`${longDate(c.date)}, ${c.venue}, ${c.cityState}`];
  lines.push(c.openers?.length ? `${c.headliner}, with ${c.openers.join(", ")}` : c.headliner);
  const played = songs(input.setlists, c.date, c.headliner);
  if (played.length >= 2) {
    lines.push(`Setlist: ${played.length} songs, from "${played[0]}" to "${played[played.length - 1]}"`);
  }
  const before = attended.filter(o => o.date < c.date && o.headliner === c.headliner);
  if (before.length) lines.push(`Seen ${c.headliner} before: ${before.map(o => o.date.slice(0, 4)).join(", ")}`);
  const earlier = attended.filter(o => o.date < c.date && o.venueNormalized === c.venueNormalized).length;
  lines.push(earlier ? `${earlier} earlier show(s) at ${c.venue}` : `First show at ${c.venue}`);
  return lines;
}

const photosOf = (input: BriefInput, dates: string[]) =>
  input.photos.filter(p => p.source === "personal" && p.url && dates.includes(p.date)).map(p => p.url!);

export function buildBrief(input: BriefInput): BriefItem[] {
  const attended = eligibleConcerts(input.concerts, input.today);
  const byDate = new Map(attended.map(c => [c.date, c]));
  const items: BriefItem[] = [];
  const covered = new Set<string>();

  for (const p of input.proposals) {
    if (p.status !== "proposed" && p.status !== "accepted") continue;
    // The checks in propose.ts already guarantee this; a hand-edited file might not.
    if (!p.shows.every(d => byDate.has(d))) continue;
    const have = memoriesOf(input.ownerFacts, p.shows);
    items.push({
      heading: `Story idea: ${p.title}`,
      context: [
        p.finding,
        ...p.shows.map(d => `${d}: ${byDate.get(d)!.headliner} at ${byDate.get(d)!.venue}`),
        ...(p.overlap ? [`Overlap: ${p.overlap}`] : []),
        ...have.map(f => `Already told me (${f.show}): ${f.fact}`),
      ],
      questions: [
        ...(p.status === "proposed" ? ["Do you want this one written? (yes / no)"] : []),
        ...p.questions.slice(0, MAX_QUESTIONS),
      ],
      photos: photosOf(input, p.shows),
    });
    for (const d of p.shows) covered.add(d);
  }

  const window = input.newWithinDays ?? 120;
  for (const c of attended) {
    const age = Math.round((Date.parse(input.today) - Date.parse(c.date)) / 86_400_000);
    if (age > window || covered.has(c.date) || askedAbout(input.ownerFacts, c.date)) continue;
    items.push({
      heading: `Recent show: ${c.headliner}`,
      context: showContext(c, input, attended),
      questions: STANDARD_QUESTIONS,
      photos: photosOf(input, [c.date]),
    });
  }
  return items;
}

export function renderBrief(items: BriefItem[]): string {
  if (!items.length) return "Nothing to ask.\n";
  return items
    .map((item, i) =>
      [
        `## ${i + 1}. ${item.heading}`,
        ...item.context.map(line => `- ${line}`),
        ...(item.photos.length ? [`- Your photos: ${item.photos.join(" ")}`] : []),
        "",
        ...item.questions.map((q, n) => `${String.fromCharCode(97 + n)}) ${q}`),
      ].join("\n"),
    )
    .join("\n\n") + "\n";
}

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

function main() {
  const root = process.cwd();
  const data = (name: string) => join(root, "public/data", name);
  const input: BriefInput = {
    concerts: readJson<{ concerts: LeadConcert[] }>(data("concerts.json"), { concerts: [] }).concerts,
    setlists: readJson<{ entries: LeadSetlist[] }>(data("setlists-cache.json"), { entries: [] }).entries,
    photos: readJson<{ assets: BriefInput["photos"] }>(data("media-index.json"), { assets: [] }).assets,
    proposals: readJson<ProposalFile>(join(root, PROPOSALS_PATH), { proposals: [] }).proposals,
    ownerFacts: loadOwnerFacts(readJson<unknown>(join(root, "data/owner-facts.json"), {})),
    today: todayIn(),
  };
  if (eligibleConcerts(input.concerts, input.today).length === 0) {
    console.log("No attendance is recorded in concerts.json. Run a data refresh so the sheet's \"who\" column is read.");
    return;
  }
  process.stdout.write(renderBrief(buildBrief(input)));
}

if (process.argv[1]?.endsWith("interview-brief.ts")) main();
