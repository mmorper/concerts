// The tool layer for the agent loop. Reuses the MCP server's PURE narration fns + data
// layer verbatim (workers/mcp-server/src/{tools,data}.ts) — numbers come from these
// deterministic fns, the model only writes connective prose, so the archive's voice can't
// invent a stat (spec §"Tool-grounded truth"). The single-shot `query` tool is deliberately
// NOT exposed: the loop replaces it.
//
// v1 returns each tool's existing markdown string as the tool_result. The structured exhibit
// schema (photo/chips/map atoms) is #140 and will layer on top of these same fns.

import {
  archiveInfo,
  searchConcerts,
  artistHistory,
  resolveArtist,
  venueHistory,
  resolveVenue,
  onThisDay,
  surpriseMe,
  concertSetlist,
  archiveTopSongs,
  mediaResults,
  careerPosition,
  careerShape,
  setlistSelection,
  careerPositionNight,
  tallyActs,
  type SetlistSelection,
} from "../../mcp-server/src/tools.js";
import { eraExhibit, shapeExhibit, songsExhibit } from "./career-cards.js";
import { buildAliasIndex } from "../../mcp-server/src/aliases.js";
import {
  getConcerts,
  getFacts,
  getArtistsMetadata,
  getArtistsTopTracks,
  getVenuesMetadata,
  getSetlistsCache,
  getMostPlayedSongs,
  getNarration,
  getAlbumEras,
  getArtistAliases,
  getSongAlbums,
  getMediaIndex,
} from "../../mcp-server/src/data.js";
import {
  artistMediaNote,
  nightMediaNote,
  nightsMediaNote,
  withMediaNote,
} from "../../mcp-server/src/media.js";
import { albumInfo, albumExhibit } from "./album-info.js";
import { OWNER_FIRST_NAME } from "../../mcp-server/src/owner.js";
import { isMine, todayISO } from "../../mcp-server/src/attendance.js";
import type { Env } from "./types.js";
import type { ChipData } from "./chips.js";
import type { AlbumIdentity, Exhibit, EntityRef } from "./exhibits.js";
import { artistDeepLink, venueDeepLink } from "./exhibits.js";

// The reused data fns are typed against the MCP worker's Env; they only ever read
// DATA_BASE_URL. One cast at this seam (see types.ts §DataEnv note).
type ReusedEnv = Parameters<typeof getConcerts>[0];
const asReused = (env: Env): ReusedEnv => env as unknown as ReusedEnv;

