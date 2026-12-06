/**
 * Story proposals: ideas for Liner Notes, for the owner to accept or decline.
 *
 *   leads (leads.ts, counting)  →  model picks and shapes  →  checks (here)
 *
 * The model chooses which leads are stories and writes each one up as a title,
 * a finding and at most two questions for the owner. It writes no note. The
 * checks afterwards do not trust it: a proposal that cites a show the owner was
 * not at, a show that has not happened, or a year none of its shows fall in,
 * is dropped.
 *
 * Run:  npm run propose:stories            (needs ANTHROPIC_API_KEY)
 *       npm run propose:stories -- --leads (prints the leads; no model call)
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { eligibleConcerts, gatherLeads, todayIn, type Lead, type LeadInput } from "./leads";

export const PROPOSE_MODEL = "claude-fable-5-2";
/** Used once if the first model declines the request. */
export const PROPOSE_FALLBACK_MODEL = "claude-opus-5-5";
export const MAX_QUESTIONS = 2;
export const PROPOSALS_PATH = "data/story-proposals.json";

export interface Proposal {
  id: string;
  title: string;
  /** The story in two or three plain sentences, facts only. */
  finding: string;
  /** Dates of the shows it rests on. */
  shows: string[];
  /** An existing note this would repeat or sit beside, or "". */
  overlap: string;
  /** Questions for the owner. A story must stand without the answers. */
  questions: string[];
  /** Facts from outside the archive that must be verified before writing. */
  toCheck: string[];
  /** Outside facts from `toCheck` that someone has since verified, restated plainly. Only these reach the writer. */
  checked?: Array<string | CheckedFact>;
  status: "proposed" | "accepted" | "declined" | "written";
  proposedOn: string;
}

/**
 * A verified outside fact with the page it was verified on. The writer is given
 * the fact; the published note lists the page under its text, so a reader can
 * follow a claim the archive itself cannot vouch for.
 */
export interface CheckedFact {
  fact: string;
  /** The page that states it. https only. */
  source: string;
  /** What the link says, e.g. "Billboard Hot 100, July 14, 1984". */
  label: string;
}

/** The sentence a writer is given for a checked fact. The link is not the writer's business. */
export const factText = (c: string | CheckedFact): string => (typeof c === "string" ? c : c.fact);

/**
 * The pages a proposal's checked facts rest on, each once, in the order given.
 * A source that is not a plain https address is refused: this list is printed
 * on the site as links.
 */
export function citationsOf(proposal: Pick<Proposal, "id" | "checked">): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  for (const c of proposal.checked ?? []) {
    if (typeof c === "string") continue;
    let url: URL;
    try {
      url = new URL(c.source);
    } catch {
      throw new Error(`"${proposal.id}": "${c.source}" is not a web address`);
    }
    if (url.protocol !== "https:") throw new Error(`"${proposal.id}": a source must be an https address, not ${c.source}`);
    if (!c.label?.trim()) throw new Error(`"${proposal.id}": the source ${c.source} has no label`);
    if (!out.some(o => o.url === c.source)) out.push({ label: c.label.trim(), url: c.source });
  }
  return out;
}

export interface ProposalFile {
  proposals: Proposal[];
}

type Draft = Pick<Proposal, "title" | "finding" | "shows" | "overlap" | "questions" | "toCheck">;

const SCHEMA = {
  type: "object",
  properties: {
    proposals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          finding: { type: "string" },
          shows: { type: "array", items: { type: "string" } },
          overlap: { type: "string" },
          questions: { type: "array", items: { type: "string" } },
          toCheck: { type: "array", items: { type: "string" } },
        },
        required: ["title", "finding", "shows", "overlap", "questions", "toCheck"],
        additionalProperties: false,
      },
    },
  },
  required: ["proposals"],
  additionalProperties: false,
};

