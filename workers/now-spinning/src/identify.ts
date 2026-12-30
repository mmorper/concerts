/**
 * The lookup: Shazam's artist and title in, the archive's history with that song out, with every
 * word the screen will show already written.
 *
 * The honesty rule governs all of it: the screen never states what the data can't back up.
 *   - "Never heard this one live" only when every night has a setlist, nobody else played it at a
 *     show Mike was at, and nothing close is on a setlist either.
 *   - The screen speaks as the household: "we". A night only one of the two was at is said to be
 *     so, and a song only one of them heard never says "we". Shows that haven't happened yet are
 *     not counted.
 *   - If the index can't be trusted (missing, wrong version, built with different rules, or a file
 *     it lists won't load), the answer is `unknown` — never `none`, which would be a false claim.
 *     So it is when the act's name can't be looked up, with a headline that says that instead.
 *
 * `lookup` takes a loader rather than fetching, so the same code runs in the Worker (cached
 * fetches) and in tests (an in-memory index).
 *
 * Spec: docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md §Lookup, §Screen states
 */

import { actKey, archiveKeysFor, foldSongTitle, keepsName, rulesFingerprint, stripFeat, tidyTitle, titleMatcher } from "./match.js";
import {
  INDEX_VERSION,
  type ActFile,
  type CoverRow,
  type CoversFile,
  type Manifest,
  type Names,
  type Night,
  type Photo,
  type Place,
  type Track,
  type TrackInput,
  type Who,
} from "./types.js";

/** Reads one index file by its path under `data/now-spinning/`, or null if it can't be loaded. */
export type Loader = (path: string) => Promise<unknown | null>;

export const SITE = "https://concerts.morperhaus.org";
const MAX_NIGHTS = 4;
/** Enough for every photo of any night so far, and a bound for an act seen many times. */
const MAX_PHOTOS = 24;

/**
 * An act's own singer, performing its songs under their own name: those nights count as hearing the
 * song live, not as "played it too". By the act's slug in the archive. Alison Moyet was Yaz's singer.
 */
const OWN_SINGER: Record<string, string> = { yaz: "alison-moyet" };

// ── Formatting ─────────────────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2023-03-28" → "Mar 28, 2023". Written out, so it never depends on a runtime's locale data. */
export function dateLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}, ${y}`;
}

/** The colour of a record nobody has a sleeve for, derived from its title. */
export function accentHue(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/** "A", "A and B", "A, B and C". */
function listOf(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const timesPhrase = (n: number) => (n === 1 ? "once" : `${n} times`);
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

// ── Who is speaking ────────────────────────────────────────────────────────────

export interface LookupOptions {
  /** Display names for "just <name>". Unset: "just one of us". */
  names?: Names;
  /** Today's date at home, YYYY-MM-DD. A show counts once its date is before this. Default: today, UTC. */
  today?: string;
}

/** The calendar date at an instant in a time zone, YYYY-MM-DD. An unknown zone falls back to UTC. */
export function localDate(ms: number, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const date = `${part("year")}-${part("month")}-${part("day")}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  } catch {
    // fall through
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/** A configured name, tidied: one line, no control characters, at most 24 characters. Or undefined. */
function cleanName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24).trim();
  return name || undefined;
}

/** The names as the copy uses them. */
export function cleanNames(names: Names | undefined): Names {
  const me = cleanName(names?.me);
  const wife = cleanName(names?.wife);
  return { ...(me ? { me } : {}), ...(wife ? { wife } : {}) };
}

/**
 * How to speak about a set of nights.
 *   - Every night was one person's alone: that person is the subject ("<name> has heard…", or
 *     "One of us has heard…" without a name). Never "we".
 *   - Otherwise "we". If some nights were only one of them, `split` says how many of each
 *     ("3 together, 1 just <name>, 1 just <name>."). A night with no record of who went is
 *     counted, and then there is no split: the numbers wouldn't add up.
 */
