// The six Phase-1 tools. Narration is inline and first-person — see
// `.claude/skills/liner-notes-voice/SKILL.md` (the source of truth) and
// docs/specs/future/global-mcp-server.md §"The 6 Tools".
//
// Pure narration functions (archiveInfo, searchConcerts, artistHistory, …) take
// already-loaded data and return text, so tools.test.ts can snapshot them without a
// network. registerTools() is the I/O seam: it fetches via the data layer, then narrates.

import { z } from "zod";
import { EMPTY_ALIAS_INDEX, aliasName, buildAliasIndex, canonicalSlug, slugsFor, type AliasIndex, type ArtistAliasData } from "./aliases.js";
// The ONE implementation of the song-albums lookup key, shared with the build
// scripts. Pure string code with zero imports, so it bundles into a Worker.
// Hand-building this key is how a reader silently matches nothing.
// ONE implementation of the song-albums lookup, shared with the build scripts
// and the liner-notes detectors. Pure string code, bundles into a Worker.
// Resolving this key differently in any consumer silently matches nothing.
import { lookupSongAlbum } from "../../../scripts/utils/song-album-lookup.js";
import { deriveArchiveStats } from "../../../src/utils/archiveStats.js";
// Who "Mike" is — the owner is not an act, and asking for him by name must not
// fuzzy-match a performer. See owner.ts for the whole story.
import { OWNER_FIRST_NAME, OWNER_NAME, isOwnerReference, ownerNotAnArtist } from "./owner.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  AlbumEras,
  AlbumRef,
  ArtistEra,
  ArtistsMetadata,
  ArtistsTopTracks,
  Concert,
  ConcertEra,
  CycleBucket,
  Env,
  FactsData,
  MostPlayedSongs,
  Narration,
  SetlistEntry,
  SetlistSong,
  SetlistsCache,
  SongAlbum,
  SongAlbums,
  VenueMetadata,
  VenuesMetadata,
} from "./types.js";
import { coverArtUrl } from "./types.js";
import { isMine, standing, standingLabel, standingNote, todayISO } from "./attendance.js";
import {
  getAlbumEras,
  getArtistsMetadata,
  getArtistsTopTracks,
  getConcerts,
  getFacts,
  getMostPlayedSongs,
  getNarration,
  getSetlistsCache,
  getSongAlbums,
  getVenuesMetadata,
  isQueryUsageOverCap,
  readQueryUsage,
  recordQueryUsage,
  getArtistAliases,
  getMediaIndex,
} from "./data.js";
import {
  MEDIA_RESULT_LIMIT,
  artistMediaNote,
  nightMediaNote,
  nightsMediaNote,
  selectMedia,
  withMediaNote,
  type MediaFilter,
  type MediaIndexFile,
  type MediaItem,
} from "./media.js";
import { recordMcpQuery } from "./telemetry.js";
import QUERY_PROMPT from "../prompts/query.md";

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text }], isError };
}

// Spec Error Handling §5 — every tool handler runs inside this wrapper. A thrown
// runtime exception is logged (surfaces in `wrangler tail`) and turned into a narrated
// apology rather than bubbling up as a 500.
export function wrapTool(
  name: string,
  handler: (args: Record<string, unknown>) => Promise<CallToolResult>,
): (args: Record<string, unknown>) => Promise<CallToolResult> {
  return async (args: Record<string, unknown>) => {
    try {
      return await handler(args ?? {});
    } catch (e) {
      console.error(`Tool ${name} threw:`, e);
      return textResult(
        "Something went wrong answering that — try again or ask something else.",
        true,
      );
    }
  };
}

// Phase 4 (#174) — the same error-wrapped handler, plus a fire-and-forget telemetry write per call
// (dataset `mcp_queries`). wrapTool never throws and stamps isError on a failed result, so reading
// that flag here gives a clean ok/error outcome without a second try/catch. The write is a no-op
// unless MCP_ANALYTICS is bound (see telemetry.ts), so this changes nothing in dev/test.
export function instrument(
  env: Env,
  name: string,
  handler: (args: Record<string, unknown>) => Promise<CallToolResult>,
): (args: Record<string, unknown>) => Promise<CallToolResult> {
  const wrapped = wrapTool(name, handler);
  return async (args: Record<string, unknown>) => {
    const result = await wrapped(args ?? {});
    recordMcpQuery(env, name, result.isError ? "error" : "ok");
    return result;
  };
}

// Spec Error Handling §1 (HTTP failure) + §2 (malformed JSON). cachedJsonFetch collapses
// both to a logged null; tools turn that null into this narrated result instead of a 500.
export function dataUnavailableResult(): CallToolResult {
  return textResult(
    "My archive data is temporarily unavailable. Try again in a moment.",
    true,
  );
}

// Tool callbacks run inside the Durable Object, where there's no per-request
// ExecutionContext. cachedJsonFetch only uses ctx.waitUntil to defer the cache write, so
// a fire-and-forget shim is sufficient — the fetch itself is still awaited.
const bgCtx = {
  waitUntil: (p: Promise<unknown>) => {
    void Promise.resolve(p).catch(() => {});
  },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

// ---------- formatting helpers ----------

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MONTHS_ABBR = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function parseISO(d: string): { y: number; m: number; day: number } {
  const [y, m, day] = d.split("-").map(Number);
  return { y, m, day };
}

function fullDate(d: string): string {
  const { y, m, day } = parseISO(d);
  return `${MONTHS[m - 1]} ${day}, ${y}`;
}

function monYear(d: string): string {
  const { y, m } = parseISO(d);
  return `${MONTHS_ABBR[m - 1]} ${y}`;
}

function byDate(a: { date: string }, b: { date: string }): number {
  return a.date.localeCompare(b.date);
}

function joinList(items: string[]): string {
  const xs = items.filter(Boolean);
  if (xs.length === 0) return "";
  if (xs.length === 1) return xs[0];
  if (xs.length === 2) return `${xs[0]} and ${xs[1]}`;
  return `${xs.slice(0, -1).join(", ")}, and ${xs[xs.length - 1]}`;
}

function cap(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}

function openerLine(openers: string[], indent: string): string | null {
  if (!openers || openers.length === 0) return null;
  return `${indent}With ${joinList(openers)} opening.`;
}

// ---------- deep links back to the site (#132) ----------
// The Artists and Venues scenes are both generated from the same concerts these tools
// read, so any headlinerNormalized / venueNormalized slug resolves to a real card — no
// lookup needed. URL shape per docs/DEEP_LINKING.md. Markdown renders as a clickable link
// in MCP clients; clients that don't render markdown still show readable text.
//
// Note: the model paraphrases tool output before the user sees it, so SERVER_INSTRUCTIONS
// and the explore_archive prompt tell it to preserve these links (see index.ts).
const SITE_BASE_URL = "https://concerts.morperhaus.org";

function artistLink(name: string, slug: string): string {
  return `[${name}](${SITE_BASE_URL}/?scene=artists&artist=${slug})`;
}

function venueLink(name: string, slug: string): string {
  return `[${name}](${SITE_BASE_URL}/?scene=venues&venue=${slug})`;
}

// #200 — a link to one specific night, opening the gatefold with that setlist
// already expanded. Keyed on the concert date, never c.id: those are row-order
// artifacts, so a re-import that renumbers rows would break every link already
// sent. Shape asserted against test/fixtures/deep-link-urls.json.
//
// Only emit this where a setlist actually exists. The URL resolves either way
// (the panel renders "No setlist available"), but a link offered *as* a setlist
// that turns out to be empty is worse than no link — only 117 of 183 concerts
// have one, so that branch is load-bearing, not an edge case.
function showLink(label: string, artistSlug: string, date: string): string {
  return `[${label}](${SITE_BASE_URL}/?scene=artists&artist=${artistSlug}&show=${date})`;
}

// Liner-notes-style links footer. The model paraphrases tool prose (and drops inline
// links woven into it), but a clearly-delimited block at the very end survives far more
// reliably. We extract the links already present in the response, dedupe by URL, and
// append them as one labelled footer. No-op when a response has no links.
function linkFooter(text: string): string {
  const re = /\[([^\]]+)\]\((https:\/\/[^)]+)\)/g;
  const byUrl = new Map<string, string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!byUrl.has(m[2])) byUrl.set(m[2], m[1]);
  }
  if (byUrl.size === 0) return "";
  const items = [...byUrl].map(([url, label]) => `[${label}](${url})`);
  return `\n\n---\n**Open on the site:** ${items.join(" · ")}`;
}