const SYSTEM = `You help one person decide what to write about in his concert archive.

The archive is a personal record of live shows he has been to since 1984. Its Liner Notes are short first-person pieces: "I saw", never a report by someone who was not there. He wants notes that a friend would enjoy reading, and he has asked for story ideas that come out of the archive as a whole: patterns across years, connections between shows, something a new show adds to an old one.

You are given leads, which are counts and coincidences found by a script. Most leads are not stories. Your job is to pick the few that are, combine leads that belong together, and write each one up as a proposal. You are not writing the note.

What makes a lead a story:
- It connects two or more nights, or says something about how he goes to shows, that he could not see from any single entry.
- A reader who does not know the bands would still see why it is interesting.
- It is about being there. Trivia about a song title or a chart position is not.
A lone statistic with nothing behind it is not a story. Propose fewer rather than pad the list; an empty list is a fine answer.

For each proposal:
- title: a plain working title, not a headline. No colon-and-number formulas.
- finding: two or three sentences, first person, only facts that are in the leads. Do not describe what a night felt, looked or sounded like, and do not guess at reasons. You have no memories of these shows.
- shows: the date (YYYY-MM-DD) of every show the finding rests on, copied from the leads. Every year the title or finding mentions must be the year of one of these shows.
- overlap: if an existing note or an earlier proposal covers the same ground, name it and say in a few words how this differs. Otherwise an empty string. Do not propose something that only repeats one.
- questions: zero, one or two questions for him, each answerable in a sentence, each about something only he would know (why, who with, what he remembers). The story must still work if he answers neither. Never ask him to confirm a fact that is in the data.
- toCheck: facts from outside the archive that the story would lean on (who wrote a song, who was in which band, what a festival was called). Do not state such facts in the finding as settled; list them here.

Write plainly. Use the venue's name; do not call a venue a room or a hall. Do not name any person who is not a performer. Say nothing critical of a performer.`;

export function buildPrompt(leads: Lead[], existing: string[], today: string): string {
  return [
    `Today is ${today}.`,
    "",
    "Notes already on the site, and ideas already proposed:",
    ...(existing.length ? existing.map(t => `- ${t}`) : ["- none"]),
    "",
    "Leads:",
    ...leads.map(l => `- [${l.kind}] ${l.summary}`),
  ].join("\n");
}

const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/**
 * Keep what can be stood behind. Returns the proposals that passed and, for
 * the log, why each of the others was dropped.
 */
export function checkProposals(
  drafts: Draft[],
  allowedShows: Set<string>,
  takenIds: Set<string>,
  today: string,
): { kept: Proposal[]; dropped: string[] } {
  const kept: Proposal[] = [];
  const dropped: string[] = [];
  const taken = new Set(takenIds);
  for (const d of drafts) {
    const id = slug(d.title);
    const bad = d.shows.filter(date => !allowedShows.has(date));
    // A clean list of shows is not enough if the text talks about another night.
    const citedYears = new Set(d.shows.map(date => date.slice(0, 4)));
    const strayYears = [...new Set(`${d.title} ${d.finding}`.match(/\b(?:19|20)\d{2}\b/g) ?? [])].filter(y => !citedYears.has(y));
    if (!id || !d.finding.trim()) dropped.push(`"${d.title}": no title or no finding`);
    else if (d.shows.length === 0) dropped.push(`"${d.title}": rests on no show`);
    else if (bad.length) dropped.push(`"${d.title}": cites ${bad.join(", ")}, not a past show the owner attended`);
    else if (strayYears.length) dropped.push(`"${d.title}": mentions ${strayYears.join(", ")}, a year of none of its shows`);
    else if (taken.has(id)) dropped.push(`"${d.title}": already proposed`);
    else {
      taken.add(id);
      kept.push({
        id,
        title: d.title.trim(),
        finding: d.finding.trim(),
        shows: [...new Set(d.shows)].sort(),
        overlap: d.overlap.trim(),
        questions: d.questions.map(q => q.trim()).filter(Boolean).slice(0, MAX_QUESTIONS),
        toCheck: d.toCheck.map(c => c.trim()).filter(Boolean),
        status: "proposed",
        proposedOn: today,
      });
    }
  }
  return { kept, dropped };
}