interface Voice {
  /** The subject at the start of a sentence, and inside one. */
  S: string;
  s: string;
  /** With "have": "We've" / "<name> has" / "One of us has". */
  Have: string;
  have: string;
  split: string | null;
  /** Set when every night was one person's alone. */
  solo: "me" | "wife" | null;
  /** The tag for a night row, or "" when the night needs none. */
  tag: (who: Who | undefined) => string;
}

export function voiceOf(list: { who?: Who }[], names: Names): Voice {
  const count = (w: Who | undefined) => list.filter((x) => x.who === w).length;
  const both = count("both");
  const me = count("me");
  const wife = count("wife");
  const total = list.length;

  const solo: "me" | "wife" | null = total > 0 && me === total ? "me" : total > 0 && wife === total ? "wife" : null;
  if (solo) {
    const name = names[solo];
    const S = name ?? "One of us";
    const s = name ?? "one of us";
    return { S, s, Have: `${S} has`, have: `${s} has`, split: null, solo, tag: () => "" };
  }

  const just = (who: "me" | "wife") => `just ${names[who] ?? "one of us"}`;
  let split: string | null = null;
  if ((me || wife) && both + me + wife === total) {
    const parts: string[] = [];
    if (both) parts.push(`${both} together`);
    if (me && wife && !(names.me && names.wife)) parts.push(`${me + wife} just one of us`);
    else {
      if (me) parts.push(`${me} ${just("me")}`);
      if (wife) parts.push(`${wife} ${just("wife")}`);
    }
    split = `${parts.join(", ")}.`;
  }
  return {
    S: "We",
    s: "we",
    Have: "We've",
    have: "we've",
    split,
    solo: null,
    tag: (who) => (who === "me" || who === "wife" ? ` · ${just(who)}` : ""),
  };
}

// ── The lookup ─────────────────────────────────────────────────────────────────

export function isManifest(x: unknown): x is Manifest {
  const m = x as Manifest | null;
  return (
    !!m &&
    m.v === INDEX_VERSION &&
    typeof m.rules === "string" &&
    !!m.acts &&
    typeof m.acts === "object" &&
    !Array.isArray(m.acts) &&
    Array.isArray(m.covers) &&
    Array.isArray(m.ambiguous)
  );
}

/** The archive is fine, but this name can't be looked up in it, or not for certain. */
const NO_MATCH = "Can't match this artist to the archive.";

/** What the screen shows when nothing can be said: the song, why, and nothing about history. */
export function unknownTrack(input: TrackInput, headline = "The archive isn't answering right now."): Track {
  const title = tidyTitle(input.title);
  const album = input.album ? { title: input.album, ...(input.artworkUrl ? { coverUrl: input.artworkUrl } : {}) } : null;
  return {
    title,
    artist: stripFeat(input.artist),
    album,
    screen: "unknown",
    headline,
    lines: [],
    nights: [],
    moreNights: 0,
    photos: [],
    accentHue: accentHue(album?.title || title),
  };
}

export async function lookup(input: TrackInput, load: Loader, opts: LookupOptions = {}): Promise<Track> {
  const manifest = await load("manifest.json");
  if (!isManifest(manifest) || manifest.rules !== rulesFingerprint()) return unknownTrack(input);

  // A name with no key ("The The" drops both its words; "!!!" has no letters) can't be looked up,
  // so nothing can be said about it. Saying "not in the archive" would be a guess.
  const { keys: actKeys, sure } = archiveKeysFor(input.artist);
  if (!actKeys.length) return unknownTrack(input, NO_MATCH);

  // The act: the full name first, then with a featured act dropped.
  let act: ActFile | null = null;
  for (const key of actKeys) {
    if (manifest.ambiguous.includes(key)) return unknownTrack(input, NO_MATCH);
    const slug = manifest.acts[key];
    if (!slug) continue;
    act = (await load(`acts/${slug}.json`)) as ActFile | null;
    if (!act || !Array.isArray(act.nights) || !Array.isArray(act.songs)) return unknownTrack(input);
    break;
  }

  if (!act && !sure) return unknownTrack(input, NO_MATCH);

  // Who else played this act's songs, under every name it goes by.
  const coverKeys = new Set<string>(actKeys);
  for (const name of act?.names ?? []) coverKeys.add(actKey(name));
  const rows = new Map<string, CoverRow>();
  for (const key of coverKeys) {
    if (!manifest.covers.includes(key)) continue;
    const file = (await load(`covers/${key}.json`)) as CoversFile | null;
    if (!file || !Array.isArray(file.rows)) return unknownTrack(input);
    for (const r of file.rows) {
      if (act && r.bySlug === act.slug) continue;
      rows.set(`${r.n}|${r.bySlug}|${r.d}`, r);
    }
  }

  return describe(input, act, [...rows.values()].sort((a, b) => cmp(a.d, b.d)), opts);
}