// Count occurrences keyed by a selector, returned as [label, count] sorted desc.
function tally(concerts: Concert[], key: (c: Concert) => string): [string, number][] {
  const counts = new Map<string, number>();
  for (const c of concerts) {
    const k = key(c);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** One act's nights in the archive, with its billings merged. */
export interface ActTally {
  slug: string;
  name: string;
  count: number;
  /** Of `count`, the nights they headlined. */
  headlined: number;
  firstYear: number;
  lastYear: number;
}

// Every act's nights, headlining or opening, with an act's billings merged: the way the site's
// artist cards count. Headliners alone put Social Distortion (8) ahead of The English Beat (10).
// Most first, then by name. Ask's ranking card draws from this too, so its numbers match the prose.
export function tallyActs(concerts: Concert[], aliases: AliasIndex): ActTally[] {
  const acts = new Map<string, ActTally>();
  for (const c of concerts) {
    const bill = [
      { name: c.headliner, slug: c.headlinerNormalized, headlining: true },
      ...c.openers
        .map((o) => o.trim())
        .filter(Boolean)
        .map((name) => ({ name, slug: normalizeName(name), headlining: false })),
    ];
    const counted = new Set<string>();
    for (const { name, slug, headlining } of bill) {
      const key = canonicalSlug(aliases, slug);
      if (counted.has(key)) continue;
      counted.add(key);
      const act = acts.get(key) ?? {
        slug: key,
        name: aliasName(aliases, slug) ?? name,
        count: 0,
        headlined: 0,
        firstYear: c.year,
        lastYear: c.year,
      };
      act.count += 1;
      if (headlining) act.headlined += 1;
      act.firstYear = Math.min(act.firstYear, c.year);
      act.lastYear = Math.max(act.lastYear, c.year);
      acts.set(key, act);
    }
  }
  return [...acts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function topActs(concerts: Concert[], aliases: AliasIndex): [string, number][] {
  return tallyActs(concerts, aliases).map((a) => [a.name, a.count]);
}

// ===================================================================
// 1. get_archive_info
// ===================================================================

export function archiveInfo(
  allConcerts: Concert[],
  facts: FactsData | null,
  aliases: AliasIndex = EMPTY_ALIAS_INDEX,
  today: string = todayISO(),
): string {
  // "I've been to" can only mean shows that have happened, and that the owner was at.
  const concerts = allConcerts.filter((c) => isMine(c, today));
  const count = (s: ReturnType<typeof standing>) => allConcerts.filter((c) => standing(c, today) === s).length;
  const upcoming = count("upcoming");
  const wifes = count("wife");
  const unrecorded = count("unrecorded");
  const sorted = [...concerts].sort(byDate);
  const total = sorted.length;
  if (total === 0) return "The archive is empty right now.";

  const first = sorted[0];
  const last = sorted[total - 1];
  // Same derivation the app and the OG card use (#295), over the owner's shows
  // only. The site counts every row, so its venue count can be higher than this one.
  const { venues, cities } = deriveArchiveStats(concerts);

  const topArtists = topActs(concerts, aliases).slice(0, 5);
  const topVenues = tally(concerts, (c) => c.venue).slice(0, 5);
  const topDecade = tally(concerts, (c) => c.decade)[0];

  // longest gap between consecutive shows
  let maxGap = 0;
  let gapA = first;
  let gapB = sorted[1] ?? first;
  for (let i = 1; i < total; i++) {
    const days = Math.round(
      (Date.parse(sorted[i].date) - Date.parse(sorted[i - 1].date)) / 86_400_000,
    );
    if (days > maxGap) {
      maxGap = days;
      gapA = sorted[i - 1];
      gapB = sorted[i];
    }
  }

  // top genre — prefer the pre-computed fact, fall back to computing
  let genreLine = "";
  // The pre-computed fact counts every row, so it only holds when every past row is his.
  const genreFact = wifes + unrecorded > 0 ? undefined : facts?.facts.find((f) => f.id === "top-genre");
  if (genreFact?.headline.includes(":")) {
    const [g, rest] = genreFact.headline.split(":");
    const num = rest.match(/\d+/)?.[0];
    if (num) genreLine = `More ${g.trim()} than anything else — ${num} shows.`;
  }
  if (!genreLine) {
    const topGenre = tally(
      concerts.filter((c) => c.genre),
      (c) => c.genre,
    )[0];
    if (topGenre) genreLine = `More ${topGenre[0]} than anything else — ${topGenre[1]} shows.`;
  }

  const span = last.year - first.year;
  const fmtCount = ([name, n]: [string, number]) => `${name} (${n})`;

  const lines = [
    // Says whose archive this is, out loud, in the one tool a client reaches for
    // first. A model that has read this can resolve "how many times has Mike seen
    // them" on its own, without the resolver guard ever having to fire.
    `I'm ${OWNER_NAME}'s concert archive, and I speak as him: "I" is ${OWNER_FIRST_NAME}, and what I count as mine are the shows he was at.`,
    "",
    `I've been to ${total} concerts across ${span} years, from ${first.year} to ${last.year} — ${venues} venues in ${cities} cities.`,
    "",
    `The artists I've seen most: ${topArtists.map(fmtCount).join(", ")}.`,
    `The rooms I keep returning to: ${topVenues.map(fmtCount).join(", ")}.`,
    `My busiest decade was the ${topDecade[0]}, with ${topDecade[1]} shows.`,
  ];
  if (genreLine) lines.push(genreLine);
  if (upcoming > 0) lines.push(`${upcoming} more ${upcoming === 1 ? "show is" : "shows are"} on the calendar.`);
  if (wifes > 0) {
    lines.push(
      `${wifes} more ${wifes === 1 ? "show in here was my wife's" : "shows in here were my wife's"}, without me. ${wifes === 1 ? "It is" : "They are"} listed and labelled as hers, and never counted as mine.`,
    );
  }
  if (unrecorded > 0) {
    lines.push(`${unrecorded} more ${unrecorded === 1 ? "has" : "have"} no record of who went, so I don't count ${unrecorded === 1 ? "it" : "them"} either.`);
  }
  lines.push(
    "",
    `The longest I went without a show was ${maxGap} days, between ${gapA.headliner} in ${monYear(gapA.date)} and ${gapB.headliner} in ${monYear(gapB.date)}.`,
  );
  const out = lines.join("\n");
  return out + linkFooter(out);
}

// ===================================================================
// 2. search_concerts
// ===================================================================

export interface SearchParams {
  artist?: string;
  year?: number;
  month?: number; // 1-12 — calendar month across all years (e.g. "shows in June")
  decade?: string;
  city?: string;
  genre?: string;
  limit?: number;
  /** v5.4 (#271) — where the show sat in the artist's album cycle. */
  cycleBucket?: CycleBucket;
  /** true: only shows outside the United States. false: only shows inside it. */
  abroad?: boolean;
}

/**
 * The fifty states and DC, as concerts.json spells them. A show's `state` holds its country when
 * it isn't in one ("UK", "Mexico"), so a state not on this list is a show abroad. There is no
 * country field, and "outside the US" had no answer until this.
 */
const US_STATES = new Set([
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware",
  "District of Columbia", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa",
  "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota",
  "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey",
  "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon",
  "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah",
  "Vermont", "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
]);

export const isAbroad = (c: Pick<Concert, "state">): boolean => !US_STATES.has(c.state);

const CYCLE_LABEL: Record<CycleBucket, string> = {
  fresh: "on a brand-new record (under 90 days out)",
  current: "inside the first year of a record",
  mature: "one to three years into a record",
  deep: "three to ten years into a record",
  catalog: "more than a decade past the last record",
};

export function searchConcerts(
  concerts: Concert[],
  params: SearchParams,
  eras: AlbumEras | null = null,
  today: string = todayISO(),
): { text: string; matches: Concert[] } {
  // The artist filter is a substring match, so `artist: "Mike"` would quietly return
  // the shows of whichever performer happens to contain it. The owner is on no bill —
  // the archive is his — so name him rather than answering with a stranger's shows.
  if (params.artist && isOwnerReference(params.artist)) {
    return { text: ownerNotAnArtist(), matches: [] };
  }

  const limit = Math.min(Math.max(params.limit ?? 10, 1), 25);

  // Concerts with no era data can't answer a cycle question. They're excluded
  // rather than guessed at, and the count is reported below — a silent drop
  // would read as "these are all the shows", which is a different claim.
  const cycleFilterActive = Boolean(params.cycleBucket && eras);
  let missingEra = 0;

  const matches = concerts
    .filter((c) => {
      if (params.artist) {
        const q = params.artist.toLowerCase();
        const inHeadliner = c.headliner.toLowerCase().includes(q);
        const inOpeners = c.openers.some((o) => o.toLowerCase().includes(q));
        if (!inHeadliner && !inOpeners) return false;
      }
      if (params.year && c.year !== params.year) return false;
      if (params.month && c.month !== params.month) return false;
      if (params.decade && c.decade.toLowerCase() !== params.decade.toLowerCase()) return false;
      if (params.city) {
        const q = params.city.toLowerCase();
        if (!c.city.toLowerCase().includes(q) && !c.cityState.toLowerCase().includes(q)) {
          return false;
        }
      }
      if (params.genre && !c.genre.toLowerCase().includes(params.genre.toLowerCase())) {
        return false;
      }
      if (typeof params.abroad === "boolean" && isAbroad(c) !== params.abroad) return false;
      if (cycleFilterActive) {
        const era = eras!.concerts[c.id];
        if (!era?.cycleBucket) {
          missingEra++;
          return false;
        }
        if (era.cycleBucket !== params.cycleBucket) return false;
      }
      return true;
    })
    .sort(byDate);

  const bits: string[] = [];
  if (params.artist) bits.push(`"${params.artist}"`);
  if (params.genre) bits.push(params.genre);
  if (params.city) bits.push(params.city);
  if (params.abroad === true) bits.push("outside the US");
  if (params.abroad === false) bits.push("in the US");
  if (params.month) bits.push(MONTHS[params.month - 1]);
  if (params.year) bits.push(String(params.year));
  else if (params.decade) bits.push(`the ${params.decade}`);
  if (cycleFilterActive) bits.push(CYCLE_LABEL[params.cycleBucket!]);
  const summary = bits.length ? bits.join(", ") : "everything";

  const total = matches.length;
  if (total === 0) {
    return { text: `I don't have anything matching ${summary} in the archive.`, matches: [] };
  }

  const shown = matches.slice(0, limit);
  const lines: string[] = [`${total} ${total === 1 ? "concert" : "concerts"} matching ${summary}:`, ""];
  for (const c of shown) {
    lines.push(
      `${artistLink(c.headliner, c.headlinerNormalized)} — ${venueLink(c.venue, c.venueNormalized)}, ${c.city} (${monYear(c.date)}) [${c.id}]${standingLabel(c, today)}`,
    );
    const opener = openerLine(c.openers, "  ");
    if (opener) lines.push(opener);
  }
  if (total > limit) {
    lines.push("", `That's ${limit} of ${total} — try narrowing the search.`);
  }
  // Counted over every match, not only the ones shown: "how many did I see" is asked of the total.
  const note = standingNote(matches, today);
  if (note) lines.push("", note);
  if (missingEra > 0) {
    lines.push(
      "",
      missingEra === 1
        ? "1 show has no album-cycle data and wasn't considered."
        : `${missingEra} shows have no album-cycle data and weren't considered.`,
    );
  }
  const out = lines.join("\n");
  return { text: out + linkFooter(out), matches: shown };
}

// ===================================================================
// 3. get_artist_history (+ shared artist resolution, Error Handling §4)
// ===================================================================

export type ArtistResolution =
  | { kind: "match"; name: string; slug: string; slugs: string[] }
  | { kind: "ambiguous"; options: string[] }
  /**
   * The query named the archive's owner, not an act. Its own kind rather than
   * "none" because the honest answer is not "isn't in the archive" — he's in all
   * of it — and because every caller should say so in the same words.
   */
  | { kind: "owner"; name: string }
  | { kind: "none" };

/**
 * Fold a raw billing match onto its canonical act (#227). "The Brian Setzer
 * Orchestra" and "Brian Setzer '68 Comeback Special" answer as one artist with
 * eight shows rather than four artists with one or four each. `slugs` carries
 * every billing so callers can match concerts under any of them.
 */
function matched(aliases: AliasIndex, name: string, slug: string): ArtistResolution {
  const canon = canonicalSlug(aliases, slug);
  return {
    kind: "match",
    name: aliasName(aliases, slug) ?? name,
    slug: canon,
    slugs: slugsFor(aliases, slug),
  };
}

export function resolveArtist(
  concerts: Concert[],
  query: string,
  aliases: AliasIndex = EMPTY_ALIAS_INDEX,
): ArtistResolution {
  const q = query.trim().toLowerCase();
  const byName = new Map<string, { display: string; slug: string }>();

  // Headliners first — their slug ships with the record, so it is authoritative.
  for (const c of concerts) {
    const key = c.headliner.toLowerCase();
    if (!byName.has(key)) byName.set(key, { display: c.headliner, slug: c.headlinerNormalized });
  }

  // #219 — openers are artists too. Most of the archive has never headlined, and
  // indexing headliners alone made those bands answer "isn't in the archive" while
  // search_concerts found them fine. Added in a second pass so a band that has both
  // headlined and opened keeps its headline spelling and slug.
  //
  // No *Normalized field ships for openers, so the slug is derived the way the site
  // derives it (src/utils/normalize.ts) — that equivalence is what keeps the links
  // these tools emit pointing at real artist cards.
  for (const c of concerts) {
    for (const opener of c.openers) {
      const name = opener.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!byName.has(key)) byName.set(key, { display: name, slug: normalizeName(name) });
    }
  }

  const exact = byName.get(q);
  if (exact) return matched(aliases, exact.display, exact.slug);

  // Then an exact slug, so a caller can hand back the slug out of a link these tools
  // emitted — "the-psychedelic-furs" as readily as "The Psychedelic Furs". resolveVenue
  // has always accepted its normalizedName; artists were the inconsistent one, and a
  // multi-word artist was unreachable that way (only 21 of 107 headliners resolved).
  //
  // Placed after the display-name check and before partials so it can only ever convert
  // a miss into a hit: an exact name still wins, and a query that matches no slug falls
  // through to the same partial/ambiguity handling as before. Insertion order puts
  // headliners first, so a band that has both headlined and opened keeps its slug.
  const qSlug = normalizeName(q);
  if (qSlug) {
    for (const v of byName.values()) {
      if (v.slug === qSlug) return matched(aliases, v.display, v.slug);
    }
  }

  // "Mike" is the person whose shows these are, not someone who played them. Checked
  // here — after exact name and exact slug, before any partial matching — so a real
  // act always wins its own name back, and only the guessing path is intercepted.
  // Without this, `get_artist_history("Mike")` partial-matched the one headliner
  // whose name starts with Mike and answered confidently about the wrong person.
  if (isOwnerReference(q)) return { kind: "owner", name: OWNER_NAME };

  const partials = [...byName.entries()].filter(([name]) => name.includes(q));
  if (partials.length === 0) return { kind: "none" };
  if (partials.length === 1) {
    const [, v] = partials[0];
    return matched(aliases, v.display, v.slug);
  }

  // Multiple partials. If the shortest is contained in all the others, they're one family
  // (e.g. "Peter Hook" ⊂ "Peter Hook and the Light") — prefer it. Otherwise disambiguate.
  const sorted = [...partials].sort((a, b) => a[0].length - b[0].length);
  const [shortestName, shortestVal] = sorted[0];
  if (sorted.every(([name]) => name.includes(shortestName))) {
    return matched(aliases, shortestVal.display, shortestVal.slug);
  }
  return { kind: "ambiguous", options: sorted.map(([, v]) => v.display).sort() };
}

export function artistHistory(
  concerts: Concert[],
  query: string,
  artistsMeta: ArtistsMetadata,
  topTracks: ArtistsTopTracks,
  narration: Narration | null = null,
  aliases: AliasIndex = EMPTY_ALIAS_INDEX,
  eras: AlbumEras | null = null,
  today: string = todayISO(),
): string {
  const r = resolveArtist(concerts, query, aliases);
  if (r.kind === "owner") return ownerNotAnArtist();
  if (r.kind === "none") return `${query.trim()} isn't in the archive.`;
  if (r.kind === "ambiguous") {
    return [
      `I have a few artists matching "${query.trim()}":`,
      ...r.options.map((o) => `- ${o}`),
      "",
      "Which one did you mean?",
    ].join("\n");
  }

  // Matched on slug rather than display name so an opening slot counts as a show
  // (#219). Slug comparison also folds together spellings differing only in case or
  // punctuation ("Yaz!" / "Yaz"). It does NOT fold a leading article — "Psychedelic
  // Furs" and "The Psychedelic Furs" are still distinct slugs, which is why that split
  // had to be corrected in the source data rather than papered over here.
  // Any of the act's billings counts as the act (#227).
  const isThem = new Set(r.slugs);
  const headlined = (c: Concert) => isThem.has(c.headlinerNormalized);
  const onBill = concerts
    .filter((c) => headlined(c) || c.openers.some((o) => isThem.has(normalizeName(o))))
    .sort(byDate);
  // "I've seen them" counts the owner's nights. The rest are listed below, labelled.
  const shows = onBill.filter((c) => isMine(c, today));
  const others = onBill.filter((c) => !isMine(c, today));
  const showLines = (c: Concert, prefix: string): string[] => {
    const out = [`${prefix}${fullDate(c.date)} — ${venueLink(c.venue, c.venueNormalized)}, ${c.city} [${c.id}]${standingLabel(c, today)}`];
    if (headlined(c)) {
      const opener = openerLine(c.openers, "   ");
      if (opener) out.push(opener);
    } else {
      // Who they opened for is the fact that places the night; the rest of the
      // undercard belongs to the headliner's history, not theirs.
      out.push(`   Opening for ${artistLink(c.headliner, c.headlinerNormalized)}.`);
    }
    return out;
  };
  if (shows.length === 0) {
    const out = [
      `I haven't seen ${artistLink(r.name, r.slug)} myself. ${others.length === 1 ? "The one show" : `The ${others.length} shows`} in the archive:`,
      "",
      ...others.flatMap((c) => showLines(c, "- ")),
    ].join("\n");
    return out + linkFooter(out);
  }
  // Narration and the album-cycle line are built ahead of time over every row.
  if (others.length > 0) {
    narration = null;
    eras = null;
  }
  const n = shows.length;
  const firstY = shows[0].year;
  const lastY = shows[n - 1].year;
  const openingSlots = shows.filter((c) => !headlined(c)).length;

  let header = `I've seen ${artistLink(r.name, r.slug)} ${n} ${n === 1 ? "time" : "times"}`;
  if (n > 1) header += lastY > firstY ? `, across ${lastY - firstY} years (${firstY}–${lastY})` : `, all in ${firstY}`;
  header += ".";

  const lines = [header];

  // An opening slot is a different memory from a headline set — say which, rather than
  // flattening both into a show count.
  if (openingSlots === n) {
    lines.push(
      n === 1
        ? "An opening set — never a headline show of their own in my archive."
        : "Always in the opening slot — never a headline show of their own in my archive.",
    );
  } else if (openingSlots > 0) {
    lines.push(`${n - openingSlots} headlining, ${openingSlots} opening.`);
  }

  const meta = artistsMeta[r.slug];
  const formedGenre: string[] = [];
  if (meta?.formed) formedGenre.push(`Formed ${meta.formed}`);
  if (meta?.genres?.length) formedGenre.push(meta.genres[0]);
  if (formedGenre.length) lines.push(`${formedGenre.join(", ")}.`);

  if (narration?.context) lines.push(narration.context);

  // v5.4 (#271) — the album cycles these shows fell across. Only worth saying
  // when there is more than one; "seen across 1 album cycle" is noise.
  const artistEra = eras?.artists[r.slug] ?? (eras ? eras.artists[canonicalSlug(aliases, r.slug)] : undefined);
  if (artistEra && artistEra.erasSeen.length >= 2) {
    lines.push(
      `Seen across ${artistEra.erasSeen.length} album cycles: ${joinList(artistEra.erasSeen.map((e) => e.title))}.`,
    );
  }

  lines.push("");
  shows.forEach((c, i) => lines.push(...showLines(c, `${i + 1}. `)));
  if (others.length > 0) {
    lines.push("", "Also in the archive, and not counted above:", ...others.flatMap((c) => showLines(c, "- ")));
  }

  const tracks = topTracks[r.slug]?.tracks;
  if (tracks?.length) {
    lines.push("", `Known for ${joinList(tracks.slice(0, 2).map((t) => t.name))}.`);
  }

  let arc: string;
  if (narration?.closingArc) arc = narration.closingArc;
  else if (n === 1) arc = `A single show. ${r.name} appears in the archive once.`;
  else if (n <= 4) arc = `Seen ${n} times, ${firstY} to ${lastY}.`;
  else arc = `${r.name} is one of the artists I've seen most — ${n} times over ${lastY - firstY} years.`;
  lines.push("", arc);

  const out = lines.join("\n");
  return out + linkFooter(out);
}

// ===================================================================
// 4. get_venue_history
// ===================================================================

export type VenueResolution =
  | { kind: "match"; venue: VenueMetadata }
  | { kind: "ambiguous"; options: string[] }
  | { kind: "none" };

export function resolveVenue(venues: VenuesMetadata, query: string): VenueResolution {
  const q = query.trim().toLowerCase();
  const entries = Object.values(venues);

  const exact = entries.find((v) => v.name.toLowerCase() === q || v.normalizedName === q);
  if (exact) return { kind: "match", venue: exact };

  const partials = entries.filter(
    (v) => v.name.toLowerCase().includes(q) || v.cityState.toLowerCase().includes(q),
  );
  if (partials.length === 0) return { kind: "none" };
  if (partials.length === 1) return { kind: "match", venue: partials[0] };

  const sorted = [...partials].sort((a, b) => a.name.length - b.name.length);
  const shortest = sorted[0];
  if (sorted.every((v) => v.name.toLowerCase().includes(shortest.name.toLowerCase()))) {
    return { kind: "match", venue: shortest };
  }
  return { kind: "ambiguous", options: sorted.map((v) => v.name).sort() };
}

export function venueHistory(
  venues: VenuesMetadata,
  concerts: Concert[],
  query: string,
  narration: Narration | null = null,
  today: string = todayISO(),
): string {
  const r = resolveVenue(venues, query);
  if (r.kind === "none") return `${query.trim()} isn't in the archive.`;
  if (r.kind === "ambiguous") {
    return [
      `I have a few venues matching "${query.trim()}":`,
      ...r.options.map((o) => `- ${o}`),
      "",
      "Which one did you mean?",
    ].join("\n");
  }

  const v = r.venue;
  const shows = [...(v.concerts ?? [])].sort(byDate);
  const total = v.stats?.totalConcerts ?? shows.length;

  const byId = new Map(concerts.map((c) => [c.id, c]));
  const openersById = new Map(concerts.map((c) => [c.id, c.openers]));
  const slugById = new Map(concerts.map((c) => [c.id, c.headlinerNormalized]));
  // A venue row that joins to no concert is a data gap, not an attendance fact.
  const label = (id: string) => (byId.has(id) ? standingLabel(byId.get(id)!, today) : "");
  const mine = shows.filter((s) => !label(s.id));
  const allMine = mine.length === shows.length;
  // Visits are the owner's; the narration and the venue's own stats count every row.
  if (!allMine) narration = null;
  const n = allMine ? total : mine.length;
  const firstY = parseISO((allMine ? v.stats?.firstEvent : undefined) ?? mine[0]?.date ?? "0-0-0").y;
  const lastY = parseISO((allMine ? v.stats?.lastEvent : undefined) ?? mine[mine.length - 1]?.date ?? "0-0-0").y;

  const lines = [
    `${venueLink(v.name, v.normalizedName)}, ${v.cityState} — ${total} ${total === 1 ? "show" : "shows"} in the archive${allMine ? "" : `, ${mine.length === 0 ? "none" : mine.length} of them mine`}.`,
  ];

  let ctx = "";
  if (narration?.context) ctx = narration.context;
  else if (v.notes) ctx = `${v.notes.replace(/\.$/, "")}.`;
  else if (v.status && v.status !== "active") {
    ctx = `${cap(v.status)}${v.closedDate ? ` as of ${monYear(v.closedDate)}` : ""}.`;
  }
  if (ctx) lines.push(ctx);

  lines.push("");
  shows.forEach((s, i) => {
    const slug = slugById.get(s.id);
    const headliner = slug ? artistLink(s.headliner, slug) : s.headliner;
    lines.push(`${i + 1}. ${fullDate(s.date)} — ${headliner} [${s.id}]${label(s.id)}`);
    const opener = openerLine(openersById.get(s.id) ?? [], "   ");
    if (opener) lines.push(opener);
  });

  let note: string;
  if (narration?.closingArc) note = narration.closingArc;
  else if (n === 0) note = "I haven't been here myself.";
  else if (n === 1) note = `A single visit — ${fullDate(mine[0].date)}, ${mine[0].headliner}.`;
  else if (n <= 4) note = `Visited ${n} times, ${firstY} to ${lastY}.`;
  else note = `One of the venues I've returned to most — ${n} times across ${lastY - firstY} years.`;
  lines.push("", note);

  const out = lines.join("\n");
  return out + linkFooter(out);
}

// ===================================================================
// 5. on_this_day
// ===================================================================

// `setlists` is optional so existing callers and tests keep working; when it's
// supplied, each night that has a setlist on record links straight to it (#200).
export function onThisDay(
  concerts: Concert[],
  month: number,
  day: number,
  setlists: SetlistsCache | null = null,
  today: string = todayISO(),
): { text: string; matches: Concert[] } {
  const matches = concerts
    .filter((c) => c.month === month && c.day === day)
    .sort((a, b) => a.year - b.year);
  const mName = MONTHS[month - 1];

  if (matches.length === 0) {
    return { text: `Nothing in the archive on ${mName} ${day}. A quiet date.`, matches: [] };
  }

  const lines = [`On ${mName} ${day}, across the years:`, ""];
  for (const c of matches) {
    // The year label carries the link to that night, where a setlist exists.
    const hasSetlist =
      resolveSetlistEntry(setlists, c.id, c.headlinerNormalized).songs.length > 0;
    const year = hasSetlist
      ? showLink(String(c.year), c.headlinerNormalized, c.date)
      : String(c.year);
    lines.push(
      `${year}: ${artistLink(c.headliner, c.headlinerNormalized)} at ${venueLink(c.venue, c.venueNormalized)}, ${c.city} [${c.id}]${standingLabel(c, today)}`,
    );
  }
  if (matches.length === 1) {
    lines.push("", `One show on this date — ${matches[0].headliner}, ${matches[0].year}.`);
  }
  const out = lines.join("\n");
  return { text: out + linkFooter(out), matches };
}

// ===================================================================
// 6. surprise_me
// ===================================================================

export type SurpriseAngle =
  | "only-artist"
  | "only-venue"
  | "first-of-many"
  | "last-of-many"
  | "extreme-year"
  | "has-setlist"
  | "one-of-many";

// Matches src/utils/normalize.ts: lowercase, non-alphanumeric runs → hyphens, trimmed.
function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function songsOf(entry: SetlistEntry): SetlistSong[] {
  const sets = entry.setlist?.sets?.set ?? [];
  const songs: SetlistSong[] = [];
  for (const s of sets) for (const song of s.song ?? []) if (song.name) songs.push(song);
  return songs;
}

// What the site prints beside a title, in the same order: "(Duran Duran cover)",
// "(with Nile Rodgers)", "(tape)". Without this, a night of covers reads as a list of
// songs the headliner appears to have written.
function songLine(song: SetlistSong): string {
  const notes: string[] = [];
  if (song.cover?.name) notes.push(`${song.cover.name} cover`);
  if (song.with?.name) notes.push(`with ${song.with.name}`);
  if (song.tape) notes.push("tape");
  return song.name + notes.map((n) => ` (${n})`).join("");
}

export interface ResolvedSetlist {
  songs: SetlistSong[];
  tour?: string;
  isOpener: boolean;
  artistName?: string;
  /** Songs are known to be missing, and the order isn't known. */
  partial?: boolean;
}

// A single concert can have several cache entries — the headliner AND each opener get
// their own setlist.fm lookup (34 of 183 concerts, verified). Prefer the headliner's set;
// fall back to the richest opener set (flagged isOpener) so a covered night never reads as
// empty just because the headliner lookup missed. Empty/null setlists are skipped entirely.
//
// `asked` (the slugs of the act the question named) wins over both: asking for Blancmange's
// set at Thompson Twins' Glasgow show means Blancmange's set, not the headliner's.
function resolveSetlistEntry(
  setlists: SetlistsCache | null,
  concertId: string,
  headlinerNormalized: string,
  asked: ReadonlySet<string> | null = null,
): ResolvedSetlist {
  const withSongs = (setlists?.entries ?? [])
    .filter((e) => e.concertId === concertId)
    .map((e) => ({ e, songs: songsOf(e) }))
    .filter((x) => x.songs.length > 0);
  if (withSongs.length === 0) return { songs: [], isOpener: false };

  const theirs = asked ? withSongs.find((x) => asked.has(normalizeName(x.e.artistName))) : undefined;
  const headliner = withSongs.find(
    (x) => normalizeName(x.e.artistName) === headlinerNormalized,
  );
  const chosen =
    theirs ?? headliner ?? [...withSongs].sort((a, b) => b.songs.length - a.songs.length)[0];
  return {
    songs: chosen.songs,
    tour: chosen.e.setlist?.tour?.name,
    isOpener: normalizeName(chosen.e.artistName) !== headlinerNormalized,
    artistName: chosen.e.artistName,
    ...(chosen.e.setlist?.partial ? { partial: true } : {}),
  };
}

export function surpriseMe(
  concerts: Concert[],
  pick: (n: number) => number,
  setlists: SetlistsCache | null,
  artistsMeta: ArtistsMetadata,
  topTracks: ArtistsTopTracks,
  today: string = todayISO(),
): { text: string; angle: SurpriseAngle; concert: Concert } {
  // Every line this tool writes is "I saw", so it draws only from the owner's nights.
  concerts = concerts.filter((x) => isMine(x, today));
  const c = concerts[pick(concerts.length)];

  const sameArtist = concerts.filter((x) => x.headlinerNormalized === c.headlinerNormalized).sort(byDate);
  const artistCount = sameArtist.length;
  const venueCount = concerts.filter((x) => x.venueNormalized === c.venueNormalized).length;
  const isFirst = sameArtist[0].id === c.id;
  const isLast = sameArtist[sameArtist.length - 1].id === c.id;

  const yearCounts = tally(concerts, (x) => String(x.year));
  const busiestYear = Number(yearCounts[0][0]);
  const quietestYear = Number(yearCounts[yearCounts.length - 1][0]);

  const songs = resolveSetlistEntry(setlists, c.id, c.headlinerNormalized).songs;

  let angle: SurpriseAngle;
  let why: string;
  if (artistCount === 1) {
    angle = "only-artist";
    why = `I'm surfacing this one because it's the only time ${c.headliner} appears in the archive.`;
  } else if (venueCount === 1) {
    angle = "only-venue";
    why = `I'm picking this because it's the only show I've ever seen at ${c.venue}.`;
  } else if (isFirst) {
    angle = "first-of-many";
    why = `I'm picking this because it's the first of ${artistCount} times I'd see ${c.headliner}.`;
  } else if (isLast) {
    angle = "last-of-many";
    why = `I'm picking this because it's the most recent of ${artistCount} times I've seen ${c.headliner}.`;
  } else if (c.year === quietestYear || c.year === busiestYear) {
    angle = "extreme-year";
    why =
      c.year === busiestYear
        ? `This one stood out — ${c.year} was the busiest year in the archive.`
        : `This one stood out — ${c.year} was the quietest year in the archive.`;
  } else if (songs.length) {
    angle = "has-setlist";
    why = `I picked this because I have the setlist.`;
  } else {
    angle = "one-of-many";
    why = `I'm pulling this from the ${artistCount} times I've seen ${c.headliner}.`;
  }

  const lines = [
    why,
    "",
    `${artistLink(c.headliner, c.headlinerNormalized)} at ${venueLink(c.venue, c.venueNormalized)}, ${c.city}`,
    // Link the night only when there's a setlist behind it (#200) — this tool
    // already narrates two of its songs below, so the link pays off here.
    songs.length
      ? `${showLink(fullDate(c.date), c.headlinerNormalized, c.date)} [${c.id}]`
      : `${fullDate(c.date)} [${c.id}]`,
  ];

  const meta = artistsMeta[c.headlinerNormalized];
  const enrich: string[] = [];
  if (meta?.genres?.length) enrich.push(meta.genres[0]);
  if (meta?.formed) enrich.push(`Formed ${meta.formed}`);
  if (enrich.length) lines.push(enrich.join(" • "));

  const opener = openerLine(c.openers, "");
  if (opener) lines.push(opener);

  if (songs.length) {
    lines.push("", `The setlist that night included ${joinList(songs.slice(0, 2).map((s) => s.name))}.`);
  }
  const tracks = topTracks[c.headlinerNormalized]?.tracks;
  if (tracks?.length) {
    lines.push(`Known for ${joinList(tracks.slice(0, 2).map((t) => t.name))}.`);
  }

  const out = lines.join("\n");
  return { text: out + linkFooter(out), angle, concert: c };
}

// ===================================================================
// 7. get_concert_setlist
// ===================================================================

// Resolve a concert from {concertId} or {artist, date}. Returns the matched concert, a
// disambiguation/whiff message to return as-is, or null context the caller turns into a
// "tell me which show" prompt.
type ConcertResolution =
  /** `asked`: the slugs of the act the question named, when it named one. */
  | { kind: "match"; concert: Concert; asked?: ReadonlySet<string> }
  | { kind: "message"; text: string };

function resolveConcert(
  concerts: Concert[],
  args: { artist?: string; date?: string; concertId?: string },
  today: string = todayISO(),
): ConcertResolution {
  if (args.concertId) {
    const c = concerts.find((x) => x.id === args.concertId);
    if (c) return { kind: "match", concert: c };
    return { kind: "message", text: `I don't have a concert with id "${args.concertId}" in the archive.` };
  }

  if (!args.artist) {
    return {
      kind: "message",
      text: "Tell me which show — an artist (with a date if you have one), or a concert id like concert-59.",
    };
  }

  const r = resolveArtist(concerts, args.artist);
  if (r.kind === "owner") return { kind: "message", text: ownerNotAnArtist() };
  if (r.kind === "none") return { kind: "message", text: `${args.artist.trim()} isn't in the archive.` };
  if (r.kind === "ambiguous") {
    return {
      kind: "message",
      text: [
        `I have a few artists matching "${args.artist.trim()}":`,
        ...r.options.map((o) => `- ${o}`),
        "",
        "Which one did you mean?",
      ].join("\n"),
    };
  }

  // Every night they played, headlining or opening (#219), matched on any of the act's
  // billings (#227) — the same rule get_artist_history counts by. Headliner-only made an
  // opener's night unreachable: "Blancmange, Glasgow 2026" answered "I've seen them 1 time"
  // with their setlist sitting in the cache.
  const isThem = new Set(r.slugs);
  let shows = concerts
    .filter((c) => isThem.has(c.headlinerNormalized) || c.openers.some((o) => isThem.has(normalizeName(o))))
    .sort(byDate);
  if (args.date) {
    const d = args.date.trim();
    const matched = shows.filter(
      (c) => c.date === d || c.date.startsWith(d) || String(c.year) === d,
    );
    if (matched.length === 0) {
      return {
        kind: "message",
        text: `I don't have a ${r.name} show on ${d} in the archive — they're in it ${shows.length} ${shows.length === 1 ? "time" : "times"}.`,
      };
    }
    shows = matched;
  }

  if (shows.length === 1) return { kind: "match", concert: shows[0], asked: isThem };

  // Multiple candidates and no date narrowed it to one — ask which night.
  // The count is the owner's nights; every candidate is still offered, labelled.
  const seen = shows.filter((c) => isMine(c, today)).length;
  const lead =
    seen === shows.length
      ? `I've seen ${r.name} ${seen} times`
      : seen === 0
        ? `I haven't seen ${r.name} myself; the archive has ${shows.length} of their shows`
        : `I've seen ${r.name} ${seen} ${seen === 1 ? "time" : "times"}, and the archive has ${shows.length} of their shows`;
  return {
    kind: "message",
    text: [
      `${lead} — which night?`,
      ...shows.map((c) => `- ${fullDate(c.date)} — ${c.venue}, ${c.city}${isThem.has(c.headlinerNormalized) ? "" : ` (opening for ${c.headliner})`} [${c.id}]${standingLabel(c, today)}`),
    ].join("\n"),
  };
}

/**
 * One line naming the record an act was touring. Emits NOTHING when the data
 * is absent — a placeholder would be worse than silence, and every caller here
 * degrades to exactly its pre-v5.4 output.
 */
function eraLine(eras: AlbumEras | null, concertId: string): string | null {
  const era = eras?.concerts[concertId];
  if (!era?.currentAlbum || era.daysSinceRelease === null) return null;
  // agePhrase yields "9 months old", which reads correctly after a copula
  // ("...was 9 months old by then") but not inside this sentence, where it
  // produced "released 9 months old earlier" — shipped since v5.4.
  return `Touring ${era.currentAlbum.title} (released ${agePhrase(era.daysSinceRelease).replace(/ old$/, "")} earlier).`;
}

/** The attribution for one performed song, or null. Covers resolve like any other song. */
function songAlbumOf(
  song: SetlistSong,
  billing: string,
  songAlbums: SongAlbums | null,
  meta: ArtistsMetadata,
  aliases: ArtistAliasData | null,
): SongAlbum | null {
  return lookupSongAlbum<SongAlbum>(songAlbums?.songs, billing, song.name, {
    discographyKeys: aliases?.discographyKeys,
    artistsMetadata: meta,
  });
}

export function concertSetlist(
  concerts: Concert[],
  setlists: SetlistsCache | null,
  args: { artist?: string; date?: string; concertId?: string },
  topTracks: ArtistsTopTracks = {},
  eras: AlbumEras | null = null,
  songAlbums: SongAlbums | null = null,
  artistsMeta: ArtistsMetadata = {},
  aliases: ArtistAliasData | null = null,
  today: string = todayISO(),
): string {
  const r = resolveConcert(concerts, args, today);
  if (r.kind === "message") return r.text;

  const c = r.concert;
  const sl = resolveSetlistEntry(setlists, c.id, c.headlinerNormalized, r.asked ?? null);
  // The question named an act that opened this night (not the headliner).
  const askedOpener = !!r.asked && !r.asked.has(c.headlinerNormalized);
  const openerAsked = askedOpener ? c.openers.find((o) => r.asked!.has(normalizeName(o))) ?? null : null;

  // The date becomes the link to the night itself — but only below, on the
  // path where songs exist. The no-setlist fallback keeps artist/venue links
  // only, so we never hand back a "here's the setlist" link to an empty panel.
  // The date opens the set printed below, so it links to the act whose set that is: an
  // opener's night under the headliner's slug opens the headliner's (possibly empty) panel.
  const setSlug = sl.artistName ? normalizeName(sl.artistName) : c.headlinerNormalized;
  const head = [
    `${artistLink(c.headliner, c.headlinerNormalized)} at ${venueLink(c.venue, c.venueNormalized)}, ${c.city}`,
    `${showLink(fullDate(c.date), setSlug, c.date)} [${c.id}]${standingLabel(c, today)}`,
  ];

  // Graceful fallback — covers no-entry, setlist === null, and empty song lists alike.
  // State the gap plainly, then offer something that works (openers, best-known tracks).
  if (sl.songs.length === 0) {
    const lines = [
      openerAsked
        ? `I don't have a setlist on record for ${artistLink(openerAsked, normalizeName(openerAsked))} opening for ${artistLink(c.headliner, c.headlinerNormalized)} at ${venueLink(c.venue, c.venueNormalized)} on ${fullDate(c.date)} [${c.id}]${standingLabel(c, today)}.`
        : `I don't have a setlist on record for ${artistLink(c.headliner, c.headlinerNormalized)} at ${venueLink(c.venue, c.venueNormalized)} on ${fullDate(c.date)} [${c.id}]${standingLabel(c, today)}.`,
    ];
    const extras: string[] = [];
    if (c.openers.length) extras.push(`That night ${joinList(c.openers)} opened.`);
    const tracks = topTracks[c.headlinerNormalized]?.tracks;
    if (tracks?.length) {
      extras.push(`If it helps, they're best known for ${joinList(tracks.slice(0, 3).map((t) => t.name))}.`);
    }
    if (extras.length) lines.push("", ...extras);
    const out = lines.join("\n");
    return out + linkFooter(out);
  }

  const lines = [...head];

  // v5.4 (#271): the album cycle this night sat in, when known.
  const era = eraLine(eras, c.id);
  if (era && !sl.isOpener) lines.push(era);

  // Say whose set this is whenever it isn't simply the headliner's, as asked for.
  const chosenSlug = normalizeName(sl.artistName ?? c.headliner);
  if (askedOpener && r.asked!.has(chosenSlug)) {
    lines.push("", `${sl.artistName} opened for ${c.headliner} that night${sl.tour ? ` (${sl.tour} tour)` : ""}:`);
  } else if (askedOpener) {
    lines.push(
      "",
      `I don't have ${openerAsked}'s set from that night, but I do have ${sl.artistName}'s${sl.isOpener ? "" : " headline"} set:`,
    );
  } else if (sl.isOpener) {
    // Opener-only coverage: be explicit that this is the opener's set, not the headliner's.
    lines.push(
      "",
      `I don't have ${c.headliner}'s own setlist from that night, but I do have ${sl.artistName}'s opening set${sl.tour ? ` (${sl.tour} tour)` : ""}:`,
    );
  } else if (sl.tour) {
    lines.push(`On the ${sl.tour} tour.`, "");
  } else {
    lines.push("");
  }

  if (sl.partial) {
    lines.push("I only have part of this setlist, and not the order they played it in.", "");
  }

  // v6.0 (#277 §6a): the album each song came off, when we know it.
  //
  // Covers are deliberately NOT annotated. songLine() already prints
  // "(Public Enemy cover)", which names the original act — and the spec's rule
  // is that a cover annotates with the artist, not the album. Printing the
  // album too would read as though the headliner played a Public Enemy record.
  const billing = sl.artistName ?? c.headliner;
  const attributions = sl.songs.map((song) =>
    song.tape ? null : songAlbumOf(song, billing, songAlbums, artistsMeta, aliases),
  );
  const albumOf = (i: number): string | null => {
    const a = attributions[i];
    return a && !a.isCover ? a.albumTitle : null;
  };

  const numbered = sl.songs.map((song, i) => `${sl.partial ? "-" : `${i + 1}.`} ${songLine(song)}`);
  const identified = sl.songs.filter((_, i) => albumOf(i) !== null).length;

  // Column width for the annotations, capped so one long title cannot push the
  // whole block off to the right.
  const annotatedWidths = numbered
    .map((l, i) => (albumOf(i) === null ? 0 : l.length))
    .filter((n) => n > 0);
  const width = annotatedWidths.length
    ? Math.min(Math.max(...annotatedWidths), 44)
    : 0;

  sl.songs.forEach((song, i) => {
    const album = albumOf(i);
    // No attribution renders EXACTLY as it did pre-v6 — never "Unknown album",
    // and never a trailing pad.
    lines.push(album === null ? numbered[i] : `${numbered[i].padEnd(width)}  ${album}`);
    // setlist.fm's free-text note — "first time live since 1984", that kind of thing.
    // Indented under its song, the way the panel renders it.
    if (song.info) lines.push(`   ${song.info}`);
  });

  // Only when something was actually identified. With the data file absent —
  // or present and matching nothing — this whole block is silent and the output
  // is byte-identical to v5.4.
  // Not for part of a set: "1 of 1" would read as all of it.
  if (identified > 0 && !sl.partial) {
    const performed = sl.songs.filter((s) => !s.tape).length;
    const counts = new Map<string, number>();
    sl.songs.forEach((_, i) => {
      const a = albumOf(i);
      if (a) counts.set(a, (counts.get(a) ?? 0) + 1);
    });
    const [topAlbum, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const tail = topCount > 1 ? ` ${topCount} from ${topAlbum}.` : "";
    lines.push("", `${identified} of ${performed} songs identified.${tail}`);
  }

  const out = lines.join("\n");
  return out + linkFooter(out);
}

/** One performed song on a night, with the record it came off when known. */
export interface SelectedSong {
  title: string;
  /** setlist.fm's cover credit — "Kajagoogoo" for a Kajagoogoo song. */
  coverOf?: string;
  /** Null for covers (the record is another act's) and for songs nothing matched. */
  album: SongAlbum | null;
}

/** The night `concertSetlist` narrates, as data rather than prose. */
export interface SetlistSelection {
  concert: Concert;
  /** Whose set `songs` is: the headliner, or an opener when only theirs is on record. */
  performer: string;
  isOpener: boolean;
  /** Empty when no setlist is on record. Tape intros are left out. */
  songs: SelectedSong[];
  /** `songs` is only part of the set, in no known order. */
  partial?: boolean;
  /** The record the headliner was touring; null for an opener's set or no era data. */
  touring: AlbumRef | null;
}

/**
 * The same night `concertSetlist` resolves, as structure — for Ask the Archive's night card.
 *
 * Shares `resolveConcert`, `resolveSetlistEntry` and `songAlbumOf` with the prose, so the
 * card cannot name a different night, a different set or a different album than the text
 * beside it. Covers carry no album for the same reason the prose prints none: the record
 * belongs to the original act. Returns null wherever `concertSetlist` answers with a
 * question instead of a night (ambiguous artist, several shows and no date).
 */
export function setlistSelection(
  concerts: Concert[],
  setlists: SetlistsCache | null,
  args: { artist?: string; date?: string; concertId?: string },
  eras: AlbumEras | null = null,
  songAlbums: SongAlbums | null = null,
  artistsMeta: ArtistsMetadata = {},
  aliases: ArtistAliasData | null = null,
): SetlistSelection | null {
  const r = resolveConcert(concerts, args);
  if (r.kind === "message") return null;
  const c = r.concert;
  const sl = resolveSetlistEntry(setlists, c.id, c.headlinerNormalized, r.asked ?? null);
  const billing = sl.artistName ?? c.headliner;
  const songs = sl.songs
    .filter((song) => !song.tape)
    .map((song) => {
      const a = songAlbumOf(song, billing, songAlbums, artistsMeta, aliases);
      return {
        title: song.name,
        ...(song.cover?.name ? { coverOf: song.cover.name } : {}),
        // Exactly the prose's rule (`albumOf` above), so card and text agree on every row.
        album: a && !a.isCover ? a : null,
      };
    });
  return {
    concert: c,
    performer: billing,
    isOpener: sl.isOpener,
    songs,
    ...(sl.partial ? { partial: true } : {}),
    touring: sl.isOpener ? null : (eras?.concerts[c.id]?.currentAlbum ?? null),
  };
}


// ===================================================================
// 8b. get_media
// ===================================================================

export interface MediaArgs {
  artist?: string;
  venue?: string;
  date?: string;
  year?: number;
  kind?: "photo" | "clip";
  song?: string;
}

export interface MediaResults {
  text: string;
  /** The first page, best first. Empty when nothing matched or the question needs narrowing. */
  items: MediaItem[];
  total: number;
  title: string;
  /**
   * When nothing matched: the shows the question was about (the act, room, night or year), oldest
   * first, so a "no" still answers with something. Empty for a song, which names no show.
   */
  nights: Concert[];
}

/**
 * The owner's photos and clips, as links to the exact frame.
 *
 * Only public media is returned, the owner's marks lead, and every link opens that frame in its
 * gatefold rather than the gatefold alone. Identity only: the site hydrates the pixels.
 */
export function mediaResults(
  concerts: Concert[],
  media: MediaIndexFile,
  args: MediaArgs,
  venues: VenuesMetadata | null,
  aliases: AliasIndex = EMPTY_ALIAS_INDEX,
  today: string = todayISO(),
): MediaResults {
  const none = (text: string, nights: Concert[] = []): MediaResults => ({ text, items: [], total: 0, title: "", nights });
  const filter: MediaFilter = {
    ...(args.year ? { year: args.year } : {}),
    ...(args.song ? { song: args.song } : {}),
    ...(args.kind ? { kind: args.kind === "clip" ? ("video" as const) : ("image" as const) } : {}),
  };
  const labels: string[] = [];

  if (args.artist) {
    const r = resolveArtist(concerts, args.artist, aliases);
    if (r.kind === "owner") return none(ownerNotAnArtist());
    if (r.kind === "ambiguous") return none(`Which one do you mean: ${joinList(r.options)}?`);
    if (r.kind === "none") return none(`"${args.artist}" isn't in the archive.`);
    filter.slugs = r.slugs;
    labels.push(r.name);
  }
  if (args.venue) {
    const r = venues ? resolveVenue(venues, args.venue) : null;
    if (!r || r.kind !== "match") return none(`I can't place the venue "${args.venue}".`);
    filter.dates = new Set(concerts.filter((c) => c.venueNormalized === r.venue.normalizedName).map((c) => c.date));
    labels.push(r.venue.name);
  }
  if (args.date) {
    filter.dates = new Set([args.date]);
    labels.push(fullDate(args.date));
  }
  if (args.year) labels.push(String(args.year));
  if (args.song) labels.push(`“${args.song}”`);

  const headlinerOn = (date: string) => concerts.find((c) => c.date === date)?.headlinerNormalized;
  const all = selectMedia(media, filter, (a) =>
    a.artistNormalized ? canonicalSlug(aliases, a.artistNormalized) : (headlinerOn(a.date) ?? ""),
  );
  const noun = args.kind === "clip" ? "clips" : args.kind === "photo" ? "photos" : "photos or clips";
  if (!all.length) {
    const earliest = media.assets.filter((a) => a.url).map((a) => a.date).sort()[0];
    const no = `I have no ${noun} of ${labels.join(", ") || "that"} on the site.${earliest ? ` My photos start in ${earliest.slice(0, 4)}.` : ""}`;
    // The shows the question was about, so the answer can still name them. A song names no show.
    const onBill = (c: Concert) =>
      [c.headlinerNormalized, ...c.openers.map((o) => normalizeName(o.trim()))].some((s) => filter.slugs?.includes(canonicalSlug(aliases, s)));
    const nights = args.song || !(filter.slugs || filter.dates || filter.year)
      ? []
      : concerts
          .filter((c) => c.date < today)
          .filter((c) => !filter.slugs || onBill(c))
          .filter((c) => !filter.dates || filter.dates.has(c.date))
          .filter((c) => !filter.year || c.year === filter.year)
          .sort(byDate);
    if (!nights.length) return none(no);
    const listed = nights.map((c) => `- ${fullDate(c.date)}, ${c.headliner}${c.openers.length ? ` with ${joinList(c.openers)}` : ""}, ${c.venue}${standingLabel(c, today)}`);
    return none([no, `The archive has ${nights.length} ${nights.length === 1 ? "show" : "shows"} for that:`, ...listed].join("\n"), nights);
  }

  const items = all.slice(0, MEDIA_RESULT_LIMIT);
  const rows = items.map((m) => {
    const what = m.kind === "video"
      ? `clip${m.song ? ` of “${m.song}”` : ""}${m.duration ? `, ${Math.round(m.duration)} sec` : ""}`
      : "photo";
    return `- ${fullDate(m.date)}, ${m.act ?? "the room"}, ${what}: [open it](${SITE_BASE_URL}${m.deepLink})`;
  });
  const more = all.length > items.length ? ` These are the first ${items.length}.` : "";
  const out = [`I have ${all.length} on the site.${more} Each entry says its own night and act.`, ...rows].join("\n");
  const clips = all.filter((m) => m.kind === "video").length;
  const counted = [
    all.length > clips ? `${all.length - clips} ${all.length - clips === 1 ? "photo" : "photos"}` : "",
    clips ? `${clips} ${clips === 1 ? "clip" : "clips"}` : "",
  ].filter(Boolean).join(" and ");
  return { text: out, items, total: all.length, title: [counted, labels.join(", ")].filter(Boolean).join(" · "), nights: [] };
}

// ===================================================================
// 9. get_career_position (v5.4, #271)
// ===================================================================

/**
 * Where an artist stood in their arc on a given night — and what hadn't
 * happened yet.
 *
 * The forward-looking half is the point. "Violator was 20 months away" is a
 * permanent fact about June 1988 and will never stop being true. Claims about
 * the PRESENT decay ("they never made another record"), so this deliberately
 * says nothing when there is nothing ahead — see the albumsAfter guard below.
 *
 * Spec: docs/specs/future/global-discography-trajectory.md §Part 4
 */

/** Years, to one decimal, between an album release and a concert date. */
function yearsBetween(fromISO: string, toISO: string): number {
  const from = Date.parse(`${fromISO.padEnd(10, fromISO.length === 4 ? "-01-01" : "-01")}T12:00:00Z`);
  const to = Date.parse(`${toISO}T12:00:00Z`);
  return Math.abs(to - from) / 86_400_000 / 365.25;
}

function agePhrase(days: number): string {
  if (days < 45) return `${days} days old`;
  if (days < 365) return `${Math.round(days / 30.44)} months old`;
  const years = days / 365.25;
  return `${years < 10 ? years.toFixed(1) : Math.round(years)} years old`;
}

/**
 * The night get_career_position talks about, or the sentence it answers with instead.
 * Deliberately NOT resolveConcert: with no date that asks "which night?", and the spec's
 * contract here is "omit -> most recent show". Shared with Ask's era card (#593) so the card
 * is always about the night the prose is about.
 */
export function careerPositionNight(
  concerts: Concert[],
  args: { artist?: string; date?: string; concertId?: string },
  aliases: AliasIndex = EMPTY_ALIAS_INDEX,
  today: string = todayISO(),
): { concert: Concert } | { message: string } {
  if (args.concertId) {
    const concert = concerts.find((c) => c.id === args.concertId);
    return concert ? { concert } : { message: `I don't have a concert with id "${args.concertId}" in the archive.` };
  }
  if (!args.artist) {
    return { message: "Tell me which artist — and a date, if you want a particular night." };
  }
  const r = resolveArtist(concerts, args.artist, aliases);
  if (r.kind === "owner") return { message: ownerNotAnArtist() };
  if (r.kind === "none") return { message: `${args.artist.trim()} isn't in the archive.` };
  if (r.kind === "ambiguous") {
    return {
      message: [
        `I have a few artists matching "${args.artist.trim()}":`,
        ...r.options.map((o) => `- ${o}`),
        "",
        "Which one did you mean?",
      ].join("\n"),
    };
  }
  const isThem = new Set(r.slugs);
  let shows = concerts.filter((c) => isThem.has(c.headlinerNormalized)).sort(byDate);
  const seen = shows.filter((c) => isMine(c, today)).length;
  if (args.date) {
    const d = args.date.trim();
    const narrowed = shows.filter((c) => c.date === d || c.date.startsWith(d) || String(c.year) === d);
    if (narrowed.length === 0) {
      return {
        message: `I don't have a ${r.name} show on ${d} in the archive — they're in it ${shows.length} ${shows.length === 1 ? "time" : "times"}.`,
      };
    }
    shows = narrowed;
  } else if (seen > 0) {
    // With no night named, "the night I saw them" is the owner's most recent.
    shows = shows.filter((c) => isMine(c, today));
  }
  const concert = shows[shows.length - 1];
  return concert ? { concert } : { message: `${r.name} isn't in the archive as a headliner.` };
}

export function careerPosition(
  concerts: Concert[],
  eras: AlbumEras | null,
  args: { artist?: string; date?: string; concertId?: string },
  aliases: AliasIndex = EMPTY_ALIAS_INDEX,
  today: string = todayISO(),
): string {
  if (!eras) return "I don't have album-cycle data on hand right now.";

  const night = careerPositionNight(concerts, args, aliases, today);
  if ("message" in night) return night.message;
  const concert = night.concert;

  const era: ConcertEra | undefined = eras.concerts[concert.id];
  const artistEra: ArtistEra | undefined = era ? eras.artists[era.artistKey] : undefined;
  if (!era || !artistEra) {
    return `I don't have album-cycle data for ${artistLink(concert.headliner, concert.headlinerNormalized)} — their discography isn't detailed enough in my sources.`;
  }

  const lines = [
    `${artistLink(concert.headliner, concert.headlinerNormalized)} — ${venueLink(concert.venue, concert.venueNormalized)}, ${showLink(fullDate(concert.date), concert.headlinerNormalized, concert.date)}${standingLabel(concert, today)}`,
    "",
  ];
  const wasThere = isMine(concert, today);

  // --- Where they were ---
  if (era.currentAlbum && era.daysSinceRelease !== null) {
    const parts = [
      `They were touring ${era.currentAlbum.title}, ${agePhrase(era.daysSinceRelease)} by then`,
    ];
    // "first album" is unsafe when the release list hit the fetch cap.
    if (!artistEra.truncated && artistEra.debutAlbum) {
      const since = yearsBetween(artistEra.debutAlbum.releaseDate, concert.date);
      if (since >= 1) parts.push(`${Math.round(since)} years on from ${artistEra.debutAlbum.title}`);
    }
    parts.push(`with ${era.albumsBefore} studio ${era.albumsBefore === 1 ? "album" : "albums"} behind them`);
    lines.push(`${parts.join(", ")}.`);
  } else {
    lines.push(wasThere ? `I saw them before they'd released a studio album.` : `This was before they'd released a studio album.`);
  }

  // --- What hadn't happened yet ---
  //
  // Silent when albumsAfter is 0. Writing "and nothing came after" would be a
  // claim about the present, true until the day it isn't, and this text is
  // quoted into conversations that outlive it.
  if (era.albumsAfter > 0) {
    const ahead = artistEra.studioAlbums.slice(era.albumsBefore);
    const forward: string[] = [];

    if (era.definingAlbumAhead && era.definingAlbum && era.definingAlbumMonthsAway !== null) {
      const d = era.definingAlbum;
      forward.push(
        `${d.title} was still ${era.definingAlbumMonthsAway} months away — ${d.topTrackCount} of their ${d.topTrackTotal} best-known songs come from it.`,
      );
    }

    const rest = ahead.slice(0, 3).map((a) => a.title);
    if (era.albumsAfter === 1) {
      // "1 more album would follow, starting with X" reads like a list of one.
      forward.push(`One more studio album would follow${rest.length ? `: ${rest[0]}` : ""}.`);
    } else {
      forward.push(
        `${era.albumsAfter} more studio albums would follow${rest.length ? `, starting with ${joinList(rest)}` : ""}.`,
      );
    }
    lines.push("", ...forward);
  }

  const out = lines.join("\n");
  return out + linkFooter(out);
}

// ===================================================================
// 10. get_career_shape
// ===================================================================

// The archive-scale read of the same join get_career_position does one night at a time:
// "do I catch bands early or late?" Every other tool here is per-night or per-artist, so
// there was no shape a question like that could land on — album-eras.json has carried the
// aggregate since v5.4 and nothing read it.
//
// Derived from the concert entries rather than the file's own `stats` block: that block is
// typed Record<string, unknown> and can drift from the rows it summarizes. Deriving costs
// one pass over ~178 records and can't disagree with the data it came from.

/** Months as a phrase — small gaps stay in months, long ones read better in years. */
function monthsAwayPhrase(months: number): string {
  if (months < 24) return `${months} months`;
  const years = Math.round((months / 12) * 10) / 10;
  return `${years} years`;
}

export interface CareerShapeData {
  placed: number;
  medianMonths: number;
  buckets: Record<CycleBucket, number>;
  debut: number;
  /** Every night the defining record was still ahead. */
  aheadCount: number;
  /** Those nights in quoting order: well-evidenced first, then the longest wait. */
  quotable: ConcertEra[];
  multiEra: ArtistEra[];
}

/**
 * The aggregate get_career_shape narrates, as data. Shared with Ask's shape card (#593) so
 * the covers on the card are the nights the prose quotes, in the same order.
 */
/** The ids of the owner's nights: what `careerShapeData` should count. */
export function mineIds(concerts: readonly Concert[], today: string = todayISO()): Set<string> {
  return new Set(concerts.filter((c) => isMine(c, today)).map((c) => c.id));
}

export function careerShapeData(eras: AlbumEras, only: ReadonlySet<string> | null = null): CareerShapeData | null {
  // `only`: the concert ids to count. The era file covers every row in the archive.
  const entries = Object.values(eras.concerts).filter((e) => !only || only.has(e.concertId));
  const placed = entries.filter(
    (e): e is ConcertEra & { cycleBucket: CycleBucket; daysSinceRelease: number } =>
      e.cycleBucket !== null && e.daysSinceRelease !== null,
  );
  if (placed.length === 0) return null;

  const days = placed.map((e) => e.daysSinceRelease).sort((a, b) => a - b);
  const medianDays = days[Math.floor(days.length / 2)];
  const medianMonths = Math.round(medianDays / 30.44);

  const buckets = placed.reduce<Record<CycleBucket, number>>(
    (acc, e) => {
      acc[e.cycleBucket]++;
      return acc;
    },
    { fresh: 0, current: 0, mature: 0, deep: 0, catalog: 0 },
  );

  // The best thing in this data: nights where the album that would define the artist did
  // not exist yet.
  const ahead = entries.filter(
    (e) => e.definingAlbumAhead && e.definingAlbum && e.definingAlbumMonthsAway !== null,
  );
  // Which ones to quote is not the same question as how many there are. Ranking by gap
  // alone puts the weakest claims first: the longest gap in the archive (17 years) rests
  // on a "defining album" backed by 2 of 5 top tracks, which is likelier an artifact of
  // the top-tracks source than a story. So examples must clear an evidence bar first,
  // and only then does the longest wait win. The count stays honest at all of them.
  const wellEvidenced = ahead.filter((e) => {
    const d = e.definingAlbum!;
    return d.topTrackTotal > 0 && d.topTrackCount / d.topTrackTotal >= 0.6;
  });
  const quotable = (wellEvidenced.length ? wellEvidenced : ahead)
    .slice()
    .sort((a, b) => (b.definingAlbumMonthsAway ?? 0) - (a.definingAlbumMonthsAway ?? 0));

  // erasSeen is per-album, so >1 means the same act caught in genuinely different chapters.
  // With `only`, an era counts when one of its dates is a night being counted.
  const dates = only ? new Set(entries.map((e) => e.date)) : null;
  const multiEra = Object.values(eras.artists)
    .map((a) => (dates ? { ...a, erasSeen: (a.erasSeen ?? []).filter((s) => s.dates.some((d) => dates.has(d))) } : a))
    .filter((a) => (a.erasSeen?.length ?? 0) > 1)
    .sort((a, b) => b.erasSeen.length - a.erasSeen.length);

  return {
    placed: placed.length,
    medianMonths,
    buckets,
    debut: entries.filter((e) => e.isDebutEra).length,
    aheadCount: ahead.length,
    quotable,
    multiEra,
  };
}

export function careerShape(concerts: Concert[], eras: AlbumEras | null, today: string = todayISO()): string {
  if (!eras) return "I don't have album-cycle data on hand right now.";

  concerts = concerts.filter((c) => isMine(c, today));
  const shape = careerShapeData(eras, mineIds(concerts, today));
  if (!shape) {
    return "I don't have enough album-cycle data yet to see a shape in it.";
  }
  const { medianMonths, buckets } = shape;

  const lines = [
    `I can place ${shape.placed} of my ${concerts.length} nights inside the artist's own catalogue — where they stood, in their own arc, the evening I was in the room.`,
    "",
    `The median night lands about ${medianMonths} months after the record that was current that evening.`,
    `${buckets.fresh} inside an album's first three months, ${buckets.current} within its first year, ${buckets.mature} one to three years on, ${buckets.deep} three to ten years deep, and ${buckets.catalog} deeper than ten.`,
  ];

  const debut = shape.debut;
  if (debut > 0) {
    lines.push(`${debut} of them were somebody's first record.`);
  }

  if (shape.aheadCount > 0) {
    const examples = shape.quotable.slice(0, 3).map((e) => {
      const name = eras.artists[e.artistKey]?.displayName ?? e.artistKey;
      const year = e.date.slice(0, 4);
      return `${artistLink(name, e.artistKey)} in ${year}, ${monthsAwayPhrase(e.definingAlbumMonthsAway!)} before ${e.definingAlbum!.title}`;
    });
    lines.push(
      "",
      `${shape.aheadCount} ${shape.aheadCount === 1 ? "night" : "nights"} I watched a band before the record they'd be remembered for existed — ${joinList(examples)}.`,
    );
  }

  const multiEra = shape.multiEra;
  if (multiEra.length > 0) {
    const deepest = multiEra[0];
    lines.push(
      "",
      `And ${multiEra.length} ${multiEra.length === 1 ? "artist" : "artists"} I've caught in more than one era — ${artistLink(deepest.displayName, deepest.artistKey)} across ${deepest.erasSeen.length} different records, which is as close as this archive gets to watching someone grow up.`,
    );
  }

  const out = lines.join("\n");
  return out + linkFooter(out);
}

// ===================================================================
// 8. get_archive_top_songs
// ===================================================================

// Build-time aggregation of song frequency across the setlists on record. Coverage is
// partial, so the narration leads with the caveat — these counts describe the shows I
// actually have setlists for, not the whole archive.
export function archiveTopSongs(data: MostPlayedSongs | null, limit = 10): string {
  if (!data || data.songs.length === 0) {
    return "I don't have enough setlists on record yet to say which songs come up most.";
  }
  const { concertsWithSetlist, totalConcerts } = data.coverage;
  const top = data.songs.slice(0, Math.min(Math.max(limit, 1), 25));

  const lines = [
    `Across the ${concertsWithSetlist} of ${totalConcerts} shows I have setlists for, these are the songs I've heard most:`,
    "",
  ];
  top.forEach((s, i) => {
    const who =
      s.artists.length === 1
        ? artistLink(s.artists[0], normalizeName(s.artists[0]))
        : `across ${s.artists.length} artists`;
    lines.push(`${i + 1}. ${s.name} — ${s.count} times (${who})`);
  });
  lines.push(
    "",
    `That's only the ${concertsWithSetlist} shows with a setlist on record, so it leans toward the artists I've seen most.`,
  );

  const out = lines.join("\n");
  return out + linkFooter(out);
}

// ===================================================================
// Registration — the I/O seam
// ===================================================================

// Appended to the list tools: the model paraphrases prose and drops inline links, so the
// durable contract is the footer block — tell it explicitly to keep that block.
const LINK_NOTE =
  ' Each result ends with an "Open on the site" line of links — always include it, exactly as given, at the end of your reply so people can click through to the artists and venues.';

// Tool descriptions read as the archive offering them (spec §"The 6 Tools").
const DESC = {
  archive: `The front door. A sense of the collection's shape — four decades, the artists and venues that keep coming back, the rhythm of a concert life. Also says whose archive this is: ${OWNER_NAME}'s. It counts the shows he was at, and says how many in it were his wife's without him.`,
  search: "Search memory by name, by place, by year." + LINK_NOTE,
  artist:
    "Everything I remember about an artist — every show, every venue, every year. " +
    `This is the tool for "how many times has ${OWNER_FIRST_NAME} seen X?" — pass X, the artist. ` +
    `${OWNER_FIRST_NAME} is the archive's owner, not a performer. The count is the shows he was at; a show that was his wife's without him is listed separately and labelled.` +
    LINK_NOTE,
  venue: "The rooms I've kept returning to — every show at a single venue, in order." + LINK_NOTE,
  onThisDay: "Concerts that share a date — across all the years, whatever's happened on this day." + LINK_NOTE,
  surprise: "I'll pick one. A random concert, and why it's worth remembering." + LINK_NOTE,
  setlist: "The songs from a specific night — give me an artist (and a date if you have one) or a concert id, and I'll tell you what they played, if I have it on record." + LINK_NOTE,
  media:
    "My own photos and video clips, by artist, venue, date, year or song. Each result links to that exact frame on the site. Most shows have none, and nothing predates 2011." + LINK_NOTE,
  career:
    "Where an artist stood in their career the night I saw them — the record they were touring, and what hadn't happened yet." +
    LINK_NOTE,
  careerShape:
    "The same question asked of the whole archive: do I catch bands early or late? Where my nights fall across four decades of album cycles, and the ones where the record they'd be remembered for hadn't been made yet." +
    LINK_NOTE,
  topSongs: "The songs I've heard most across every setlist on record — counted honestly from the shows I have setlists for, not the whole archive." + LINK_NOTE,
  query: "When none of my other tools fit, ask me anything about the shows and I'll reason over the whole archive. I count these by hand, so I'll hedge when I'm unsure.",
};

// ---------- query: runtime LLM escape hatch ----------
// Addendum 2026-05-17 §"Decision: runtime `query` escape hatch". Sonnet 5 at $2/$10 per MTok;
// was Haiku 4.5 at $1/$5 (verified 2026-06-16). Raw fetch — the Anthropic SDK is overkill in a
// Worker for a single Messages call. concerts.json only (~50K tokens); the other files
// bloat context without helping freeform questions.

// Thinking OFF — Sonnet 5 thinks by default and would spend the 1024-token budget on it.
const ANTHROPIC_MODEL = "claude-sonnet-5";

interface QueryResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * The album-cycle join, compressed enough to ride along with every freeform question.
 *
 * `query` used to receive concerts.json and nothing else, so the one tool meant for
 * questions the others can't answer was blind to the archive's most distinctive data —
 * and a question like "which bands did I catch before they broke?" was either refused or,
 * worse, answered from the model's own memory of release dates.
 *
 * Shipping album-eras.json whole was never an option: ~154K tokens, over four times the
 * entire current context. This projection is ~4.1K (+11.5% on the concerts payload), which
 * is what made the decision easy — see docs/specs/implemented/global-query-era-context.md for
 * the measurement and the options weighed against it.
 *
 * Tuples, not objects: the keys would cost more than the values. Field order is documented
 * for the model in prompts/query.md and must change in both places or neither.
 */
export type EraProjection = Record<
  string,
  [
    artistKey: string,
    cycleBucket: CycleBucket | null,
    currentAlbum: string | null,
    daysSinceRelease: number | null,
    definingAlbum: string | null,
    definingAlbumAhead: 0 | 1,
    definingAlbumMonthsAway: number | null,
  ]
>;

/**
 * The concert list as `query` sends it to the model.
 *
 * `attendedBy` (who went, from the sheet) is sent: prompts/query.md tells the
 * model to count only "me" and "both" as the owner's. It costs about 1,000
 * tokens a call, which is why QUERY_DAILY_TOKEN_CAP was raised (#762).
 */
export function queryConcertsJson(concerts: readonly object[]): string {
  return JSON.stringify(concerts);
}

export function projectEras(eras: AlbumEras | null): EraProjection | null {
  if (!eras) return null;
  const out: EraProjection = {};
  for (const [id, e] of Object.entries(eras.concerts)) {
    out[id] = [
      e.artistKey,
      e.cycleBucket,
      e.currentAlbum?.title ?? null,
      e.daysSinceRelease,
      e.definingAlbum?.title ?? null,
      e.definingAlbumAhead ? 1 : 0,
      e.definingAlbumMonthsAway,
    ];
  }
  return out;
}

async function runQuery(
  env: Env,
  question: string,
  concertsJson: string,
  eraProjection: EraProjection | null,
  today: string = todayISO(),
): Promise<QueryResult | null> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY ?? "",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 1024,
      thinking: { type: "disabled" },
      system: QUERY_PROMPT,
      messages: [
        {
          role: "user",
          // The era block is omitted entirely when the file is unreadable rather than sent
          // empty — an empty map reads as "no album data exists for these shows", which is a
          // different and false claim. Absent, the prompt's era section simply has nothing
          // to describe and the model answers from concerts.json as it always did.
          content: eraProjection
            ? `Here is my full concert archive as JSON (concerts.json):\n\n${concertsJson}\n\nAnd here is where each of those shows sat in the artist's album cycle, keyed by concert id (album-eras.json, projected — field order is in your instructions):\n\n${JSON.stringify(eraProjection)}\n\nToday is ${today}.\n\nQuestion: ${question}`
            : `Here is my full concert archive as JSON (concerts.json):\n\n${concertsJson}\n\nToday is ${today}.\n\nQuestion: ${question}`,
        },
      ],
    }),
  });

  if (!res.ok) {
    console.error(`Anthropic query failed ${res.status}`);
    return null;
  }

  const data = (await res.json()) as {
    content?: { type: string; text?: string }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = data.content
    ?.filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("")
    .trim();
  if (!text) return null;

  return {
    text,
    inputTokens: data.usage?.input_tokens ?? 0,
    outputTokens: data.usage?.output_tokens ?? 0,
  };
}