// Tool callbacks run with no per-request ExecutionContext; the data layer only uses
// ctx.waitUntil to defer a cache write, so a fire-and-forget shim is sufficient (mirrors
// the MCP worker's bgCtx).
const bgCtx = {
  waitUntil: (p: Promise<unknown>) => void Promise.resolve(p).catch(() => {}),
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

const DATA_UNAVAILABLE = "My archive data is temporarily unavailable. Try again in a moment.";

// Anthropic tool definitions (JSON Schema). Descriptions are the archive offering each tool,
// matching the MCP server's voice.
export const TOOL_DEFS = [
  {
    name: "get_archive_info",
    description:
      "The front door. A sense of the collection's shape — four decades, the artists and venues that keep coming back, the rhythm of a concert life.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "search_concerts",
    description: "Search memory by name, by place, by year.",
    input_schema: {
      type: "object",
      properties: {
        artist: { type: "string" },
        year: { type: "integer" },
        month: { type: "integer", minimum: 1, maximum: 12, description: "Calendar month across all years, e.g. 6 for every June show." },
        decade: { type: "string", enum: ["1980s", "1990s", "2000s", "2010s", "2020s"] },
        city: { type: "string", description: "A city, or a state or country as the archive spells it: 'Glasgow', 'California', 'UK'." },
        abroad: { type: "boolean", description: "true for shows outside the United States, false for shows inside it." },
        genre: { type: "string" },
        cycleBucket: {
          type: "string",
          enum: ["fresh", "current", "mature", "deep", "catalog"],
          description:
            "Where the show sat in the artist's album cycle: fresh (<3 months after the record), current (<1 year), mature (1-3 years), deep (3-10 years), catalog (10+).",
        },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_artist_history",
    description:
      "Everything I remember about an artist — every show, every venue, every year. " +
      `This is the tool for "how many times has ${OWNER_FIRST_NAME} seen X?" — pass X, the artist. ` +
      `${OWNER_FIRST_NAME} is my owner, not a performer. The count is the shows he was at; a show that was his wife's without him is listed separately and labelled.`,
    input_schema: {
      type: "object",
      properties: { artist: { type: "string" } },
      required: ["artist"],
      additionalProperties: false,
    },
  },
  {
    name: "get_venue_history",
    description: "The rooms I've kept returning to — every show at a single venue, in order.",
    input_schema: {
      type: "object",
      properties: { venue: { type: "string" } },
      required: ["venue"],
      additionalProperties: false,
    },
  },
  {
    name: "on_this_day",
    description:
      "Concerts that share a date — across all the years, whatever's happened on this day. Omit month/day for today.",
    input_schema: {
      type: "object",
      properties: {
        month: { type: "integer", minimum: 1, maximum: 12 },
        day: { type: "integer", minimum: 1, maximum: 31 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "surprise_me",
    description: "I'll pick one. A random concert, and why it's worth remembering.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_concert_setlist",
    description:
      "The songs from a specific night — give me an artist (and a date if you have one) or a concert id, and I'll tell you what they played, if I have it on record.",
    input_schema: {
      type: "object",
      properties: {
        artist: { type: "string" },
        date: { type: "string" },
        concertId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_media",
    description:
      "My own photos and video clips. Use for any question asking to see, or asking whether I have, photos or video: by artist, venue, date, year or song. Each result names its own night and act. Most shows have none, and nothing predates 2011.",
    input_schema: {
      type: "object",
      properties: {
        artist: { type: "string" },
        venue: { type: "string" },
        date: { type: "string", description: "One night, YYYY-MM-DD." },
        year: { type: "integer" },
        kind: { type: "string", enum: ["photo", "clip"] },
        song: { type: "string", description: "A song a clip shows." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_archive_top_songs",
    description:
      "The songs I've heard most across every setlist on record — counted honestly from the shows I have setlists for, not the whole archive.",
    input_schema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 25 } },
      additionalProperties: false,
    },
  },
  {
    name: "get_recent_shows",
    description:
      "The most recent shows I've actually been to — the last few that have ALREADY happened, newest first. Use for 'who did I see last', 'my last three shows', 'most recent concerts I've been to'. Never answer those from the upcoming-shows list.",
    input_schema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 25, description: "How many recent shows (default 5)." } },
      additionalProperties: false,
    },
  },
  // v5.4's album-cycle join (#271) shipped on the MCP server and never reached this
  // surface, so the scene couldn't answer a question the connector could. Same pure
  // functions, same data layer — this is the missing wiring, not new behaviour.
  {
    name: "get_career_position",
    description:
      "Where an artist stood in their own career the night I saw them — the record they were touring, how far in they were, and what hadn't happened yet. Omit the date for their most recent show.",
    input_schema: {
      type: "object",
      properties: {
        artist: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD, YYYY-MM or YYYY. Omit for their most recent show." },
        concertId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  // #317 — song→album and the studio spine reached the connector in v5.4/v6.0 and never
  // this surface. A lookup tool, not a bundled digest: the files are 346 KB + 576 KB.
  {
    name: "get_album_info",
    description:
      "The records behind the songs. Which album a song I heard live came from; an artist's studio albums and which of them my setlists drew on; or whether they played anything off a given album. Give a song, an album, an artist, or a combination.",
    input_schema: {
      type: "object",
      properties: {
        song: { type: "string", description: "A song title, e.g. \"Story of My Life\"." },
        artist: { type: "string" },
        album: { type: "string", description: "An album title, e.g. \"Nebraska\"." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_career_shape",
    description:
      "The same question across the whole archive: do I catch bands early or late? Where my nights fall across four decades of album cycles — and the ones where the record they'd be remembered for hadn't been made yet.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
] as const;

export const TOOL_NAMES = TOOL_DEFS.map((t) => t.name);

type Input = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));
const num = (v: unknown): number | undefined =>
  typeof v === "number" ? v : v == null ? undefined : Number(v);

// A tool result: the markdown the model reads (grounding) + an OPTIONAL structured exhibit
// descriptor the frontend renders (#140). Most numbers/atoms are hydrated client-side from the
// SPA's local data, so the descriptor carries only identity + selection (see exhibits.ts).
export interface ToolResult {
  text: string;
  exhibit?: Exhibit;
}

// Build an EntityRef for an artist, resolving the display name to its data-layer slug. Returns
// null if the name doesn't resolve to a single artist (so disambiguation candidates stay clean).
function artistRef(concerts: Parameters<typeof resolveArtist>[0], name: string): EntityRef | null {
  const r = resolveArtist(concerts, name);
  if (r.kind !== "match") return null;
  return { entity: "artist", slug: r.slug, name: r.name, deepLink: artistDeepLink(r.slug) };
}

// The artist card, for tools whose answer is about one act. Undefined when the name
// doesn't resolve to exactly one artist — an ambiguous card is worse than none.
function artistExhibit(
  concerts: Parameters<typeof resolveArtist>[0],
  name: string,
): Exhibit | undefined {
  const ref = artistRef(concerts, name);
  // Fields listed rather than spread: EntityRef.entity is the artist|venue union, and
  // ArtistExhibit needs the literal "artist".
  return ref
    ? { kind: "artist", entity: "artist", slug: ref.slug, name: ref.name, deepLink: ref.deepLink }
    : undefined;
}

function venueRef(venues: Parameters<typeof resolveVenue>[0], name: string): EntityRef | null {
  const r = resolveVenue(venues, name);
  if (r.kind !== "match") return null;
  const v = r.venue;
  return { entity: "venue", slug: v.normalizedName, name: v.name, deepLink: venueDeepLink(v.normalizedName) };
}

// The upcoming shows (dated today or later, the same line attendance.ts draws). Haiku can't reliably compare dates
// (it treats same-month shows as "upcoming"), so instead of asking it to do the math we hand it
// the short, explicit list of future shows and tell it everything else is past. Deterministic.
export async function getUpcomingShows(env: Env, today: string): Promise<string[]> {
  const data = await getConcerts(asReused(env), bgCtx);
  if (!data) return [];
  return data.concerts
    .filter((c) => c.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((c) => `${c.headliner} at ${c.venue} (${c.date})`);
}

// Haiku can't reliably judge past-vs-upcoming from dates, so we hand it the verdict inline in the
// tool result (right next to the dates it's reading) — far more reliable than asking it to infer.
function timingNote(shows: { date: string }[], today: string): string {
  const upcoming = shows.filter((c) => c.date >= today);
  if (!upcoming.length) return "\n\n(Timing — authoritative, do not re-judge: every show above has ALREADY HAPPENED.)";
  return `\n\n(Timing — authoritative, do not re-judge: of the shows above, only ${upcoming
    .map((c) => c.date)
    .join(", ")} ${upcoming.length === 1 ? "is" : "are"} still UPCOMING; every other show has ALREADY HAPPENED.)`;
}

// A concert carries its own slugs, so a list row needs no resolver — just shape it.
type ConcertLike = {
  id: string;
  date: string;
  headliner: string;
  headlinerNormalized: string;
  venue: string;
  venueNormalized: string;
};
function concertRow(c: ConcertLike) {
  return {
    concertId: c.id,
    date: c.date,
    artist: { entity: "artist" as const, slug: c.headlinerNormalized, name: c.headliner, deepLink: artistDeepLink(c.headlinerNormalized) },
    venue: { entity: "venue" as const, slug: c.venueNormalized, name: c.venue, deepLink: venueDeepLink(c.venueNormalized) },
  };
}

// Song attributions name the record `albumTitle`; studio-spine refs name it `title`.
type AlbumLike = { mbid: string; releaseDate: string; coverAvailable: boolean } & ({ title: string } | { albumTitle: string });
const albumId = (a: AlbumLike | null): AlbumIdentity | null =>
  a
    ? { mbid: a.mbid, title: "albumTitle" in a ? a.albumTitle : a.title, releaseDate: a.releaseDate, coverAvailable: a.coverAvailable }
    : null;

/** A media question with no media: the shows it was about, as a list under the plain no. */
export function noMediaExhibit(nights: ConcertLike[]): Exhibit | undefined {
  if (!nights.length) return undefined;
  return {
    kind: "list",
    title: `No photos or clips · ${nights.length} ${nights.length === 1 ? "show" : "shows"}`,
    rows: nights.map(concertRow),
  };
}

/** How many acts the seen-most ranking shows: the five the prose names. */
export const RANKED_ACTS = 5;

/**
 * The collection overall → the acts I've seen most, from the tally the prose reads, over the shows
 * that have happened. Photos and portraits hydrate client-side from each slug.
 */
export function actsExhibit(concerts: Parameters<typeof tallyActs>[0], aliases: Parameters<typeof tallyActs>[1], today: string): Exhibit | undefined {
  const acts = tallyActs(
    // "The artists I've seen most" is about the owner's nights only.
    concerts.filter((c) => isMine(c, today)),
    aliases,
  ).slice(0, RANKED_ACTS);
  if (!acts.length) return undefined;
  return {
    kind: "acts",
    acts: acts.map((a) => ({
      artist: { entity: "artist", slug: a.slug, name: a.name, deepLink: artistDeepLink(a.slug) },
      count: a.count,
      headlined: a.headlined,
      firstYear: a.firstYear,
      lastYear: a.lastYear,
    })),
  };
}

/** A resolved night → the night card. Lineup and photos hydrate client-side from concertId. */
export function showExhibit(sel: SetlistSelection): Exhibit {
  const c = sel.concert;
  return {
    kind: "show",
    concertId: c.id,
    date: c.date,
    headliner: { entity: "artist", slug: c.headlinerNormalized, name: c.headliner, deepLink: artistDeepLink(c.headlinerNormalized) },
    venue: { entity: "venue", slug: c.venueNormalized, name: c.venue, deepLink: venueDeepLink(c.venueNormalized) },
    performer: sel.performer,
    isOpener: sel.isOpener,
    songs: sel.songs.map((s) => ({ title: s.title, ...(s.coverOf ? { coverOf: s.coverOf } : {}), album: albumId(s.album) })),
    ...(sel.partial ? { partial: true } : {}),
    touring: albumId(sel.touring),
  };
}

// Dispatch a single tool_use to the reused pure fn. Returns the markdown for the model plus, when
// the tool resolved to something entity-shaped, a structured exhibit descriptor. Throwing is fine
// — the loop catches and feeds an error tool_result back to the model.
export async function dispatchTool(env: Env, name: string, input: Input): Promise<ToolResult> {
  const e = asReused(env);

  switch (name) {
    case "get_archive_info": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const [facts, aliasData] = await Promise.all([getFacts(e, bgCtx), getArtistAliases(e, bgCtx)]);
      const aliases = buildAliasIndex(aliasData);
      return {
        text: archiveInfo(data.concerts, facts, aliases),
        exhibit: actsExhibit(data.concerts, aliases, todayISO()),
      };
    }

    case "search_concerts": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      // Era data only matters when a cycleBucket filter is in play; searchConcerts
      // degrades to its pre-v5.4 behaviour without it, so a miss here costs nothing.
      const eras = input.cycleBucket ? await getAlbumEras(e, bgCtx) : null;
      const { text, matches } = searchConcerts(data.concerts, {
        artist: input.artist ? str(input.artist) : undefined,
        year: num(input.year),
        month: num(input.month),
        decade: input.decade ? str(input.decade) : undefined,
        city: input.city ? str(input.city) : undefined,
        genre: input.genre ? str(input.genre) : undefined,
        cycleBucket: input.cycleBucket ? str(input.cycleBucket) : undefined,
        abroad: typeof input.abroad === "boolean" ? input.abroad : undefined,
        limit: num(input.limit) ?? 25, // chat list-exhibit wants the full set; MCP default stays 10
      } as Parameters<typeof searchConcerts>[1], eras);
      if (!matches.length) return { text }; // plain ("nothing matching")
      const media = await getMediaIndex(e, bgCtx);
      const noted = withMediaNote(text, nightsMediaNote(media, matches.map((c) => c.date)));
      const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      const m = num(input.month);
      const monthName = m && m >= 1 && m <= 12 ? MONTHS[m - 1] : undefined;
      const place = input.abroad === true ? "outside the US" : input.abroad === false ? "in the US" : undefined;
      const filters = [input.artist, input.genre, input.city, place, monthName, input.year, input.decade].filter(Boolean).map(str);
      const title = `${matches.length} ${matches.length === 1 ? "concert" : "concerts"}${filters.length ? ` · ${filters.join(", ")}` : ""}`;
      return { text: noted + timingNote(matches, todayISO()), exhibit: { kind: "list", title, rows: matches.map(concertRow) } };
    }

    case "get_artist_history": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const query = str(input.artist);
      const [meta, tracks, media, aliasData] = await Promise.all([
        getArtistsMetadata(e, bgCtx),
        getArtistsTopTracks(e, bgCtx),
        getMediaIndex(e, bgCtx),
        getArtistAliases(e, bgCtx),
      ]);
      const r = resolveArtist(data.concerts, query);
      const narration = r.kind === "match" ? await getNarration("artists", r.slug, e, bgCtx) : null;
      let text = artistHistory(data.concerts, query, meta ?? {}, tracks ?? {}, narration);

      let exhibit: Exhibit | undefined;
      if (r.kind === "match") {
        exhibit = { kind: "artist", entity: "artist", slug: r.slug, name: r.name, deepLink: artistDeepLink(r.slug) };
        // Photos are filed under the night's billing, so every billing of the act counts.
        const billed = resolveArtist(data.concerts, query, buildAliasIndex(aliasData));
        const slugs = billed.kind === "match" ? billed.slugs : r.slugs;
        text = withMediaNote(text, artistMediaNote(media, r.name, slugs));
        text += timingNote(data.concerts.filter((c) => c.headlinerNormalized === r.slug), todayISO());
      } else if (r.kind === "ambiguous") {
        const candidates = r.options.map((o) => artistRef(data.concerts, o)).filter((x): x is EntityRef => x !== null);
        if (candidates.length) exhibit = { kind: "disambiguation", entity: "artist", candidates };
      }
      return { text, exhibit };
    }

    case "get_venue_history": {
      const [data, venues, media] = await Promise.all([
        getConcerts(e, bgCtx),
        getVenuesMetadata(e, bgCtx),
        getMediaIndex(e, bgCtx),
      ]);
      if (!data || !venues) return { text: DATA_UNAVAILABLE };
      const query = str(input.venue);
      const r = resolveVenue(venues, query);
      const narration =
        r.kind === "match" ? await getNarration("venues", r.venue.normalizedName, e, bgCtx) : null;
      let text = venueHistory(venues, data.concerts, query, narration);

      let exhibit: Exhibit | undefined;
      if (r.kind === "match") {
        const v = r.venue;
        exhibit = { kind: "venue", entity: "venue", slug: v.normalizedName, name: v.name, deepLink: venueDeepLink(v.normalizedName) };
        const nights = data.concerts.filter((c) => c.venueNormalized === v.normalizedName);
        text = withMediaNote(text, nightsMediaNote(media, nights.map((c) => c.date)));
        text += timingNote(nights, todayISO());
      } else if (r.kind === "ambiguous") {
        const candidates = r.options.map((o) => venueRef(venues, o)).filter((x): x is EntityRef => x !== null);
        if (candidates.length) exhibit = { kind: "disambiguation", entity: "venue", candidates };
      }
      return { text, exhibit };
    }

    case "on_this_day": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      // "Today" is the date in California, as everywhere else in Ask.
      const [, thisMonth, thisDay] = todayISO().split("-").map(Number);
      const month = num(input.month) ?? thisMonth;
      const day = num(input.day) ?? thisDay;
      const { text, matches } = onThisDay(data.concerts, month, day);
      if (!matches.length) return { text }; // plain ("a quiet date")
      const media = await getMediaIndex(e, bgCtx);
      const noted = withMediaNote(text, nightsMediaNote(media, matches.map((c) => c.date)));
      return { text: noted + timingNote(matches, todayISO()), exhibit: { kind: "list", title: `On this day · ${matches.length} ${matches.length === 1 ? "show" : "shows"}`, rows: matches.map(concertRow) } };
    }

    case "surprise_me": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const [setlists, meta, tracks, media] = await Promise.all([
        getSetlistsCache(e, bgCtx),
        getArtistsMetadata(e, bgCtx),
        getArtistsTopTracks(e, bgCtx),
        getMediaIndex(e, bgCtx),
      ]);
      const pick = (n: number) => Math.floor(Math.random() * n);
      const r = surpriseMe(data.concerts, pick, setlists, meta ?? {}, tracks ?? {});
      const c = r.concert;
      const exhibit: Exhibit = {
        kind: "serendipity",
        concertId: c.id,
        artist: { entity: "artist", slug: c.headlinerNormalized, name: c.headliner, deepLink: artistDeepLink(c.headlinerNormalized) },
      };
      return { text: withMediaNote(r.text, nightMediaNote(media, c.date)), exhibit };
    }

    case "get_concert_setlist": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      // The same six inputs the MCP tool passes. Until #317 this passed two, so every song
      // came back without the album the connector annotates it with.
      const [setlists, tracks, eras, songAlbums, meta, aliasData, media] = await Promise.all([
        getSetlistsCache(e, bgCtx),
        getArtistsTopTracks(e, bgCtx),
        getAlbumEras(e, bgCtx),
        getSongAlbums(e, bgCtx),
        getArtistsMetadata(e, bgCtx),
        getArtistAliases(e, bgCtx),
        getMediaIndex(e, bgCtx),
      ]);
      const args = {
        artist: input.artist ? str(input.artist) : undefined,
        date: input.date ? str(input.date) : undefined,
        concertId: input.concertId ? str(input.concertId) : undefined,
      };
      const text = concertSetlist(data.concerts, setlists, args, tracks ?? {}, eras, songAlbums, meta ?? {}, aliasData);
      // The night card (#593): same resolver as the prose, so it is the same night and set.
      const sel = setlistSelection(data.concerts, setlists, args, eras, songAlbums, meta ?? {}, aliasData);
      if (!sel) return { text }; // the prose is asking which night — no card yet
      return { text: withMediaNote(text, nightMediaNote(media, sel.concert.date)), exhibit: showExhibit(sel) };
    }

    case "get_media": {
      const [data, media, venues, aliasData] = await Promise.all([
        getConcerts(e, bgCtx),
        getMediaIndex(e, bgCtx),
        getVenuesMetadata(e, bgCtx),
        getArtistAliases(e, bgCtx),
      ]);
      if (!data || !media) return { text: DATA_UNAVAILABLE };
      const r = mediaResults(
        data.concerts,
        media,
        {
          artist: input.artist ? str(input.artist) : undefined,
          venue: input.venue ? str(input.venue) : undefined,
          date: input.date ? str(input.date) : undefined,
          year: num(input.year),
          kind: input.kind === "photo" || input.kind === "clip" ? input.kind : undefined,
          song: input.song ? str(input.song) : undefined,
        },
        venues,
        buildAliasIndex(aliasData),
        todayISO(),
      );
      // Nothing to show: a plain no, then the shows the question was about (Phase 6).
      if (!r.items.length) return { text: r.text, exhibit: noMediaExhibit(r.nights) };
      return { text: r.text, exhibit: { kind: "gallery", title: r.title, total: r.total, items: r.items } };
    }

    case "get_archive_top_songs": {
      const [songs, data, songAlbums, meta, aliasData, eras, setlists] = await Promise.all([
        getMostPlayedSongs(e, bgCtx),
        getConcerts(e, bgCtx),
        getSongAlbums(e, bgCtx),
        getArtistsMetadata(e, bgCtx),
        getArtistAliases(e, bgCtx),
        getAlbumEras(e, bgCtx),
        getSetlistsCache(e, bgCtx),
      ]);
      if (!songs) return { text: DATA_UNAVAILABLE };
      const text = archiveTopSongs(songs, num(input.limit));
      // Each song with its cover (#593). Without the concerts the card can't link acts; skip it.
      const exhibit = data
        ? songsExhibit(songs, num(input.limit), { concerts: data.concerts, eras, setlists, songAlbums, meta: meta ?? {}, aliasData })
        : undefined;
      return exhibit ? { text, exhibit } : { text };
    }

    case "get_recent_shows": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const today = todayISO();
      // Only shows the owner was at that have ALREADY happened, newest first — the deterministic
      // answer to "most recent / last seen", so the model can't reach for an upcoming show
      // or one that was his wife's.
      const past = data.concerts
        .filter((c) => isMine(c, today))
        .sort((a, b) => b.date.localeCompare(a.date));
      if (!past.length) return { text: "I don't have any past shows on record yet." };
      const limit = Math.min(num(input.limit) ?? 5, 25);
      const recent = past.slice(0, limit);
      const lines = recent.map((c, i) => `${i + 1}. ${c.headliner} — ${c.venue}, ${c.city} (${c.date})`);
      const text = `The ${recent.length} most recent ${recent.length === 1 ? "show" : "shows"} I've been to, newest first:\n${lines.join("\n")}${timingNote(recent, today)}`;
      return { text, exhibit: { kind: "list", title: `Last ${recent.length} ${recent.length === 1 ? "show" : "shows"}`, rows: recent.map(concertRow) } };
    }

    case "get_career_position": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const [eras, aliasData] = await Promise.all([getAlbumEras(e, bgCtx), getArtistAliases(e, bgCtx)]);
      const args = {
        artist: input.artist ? str(input.artist) : undefined,
        date: input.date ? str(input.date) : undefined,
        concertId: input.concertId ? str(input.concertId) : undefined,
      };
      const aliasIndex = buildAliasIndex(aliasData);
      const text = careerPosition(data.concerts, eras, args, aliasIndex);
      // The era card (#593): the same night the prose resolves, its record and the act's shelf.
      // Falls back to the artist card when there's no era data for that night.
      const night = careerPositionNight(data.concerts, args, aliasIndex);
      if ("concert" in night && eras) {
        const era = eras.concerts[night.concert.id];
        const artistEra = era ? eras.artists[era.artistKey] : undefined;
        if (era && artistEra) return { text, exhibit: eraExhibit(night.concert, era, artistEra) };
      }
      const exhibit = args.artist ? artistExhibit(data.concerts, args.artist) : undefined;
      return exhibit ? { text, exhibit } : { text };
    }

    case "get_album_info": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const [eras, songAlbums, meta, aliasData, setlists] = await Promise.all([
        getAlbumEras(e, bgCtx),
        getSongAlbums(e, bgCtx),
        getArtistsMetadata(e, bgCtx),
        getArtistAliases(e, bgCtx),
        getSetlistsCache(e, bgCtx), // "the night I heard it" on the album card
      ]);
      const args = {
        song: input.song ? str(input.song) : undefined,
        artist: input.artist ? str(input.artist) : undefined,
        album: input.album ? str(input.album) : undefined,
      };
      const albumData = {
        concerts: data.concerts,
        eras,
        songAlbums,
        meta: meta ?? {},
        aliasData,
        aliasIndex: buildAliasIndex(aliasData),
        setlists,
      };
      const text = albumInfo(args, albumData);
      // The record (or the act's whole shelf) when the answer is about one; else the act's card
      // as before; else plain. Before #593 a song-only question always fell through to plain.
      const exhibit =
        albumExhibit(args, albumData) ?? (args.artist ? artistExhibit(data.concerts, args.artist) : undefined);
      return exhibit ? { text, exhibit } : { text };
    }

    case "get_career_shape": {
      const data = await getConcerts(e, bgCtx);
      if (!data) return { text: DATA_UNAVAILABLE };
      const eras = await getAlbumEras(e, bgCtx);
      const text = careerShape(data.concerts, eras);
      const exhibit = eras ? shapeExhibit(data.concerts, eras) : undefined; // #593
      return exhibit ? { text, exhibit } : { text };
    }

    default:
      return { text: `Unknown tool: ${name}` };
  }
}

/**
 * What the follow-up chips check against (chips.ts). The same cached files the tools read, so for
 * most answers these are already warm. Null when the concerts can't load: no chips, never an error.
 */
export async function loadChipData(env: Env): Promise<ChipData | null> {
  const e = asReused(env);
  const [data, setlists, eras, songAlbums, meta, aliasData, media, venues] = await Promise.all([
    getConcerts(e, bgCtx),
    getSetlistsCache(e, bgCtx),
    getAlbumEras(e, bgCtx),
    getSongAlbums(e, bgCtx),
    getArtistsMetadata(e, bgCtx),
    getArtistAliases(e, bgCtx),
    getMediaIndex(e, bgCtx),
    getVenuesMetadata(e, bgCtx),
  ]);
  if (!data) return null;
  return { concerts: data.concerts, setlists, eras, songAlbums, meta: meta ?? {}, aliasData, media, venues, today: todayISO() };
}

// ---------------------------------------------------------------------------------------------
// Deterministic ("no-LLM") path — the kill switch's middle tier (`ask:mode = deterministic-only`).
// When the LLM agent loop is suppressed during an incident, we still answer from the cheap tools:
// route the question to ONE tool by keyword + a substring scan over the known artist/venue
// vocabulary (safe — an exact-substring hit can't mismatch the way a fuzzy guess could), then show
// the tool's own grounded answer + the rich exhibit card. No Anthropic call, no spend.
// ---------------------------------------------------------------------------------------------

const DECADES: Array<[RegExp, string]> = [
  [/\b(1980s|'80s|80s)\b/, "1980s"],
  [/\b(1990s|'90s|90s)\b/, "1990s"],
  [/\b(2000s|'00s|00s)\b/, "2000s"],
  [/\b(2010s|'10s|10s)\b/, "2010s"],
  [/\b(2020s|'20s|20s)\b/, "2020s"],
];

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The longest known name that appears in the question as a whole token-run (word-bounded so a
// 2-char name like "U2" can't match mid-word). Returns the display name, or null.
function longestNameInText(q: string, names: Iterable<string>): string | null {
  let best: string | null = null;
  for (const name of names) {
    const lc = name.toLowerCase();
    if (lc.length < 2) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRe(lc)}([^a-z0-9]|$)`);
    if (re.test(q) && (!best || lc.length > best.length)) best = name;
  }
  return best;
}

// Choose the single best tool for a question without an LLM. Order: explicit intents → known
// entity (artist, then venue) → year/decade → archive overview as the graceful fallback.
export async function pickDeterministicTool(env: Env, question: string): Promise<{ name: string; input: Input }> {
  const q = question.toLowerCase();
  if (/\b(surprise|random|pick (one|something|a show))\b/.test(q)) return { name: "surprise_me", input: {} };
  if (/\b(top songs|most[ -]played|songs (you'?ve |i'?ve )?heard most)\b/.test(q)) return { name: "get_archive_top_songs", input: {} };
  if (/\b(most recent|recent|latest|last)\b.*\b(show|shows|concert|concerts|gig|gigs|seen|saw|played)\b/.test(q)) return { name: "get_recent_shows", input: {} };
  if (/\bon this day\b|\btoday\b/.test(q)) return { name: "on_this_day", input: {} };

  const e = asReused(env);
  const data = await getConcerts(e, bgCtx);
  if (data) {
    const artist = longestNameInText(q, new Set(data.concerts.map((c) => c.headliner)));
    if (artist) return { name: "get_artist_history", input: { artist } };
  }
  const venues = await getVenuesMetadata(e, bgCtx);
  if (venues) {
    const venue = longestNameInText(q, Object.values(venues).map((v) => v.name));
    if (venue) return { name: "get_venue_history", input: { venue } };
  }

  const year = q.match(/\b(19[89]\d|20[0-4]\d)\b/);
  if (year) return { name: "search_concerts", input: { year: Number(year[1]) } };
  for (const [re, decade] of DECADES) if (re.test(q)) return { name: "search_concerts", input: { decade } };

  return { name: "get_archive_info", input: {} };
}

// Strip the model-only scaffolding from a tool's markdown so the raw text reads as a direct
// answer to a person: the "Open on the site" footer (the frontend renders its own nav), the
// authoritative timing note (an instruction to the model), inline deep-links (→ their label),
// and the bracketed concert-id tags.
export function readerProse(raw: string): string {
  let t = raw;
  const cut = t.indexOf("\n\n---\n**Open on the site:");
  if (cut !== -1) t = t.slice(0, cut);
  t = t.replace(/\n\n\(Timing —[\s\S]*$/m, "");
  t = t.replace(/\[([^\]]+)\]\((?:https?:)?\/\/[^)]*\)/g, "$1"); // [label](url) → label
  t = t.replace(/\s*\[[0-9]{4}-[0-9]{2}-[0-9]{2}[^\]]*\]/g, ""); // " [1998-04-27-...]" id tags
  return t.trim();
}