interface HeardNight {
  night: Night;
  /** Heard only inside a medley that night. */
  medley: boolean;
  /** Where the song came in that night's set. */
  at?: Place;
}

/** Pure: everything after the files are loaded. Exported for tests. */
export function describe(input: TrackInput, act: ActFile | null, allCovers: CoverRow[], opts: LookupOptions = {}): Track {
  const { key: t, near: nk, sure: sureTitle, fold } = titleMatcher(input.title);
  const answers = (keys: string[], k: string) => keys.some((x) => fold(x) === k);
  const isWhole = (n: string) => fold(foldSongTitle(n)) === t;
  const names = cleanNames(opts.names);
  // A show counts once its date has passed. The index lists upcoming shows too.
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const happened = (d: string) => d < today;
  const covers = allCovers.filter((r) => happened(r.d));
  const pastNights = act ? act.nights.filter((n) => happened(n.d)) : [];

  // Strict matches on the act's own setlists.
  const matches = act && t ? act.songs.filter((s) => answers(s.k, t)) : [];
  const whole = matches.find((s) => isWhole(s.n)) ?? null;
  const byNight = new Map<number, boolean>();
  const placeOn = new Map<number, Place>();
  for (const s of matches) {
    const part = !isWhole(s.n);
    s.on.forEach((i, j) => {
      byNight.set(i, byNight.has(i) ? byNight.get(i)! && part : part);
      // The song itself, over a medley it was also in.
      if (s.at?.[j] && (!part || !placeOn.has(i))) placeOn.set(i, s.at[j]);
    });
  }
  const heard: HeardNight[] = [...byNight.entries()]
    .map(([i, medley]) => ({ night: act!.nights[i], medley, at: placeOn.get(i) }))
    .filter((h) => h.night && happened(h.night.d))
    .sort((a, b) => cmp(a.night.d, b.night.d));

  const coverOfThis = t ? covers.filter((r) => answers(r.k, t)) : [];
  const nearOn = (s: ActFile["songs"][number]) => s.on.filter((i) => act!.nights[i] && happened(act!.nights[i].d));
  const near = act && !matches.length && nk.length >= 4 ? act.songs.filter((s) => answers(s.nk, nk) && nearOn(s).length) : [];

  // A title in another script stays as the record has it.
  const title = whole && sureTitle ? whole.n : tidyTitle(input.title);
  const artist = act ? act.name : stripFeat(input.artist);
  const archiveAlbum = (whole ?? matches.find((s) => s.album))?.album ?? null;
  const album = archiveAlbum
    ? { title: archiveAlbum.t, ...(archiveAlbum.y ? { year: archiveAlbum.y } : {}), ...(archiveAlbum.c ? { coverUrl: archiveAlbum.c } : {}) }
    : input.album
      ? { title: input.album, ...(input.artworkUrl ? { coverUrl: input.artworkUrl } : {}) }
      : null;

  // Over an Adam and the Ants record the band's own name; the words below say it was Adam Ant they saw.
  const base = { title, artist: keepsName(input.artist) ? stripFeat(input.artist) : artist, album, accentHue: accentHue(album?.title || title) };
  const performers = (rs: CoverRow[]) => [...new Set(rs.map((r) => r.by))];

  // 1. heard
  if (heard.length) {
    // Its singer's own nights count too: one row a night, and none for a night already counted.
    const singer = act ? OWN_SINGER[act.slug] : undefined;
    const sung = coverOfThis.filter((r, i, all) => r.bySlug === singer && !heard.some((h) => h.night.d === r.d) && all.findIndex((x) => x.bySlug === singer && x.d === r.d) === i);
    const others = performers(coverOfThis.filter((r) => r.bySlug !== singer));
    const dates = [...heard.map((h) => h.night.d), ...sung.map((r) => r.d)].sort(cmp);
    const n = dates.length;
    const first = dates[0].slice(0, 4);
    const last = dates[n - 1];
    const v = voiceOf([...heard.map((h) => h.night), ...sung], names);
    const lines: string[] = [];
    if (v.split) lines.push(v.split);
    if (n > 1) lines.push(`First in ${first} · most recent ${dateLabel(last)}`);
    // At most three lines, so who else played it shares one with whose nights these were.
    const whose = sung.length ? `${artist} ${timesPhrase(heard.length)}, ${sung[0].by} ${timesPhrase(sung.length)}.` : "";
    const too = others.length ? `${listOf(others)} played it too.` : "";
    if (whose || too) lines.push([whose, too].filter(Boolean).join(" "));
    return {
      ...base,
      screen: "heard",
      count: { n, times: true },
      headline: n === 1 ? `${v.S} heard this one live, once.` : `${v.Have} heard this one live ${n} times.`,
      lines,
      ...(sung.length ? withSinger(ownNights(heard, v, artist), coverNights(sung, (r) => r.by, v)) : ownNights(heard, v)),
      photos: photosOf([...heard.map((h) => ownPhotos(act!, h.night, h.at)), ...sung]),
    };
  }

  const seen = pastNights.length;
  const withSetlist = pastNights.filter((x) => x.setlist).length;
  // "No setlist" would be wrong of a night that has part of one.
  const none = pastNights.some((x) => x.partial) ? "no full" : "no";
  const vSeen = voiceOf(pastNights, names);

  // 2. seen the act, heard this song from someone else
  if (act && seen && coverOfThis.length) {
    const k = coverOfThis.length;
    const own = !sureTitle
      ? null
      : withSetlist === seen
        ? `${artist} didn't play it ${seen === 1 ? "the night" : "on the nights"} ${vSeen.s} saw them.`
        : withSetlist === 0
          ? `There's ${none} ${artist} setlist from ${seen === 1 ? "that night" : "those nights"}, so maybe they played it too.`
          : `It isn't on the ${withSetlist} ${artist} ${plural(withSetlist, "setlist", "setlists")} I have. ${seen - withSetlist} ${plural(seen - withSetlist, "night has", "nights have")} ${none} setlist.`;
    const vCover = voiceOf(coverOfThis, names);
    // The second half's subject. The same person as the first half: not repeated. Two different
    // people with no names set: "the other", so it doesn't read as one person.
    const heardBy = !vCover.solo
      ? "we "
      : vCover.solo === vSeen.solo
        ? ""
        : vSeen.solo && !names[vCover.solo]
          ? "the other "
          : `${vCover.s} `;
    return {
      ...base,
      screen: "seen-cover",
      count: { n: k, times: true },
      headline: `${vSeen.Have} seen ${artist} ${timesPhrase(seen)}, and ${heardBy}heard ${listOf(performers(coverOfThis))} play this one${k > 1 ? ` ${k} times` : ""}.`,
      // Two counts on this screen, so the split names the one it belongs to: the act's own nights.
      // The other act's nights are tagged in the list below.
      lines: [...(own ? [own] : []), ...(vSeen.split ? [`${artist}: ${vSeen.split}`] : [])],
      ...coverNights(coverOfThis, (r) => r.by, vCover),
      photos: photosOf(coverOfThis),
    };
  }

  // 3. seen the act, song not found anywhere
  if (act && seen) {
    const nearNights = new Set(near.flatMap(nearOn)).size;
    let headline: string;
    let line: string | null;
    if (!t || (!sureTitle && !near.length)) {
      // The title has no key ("!!!", or empty), or may be spelled otherwise on the setlist: say only
      // what's known.
      headline = `${vSeen.Have} seen ${artist} ${timesPhrase(seen)}.`;
      line = null;
    } else if (near.length) {
      const firstNight = act.nights[Math.min(...near.flatMap(nearOn))];
      headline = `${vSeen.Have} seen ${artist} ${timesPhrase(seen)}.`;
      line = `Something close to it is on ${nearNights === 1 ? `the setlist from ${dateLabel(firstNight.d)}` : `${nearNights} of those setlists`}: “${near[0].n}”.`;
    } else if (withSetlist === seen) {
      headline = `${vSeen.Have} seen ${artist} ${timesPhrase(seen)}, but never heard this one live.`;
      line = "It isn't on any of the setlists from those nights.";
    } else {
      headline = `${vSeen.Have} seen ${artist} ${timesPhrase(seen)}.`;
      line =
        withSetlist === 0
          ? `There's ${none} setlist from ${seen === 1 ? "that night" : "those nights"}, so maybe ${vSeen.s} did.`
          : `It isn't on the ${withSetlist} ${plural(withSetlist, "setlist", "setlists")} I have. ${seen - withSetlist} ${plural(seen - withSetlist, "night has", "nights have")} ${none} setlist.`;
    }
    const nights = pastNights.map((night) => ({ night, medley: false }));
    return {
      ...base,
      screen: "seen",
      count: { n: seen, times: true },
      headline,
      lines: [...(vSeen.split ? [vSeen.split] : []), ...(line ? [line] : [])],
      ...ownNights(nights, vSeen),
      photos: photosOf(pastNights.map((n) => ownPhotos(act, n))),
    };
  }

  // An act whose only show is still to come is in the index, with no night that counts yet.
  const next = act?.nights.filter((n) => !happened(n.d)).sort((a, b) => cmp(a.d, b.d))[0];

  // 4. never seen the act, but someone else played this song
  if (coverOfThis.length) {
    const v = voiceOf(coverOfThis, names);
    return {
      ...base,
      screen: "cover-of-this",
      count: { n: coverOfThis.length, times: true },
      headline: `We've never seen ${artist}. But ${v.have} heard this one live, played by ${listOf(performers(coverOfThis))}.`,
      lines: [...(v.split ? [v.split] : []), next ? `The first ${artist} show on the books is ${dateLabel(next.d)}.` : "They're not in the concert archive yet. This song is, though."],
      ...coverNights(coverOfThis, (r) => r.by, v),
      photos: photosOf(coverOfThis),
    };
  }

  // 5. never seen the act, but others played other songs of theirs
  if (covers.length) {
    const songs = [...new Set(covers.map((r) => r.n.replace(/"/g, "")))];
    // The numeral counts songs, not nights, so there is no split here: the list tags the nights.
    const v = voiceOf(covers, names);
    return {
      ...base,
      screen: "covers",
      count: { n: songs.length, times: false },
      headline: `We've never seen ${artist}, but ${v.have} heard ${songs.length === 1 ? "one of their songs" : `${songs.length} of their songs`} live, in other hands.`,
      lines: [],
      ...coverNights(covers, (r) => `“${r.n.replace(/"/g, "")}” · ${r.by}`, v),
      // These nights had other songs of theirs, so there is no place in the set for this one.
      photos: photosOf(covers.map((r) => ({ ...r, at: undefined }))),
    };
  }

  // 6. no connection
  return {
    ...base,
    screen: "none",
    headline: "Never seen them live. Yet.",
    lines: next
      ? [`The first ${artist} show on the books is ${dateLabel(next.d)}, and nobody we've seen has played one of their songs.`]
      : [
          `No ${artist} show on the books, and nobody we've seen has played one of their songs either.`,
          "Maybe this is the one we go see next.",
        ],
    nights: [],
    moreNights: 0,
    photos: [],
  };
}

// ── Nights and photos ──────────────────────────────────────────────────────────

/** `by`: the act's name, where the list also has nights that weren't the act's. It takes the city's place. */
function ownNights(list: HeardNight[], v: Voice, by?: string): Pick<Track, "nights" | "moreNights"> {
  const newest = [...list].reverse();
  return {
    nights: newest.slice(0, MAX_NIGHTS).map(({ night, medley }) => ({
      date: night.d,
      dateLabel: dateLabel(night.d),
      // A medley note or a "just <name>" tag takes the city's place, so the line stays readable.
      text: `${by ? `${by} · ` : ""}${night.venue}${medley ? " · in a medley" : ""}${v.tag(night.who) || (!by && !medley && night.city ? `, ${night.city}` : "")}${night.role === "o" ? " · opening" : ""}`,
      hasPhotos: night.photos.length > 0,
    })),
    moreNights: Math.max(0, list.length - MAX_NIGHTS),
  };
}

function coverNights(rows: CoverRow[], label: (r: CoverRow) => string, v: Voice): Pick<Track, "nights" | "moreNights"> {
  const newest = [...rows].reverse();
  return {
    nights: newest.slice(0, MAX_NIGHTS).map((r) => ({
      date: r.d,
      dateLabel: dateLabel(r.d),
      text: `${label(r)} · ${r.venue}${v.tag(r.who)}`,
      hasPhotos: r.photos.length > 0,
    })),
    moreNights: Math.max(0, rows.length - MAX_NIGHTS),
  };
}

/** An act's nights and its singer's, as one list. Each holds its newest `MAX_NIGHTS`, so the newest of both are here. */
function withSinger(own: Pick<Track, "nights" | "moreNights">, sung: Pick<Track, "nights" | "moreNights">): Pick<Track, "nights" | "moreNights"> {
  const all = [...own.nights, ...sung.nights].sort((a, b) => cmp(b.date, a.date));
  return { nights: all.slice(0, MAX_NIGHTS), moreNights: own.moreNights + sung.moreNights + Math.max(0, all.length - MAX_NIGHTS) };
}

/** The index's thumbnail box, if it's a usable one: four numbers, inside the image. */
function boxOf(t: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!Array.isArray(t) || t.length !== 4 || !t.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const [x, y, w, h] = t as number[];
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.001 || y + h > 1.001) return null;
  return { x, y, w, h };
}

interface PhotoNight {
  d: string;
  /** Who is in the photos. */
  by: string;
  venue: string;
  city: string;
  at?: Place;
  photos: Photo[];
}

const ownPhotos = (act: ActFile, n: Night, at?: Place): PhotoNight => ({ d: n.d, by: n.as ?? act.name, venue: n.venue, city: n.city, at, photos: n.photos });

/**
 * Photos from these nights, newest night first. Every caption names the night it is from.
 * Cover rows are one per song, so a night that supplied several songs arrives several times,
 * each carrying the same photos: each photo is sent once.
 */
function photosOf(nights: PhotoNight[]): Track["photos"] {
  const out: Track["photos"] = [];
  const sent = new Set<string>();
  for (const n of [...nights].sort((a, b) => cmp(b.d, a.d))) {
    for (const p of n.photos) {
      if (sent.has(p.u)) continue;
      sent.add(p.u);
      const thumb = boxOf(p.t);
      out.push({
        url: `${SITE}${p.u}`,
        caption: `${dateLabel(n.d)} · ${n.venue}`,
        fx: p.fx,
        fy: p.fy,
        ...(thumb ? { thumb } : {}),
        artist: n.by,
        city: n.city,
        ...(n.at ? { song: `Song ${n.at[0]} of ${n.at[1]} that night` } : {}),
      });
      if (out.length === MAX_PHOTOS) return out;
    }
  }
  return out;
}

/** ISO dates (YYYY-MM-DD) sort as plain strings. localeCompare would load ICU collation on a cold isolate (~8 ms of CPU). */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