async function ask(client: Pick<Anthropic, "messages">, model: string, prompt: string): Promise<Anthropic.Message> {
  // Thinking is left to the model: Fable rejects an explicit "disabled".
  return client.messages.create({
    model,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: prompt }],
  });
}

export interface ProposeOptions extends LeadInput {
  /** Headlines of notes on the site. */
  existingNotes: string[];
  /** Proposals from earlier runs; their status is never changed here. */
  earlier: Proposal[];
  client?: Pick<Anthropic, "messages">;
}

export async function proposeStories(
  options: ProposeOptions,
): Promise<{ proposals: Proposal[]; dropped: string[]; leads: Lead[]; model: string }> {
  const leads = gatherLeads(options);
  if (leads.length === 0) return { proposals: [], dropped: [], leads, model: PROPOSE_MODEL };

  const client = options.client ?? new Anthropic();
  const prompt = buildPrompt(leads, [...options.existingNotes, ...options.earlier.map(p => p.title)], options.today);

  let model = PROPOSE_MODEL;
  let message = await ask(client, model, prompt);
  if (message.stop_reason === "refusal") {
    model = PROPOSE_FALLBACK_MODEL;
    message = await ask(client, model, prompt);
  }
  if (message.stop_reason !== "end_turn") {
    throw new Error(`Story proposals: ${model} stopped with "${message.stop_reason}", no usable answer`);
  }
  const text = message.content.flatMap(b => (b.type === "text" ? [b.text] : [])).join("");
  const drafts = (JSON.parse(text) as { proposals: Draft[] }).proposals;

  const allowed = new Set(eligibleConcerts(options.concerts, options.today).map(c => c.date));
  const { kept, dropped } = checkProposals(drafts, allowed, new Set(options.earlier.map(p => p.id)), options.today);
  return { proposals: kept, dropped, leads, model };
}

// ---------------------------------------------------------------------------

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

async function main() {
  const root = process.cwd();
  const data = (name: string) => join(root, "public/data", name);
  const today = todayIn();
  const input: LeadInput = {
    concerts: readJson<{ concerts: LeadInput["concerts"] }>(data("concerts.json"), { concerts: [] }).concerts,
    setlists: readJson<{ entries: LeadInput["setlists"] }>(data("setlists-cache.json"), { entries: [] }).entries,
    photos: readJson<{ assets: LeadInput["photos"] }>(data("media-index.json"), { assets: [] }).assets,
    today,
  };

  const attended = eligibleConcerts(input.concerts, today).length;
  console.log(`${attended} past shows the owner attended.`);
  if (attended === 0) {
    console.log("No attendance is recorded in concerts.json. Run a data refresh so the sheet's \"who\" column is read.");
    return;
  }

  if (process.argv.includes("--leads")) {
    for (const lead of gatherLeads(input)) console.log(`[${lead.kind}] ${lead.summary}`);
    return;
  }

  const path = join(root, PROPOSALS_PATH);
  const file = readJson<ProposalFile>(path, { proposals: [] });
  const notes = readJson<{ posts: Array<{ headline: string }> }>(data("liner-notes.json"), { posts: [] });
  const result = await proposeStories({ ...input, existingNotes: notes.posts.map(p => p.headline), earlier: file.proposals });

  for (const line of result.dropped) console.log(`Dropped ${line}`);
  console.log(`${result.leads.length} leads, ${result.proposals.length} new proposals (${result.model}).`);
  if (result.proposals.length) {
    writeFileSync(path, JSON.stringify({ proposals: [...file.proposals, ...result.proposals] }, null, 2) + "\n");
    for (const p of result.proposals) console.log(`- ${p.title}`);
  }
}

if (process.argv[1]?.endsWith("propose.ts")) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