export function registerTools(server: McpServer, env: Env): void {
  server.registerTool(
    "get_archive_info",
    { title: "Archive overview", description: DESC.archive, inputSchema: {} },
    instrument(env, "get_archive_info", async () => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      const [facts, aliasData] = await Promise.all([
        getFacts(env, bgCtx),
        getArtistAliases(env, bgCtx),
      ]);
      return textResult(archiveInfo(data.concerts, facts, buildAliasIndex(aliasData)));
    }),
  );

  server.registerTool(
    "search_concerts",
    {
      title: "Search concerts",
      description: DESC.search,
      inputSchema: {
        artist: z.string().optional(),
        year: z.number().int().optional(),
        month: z.number().int().min(1).max(12).optional(),
        decade: z.enum(["1980s", "1990s", "2000s", "2010s", "2020s"]).optional(),
        city: z.string().optional().describe("A city, or a state or country as the archive spells it: 'Glasgow', 'California', 'UK'."),
        abroad: z.boolean().optional().describe("true for shows outside the United States, false for shows inside it."),
        genre: z.string().optional(),
        limit: z.number().int().min(1).max(25).optional(),
        cycleBucket: z
          .enum(["fresh", "current", "mature", "deep", "catalog"])
          .optional()
          .describe(
            "Where the show sat in the artist's album cycle: fresh (<90 days after a new record), current (<1yr), mature (1-3yr), deep (3-10yr), catalog (10yr+).",
          ),
      },
    },
    instrument(env, "search_concerts", async (args) => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      // Only pay for the era file when the filter is actually in play.
      const eras = (args as SearchParams).cycleBucket ? await getAlbumEras(env, bgCtx) : null;
      const { text, matches } = searchConcerts(data.concerts, args as SearchParams, eras);
      if (!matches.length) return textResult(text);
      const media = await getMediaIndex(env, bgCtx);
      return textResult(withMediaNote(text, nightsMediaNote(media, matches.map((c) => c.date))));
    }),
  );

  server.registerTool(
    "get_artist_history",
    {
      title: "Artist history",
      description: DESC.artist,
      inputSchema: { artist: z.string() },
    },
    instrument(env, "get_artist_history", async (args) => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      const query = String(args.artist ?? "");
      const [meta, tracks, aliasData, eras, media] = await Promise.all([
        getArtistsMetadata(env, bgCtx),
        getArtistsTopTracks(env, bgCtx),
        getArtistAliases(env, bgCtx),
        getAlbumEras(env, bgCtx),
        getMediaIndex(env, bgCtx),
      ]);
      const aliases = buildAliasIndex(aliasData);
      const r = resolveArtist(data.concerts, query, aliases);
      const narration =
        r.kind === "match" ? await getNarration("artists", r.slug, env, bgCtx) : null;
      const text = artistHistory(data.concerts, query, meta ?? {}, tracks ?? {}, narration, aliases, eras);
      return textResult(
        r.kind === "match" ? withMediaNote(text, artistMediaNote(media, r.name, r.slugs)) : text,
      );
    }),
  );

  server.registerTool(
    "get_venue_history",
    {
      title: "Venue history",
      description: DESC.venue,
      inputSchema: { venue: z.string() },
    },
    instrument(env, "get_venue_history", async (args) => {
      const [data, venues, media] = await Promise.all([
        getConcerts(env, bgCtx),
        getVenuesMetadata(env, bgCtx),
        getMediaIndex(env, bgCtx),
      ]);
      if (!data || !venues) return dataUnavailableResult();
      const query = String(args.venue ?? "");
      const r = resolveVenue(venues, query);
      const narration =
        r.kind === "match" ? await getNarration("venues", r.venue.normalizedName, env, bgCtx) : null;
      const text = venueHistory(venues, data.concerts, query, narration);
      if (r.kind !== "match") return textResult(text);
      const nights = data.concerts.filter((c) => c.venueNormalized === r.venue.normalizedName);
      return textResult(withMediaNote(text, nightsMediaNote(media, nights.map((c) => c.date))));
    }),
  );

  server.registerTool(
    "on_this_day",
    {
      title: "On this day",
      description: DESC.onThisDay,
      inputSchema: {
        month: z.number().int().min(1).max(12).optional(),
        day: z.number().int().min(1).max(31).optional(),
      },
    },
    instrument(env, "on_this_day", async (args) => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      // Same cached loader surprise_me and get_concert_setlist already use, so
      // linking the nights that have setlists costs no extra fetch (#200).
      const [setlists, media] = await Promise.all([
        getSetlistsCache(env, bgCtx),
        getMediaIndex(env, bgCtx),
      ]);
      const now = new Date();
      const month = (args.month as number | undefined) ?? now.getUTCMonth() + 1;
      const day = (args.day as number | undefined) ?? now.getUTCDate();
      const { text, matches } = onThisDay(data.concerts, month, day, setlists);
      if (!matches.length) return textResult(text);
      return textResult(withMediaNote(text, nightsMediaNote(media, matches.map((c) => c.date))));
    }),
  );

  server.registerTool(
    "surprise_me",
    { title: "Surprise me", description: DESC.surprise, inputSchema: {} },
    instrument(env, "surprise_me", async () => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      const [setlists, meta, tracks, media] = await Promise.all([
        getSetlistsCache(env, bgCtx),
        getArtistsMetadata(env, bgCtx),
        getArtistsTopTracks(env, bgCtx),
        getMediaIndex(env, bgCtx),
      ]);
      const pick = (n: number) => Math.floor(Math.random() * n);
      const r = surpriseMe(data.concerts, pick, setlists, meta ?? {}, tracks ?? {});
      return textResult(withMediaNote(r.text, nightMediaNote(media, r.concert.date)));
    }),
  );

  server.registerTool(
    "get_concert_setlist",
    {
      title: "Concert setlist",
      description: DESC.setlist,
      inputSchema: {
        artist: z.string().optional(),
        date: z.string().optional(),
        concertId: z.string().optional(),
      },
    },
    instrument(env, "get_concert_setlist", async (args) => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      const [setlists, tracks, eras, songAlbums, meta, aliases, media] = await Promise.all([
        getSetlistsCache(env, bgCtx),
        getArtistsTopTracks(env, bgCtx),
        getAlbumEras(env, bgCtx),
        getSongAlbums(env, bgCtx),
        getArtistsMetadata(env, bgCtx),
        getArtistAliases(env, bgCtx),
        getMediaIndex(env, bgCtx),
      ]);
      const asked = args as { artist?: string; date?: string; concertId?: string };
      const text = concertSetlist(data.concerts, setlists, asked, tracks ?? {}, eras, songAlbums, meta ?? {}, aliases);
      // Same resolver as the prose, so the note is about the night the text names.
      const sel = setlistSelection(data.concerts, setlists, asked, eras, songAlbums, meta ?? {}, aliases);
      return textResult(sel ? withMediaNote(text, nightMediaNote(media, sel.concert.date)) : text);
    }),
  );

  server.registerTool(
    "get_media",
    {
      title: "Photos and clips",
      description: DESC.media,
      inputSchema: {
        artist: z.string().optional(),
        venue: z.string().optional(),
        date: z.string().optional().describe("One night, YYYY-MM-DD."),
        year: z.number().int().optional(),
        kind: z.enum(["photo", "clip"]).optional(),
        song: z.string().optional().describe("A song a clip shows."),
      },
    },
    instrument(env, "get_media", async (args) => {
      const [data, media, venues, aliasData] = await Promise.all([
        getConcerts(env, bgCtx),
        getMediaIndex(env, bgCtx),
        getVenuesMetadata(env, bgCtx),
        getArtistAliases(env, bgCtx),
      ]);
      if (!data || !media) return dataUnavailableResult();
      return textResult(
        mediaResults(data.concerts, media, args as MediaArgs, venues, buildAliasIndex(aliasData)).text,
      );
    }),
  );

  server.registerTool(
    "get_career_position",
    {
      title: "Career position",
      description: DESC.career,
      inputSchema: {
        artist: z.string().optional(),
        date: z.string().optional().describe("YYYY-MM-DD, YYYY-MM or YYYY. Omit for their most recent show."),
        concertId: z.string().optional(),
      },
    },
    instrument(env, "get_career_position", async (args) => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      const [eras, aliasData] = await Promise.all([
        getAlbumEras(env, bgCtx),
        getArtistAliases(env, bgCtx),
      ]);
      return textResult(
        careerPosition(
          data.concerts,
          eras,
          args as { artist?: string; date?: string; concertId?: string },
          buildAliasIndex(aliasData),
        ),
      );
    }),
  );

  server.registerTool(
    "get_career_shape",
    { title: "Career shape", description: DESC.careerShape, inputSchema: {} },
    instrument(env, "get_career_shape", async () => {
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();
      const eras = await getAlbumEras(env, bgCtx);
      return textResult(careerShape(data.concerts, eras));
    }),
  );

  server.registerTool(
    "get_archive_top_songs",
    {
      title: "Most-played songs",
      description: DESC.topSongs,
      inputSchema: { limit: z.number().int().min(1).max(25).optional() },
    },
    instrument(env, "get_archive_top_songs", async (args) => {
      const songs = await getMostPlayedSongs(env, bgCtx);
      if (!songs) return dataUnavailableResult();
      return textResult(archiveTopSongs(songs, args.limit as number | undefined));
    }),
  );

  server.registerTool(
    "query",
    {
      title: "Ask the archive anything",
      description: DESC.query,
      inputSchema: { question: z.string() },
    },
    instrument(env, "query", async (args) => {
      if (!env.ANTHROPIC_API_KEY) {
        return textResult(
          "Freeform questions aren't available right now — try one of my other tools.",
          true,
        );
      }
      // Pre-flight: refuse without spending if today's budget is gone (spec §Enforcement).
      const usage = await readQueryUsage(env);
      if (isQueryUsageOverCap(usage)) {
        return textResult(
          "Today's query budget is spent — try one of my deterministic tools, or come back tomorrow.",
        );
      }
      const data = await getConcerts(env, bgCtx);
      if (!data) return dataUnavailableResult();

      // Era data stays LAZY: `query` is capped in the single digits per day, so a cold
      // fetch on this path is cheap, and promoting it to LOAD would make every other
      // tool pay for it. A miss degrades to the pre-v5.4 payload rather than failing.
      const eras = await getAlbumEras(env, bgCtx);

      const result = await runQuery(
        env,
        String(args.question ?? ""),
        queryConcertsJson(data.concerts),
        projectEras(eras),
      );
      if (!result) {
        return textResult(
          "I couldn't work that one out just now — try again, or use one of my deterministic tools.",
          true,
        );
      }
      // Post-flight: record real token usage so the cap reflects what was actually spent.
      recordQueryUsage(env, bgCtx, usage, {
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
      });
      return textResult(result.text);
    }),
  );
}
