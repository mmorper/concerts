/**
 * The library: every record the owner has, A to Z, and which to play tonight. The TV shows it while
 * nothing plays.
 *
 * The records are the shelf's (shelf.ts). The shows come from the site's concerts.json, joined through
 * the lookup's manifest, so an act is recognised here exactly as it is when its song plays. Every
 * reason given for a record is one the data can back: with no trusted archive there are none about
 * shows, and none about plays while any song by that act is still without a record.
 */

import { accentHue, cleanNames, dateLabel, isManifest, voiceOf } from "./identify.js";
import { actKey, actKeysFor, cleanName, discogsKeysFor, latin, rulesFingerprint } from "./match.js";
import type { Sql } from "./play-log.js";
import { actKeys, getMeta, shelfStatus } from "./shelf.js";
import { day } from "./suggest.js";
import type { Library, LibraryRecord, Names, Who } from "./types.js";

/**
 * A cover read from Discogs longer ago than this isn't sent. The list is read every four hours, and the
 * TV app keeps what it's sent for up to an hour and a half (RecordLibrary.maxAge), so none is on screen
 * past Discogs' six. The Apple TV's home screen relies on tvOS asking again (TopShelf/ContentProvider.swift).
 */
export const COVER_SEND_MS = 4.25 * 60 * 60_000;
/** A record isn't suggested again this soon after it was played. */
const REST_DAYS = 7;
/** Ten screens of three. */
const MAX_PICKS = 30;
const MAX_NIGHTS = 4;

// ── From the room ──────────────────────────────────────────────────────────────

export interface ShelfRow {
  id: number;
  title: string;
  /** As Discogs credits them. */
  artists: string[];
  /** The first artist is one person. Null: not known. */
  person: boolean | null;
  year: number | null;
  cover: string | null;
  /** The local date it last played, or null. */
  played: string | null;
  /** A song by this act played that couldn't be placed: it may have been this record. */
  unsure: boolean;
  /** Its songs in order, from every pressing he has. */
  songs: string[];
}

export interface ShelfRows {
  rows: ShelfRow[];
  /** Every play has been matched to the shelf, so `played` can be spoken about. */
  settled: boolean;
}

/** What the shelf knows of each record. Pressings of one album count as one. */
export function shelfRows(sql: Sql, nowMs: number): ShelfRows {
  const unplaced = new Set(
    sql
      .exec("SELECT DISTINCT p.shazam_artist AS name FROM plays p LEFT JOIN play_records r ON r.play_id = p.id WHERE r.play_id IS NULL")
      .toArray()
      .flatMap((r) => actKeys(String(r.name))),
  );
  // By album, so that a play counts whichever pressing it was put down to, one he no longer has included.
  const played = new Map(
    sql
      .exec(
        `SELECT COALESCE(NULLIF(s.master, 0), -s.id) AS id, MAX(p.local_date) AS d FROM play_records r
         JOIN plays p ON p.id = r.play_id JOIN shelf_records s ON s.id = r.record_id GROUP BY 1`,
      )
      .toArray()
      .map((r) => [Number(r.id), String(r.d)]),
  );
  const songs = new Map<number, string[]>();
  for (const t of sql.exec("SELECT record_id, title FROM shelf_tracks ORDER BY record_id, seq").toArray()) {
    const list = songs.get(Number(t.record_id)) ?? [];
    songs.set(Number(t.record_id), list);
    list.push(String(t.title));
  }
  const albums = new Map<number, ShelfRow>();
  const rows = sql
    .exec(
      `SELECT r.id, r.master, r.title, r.acts, r.year, s.cover, s.cover_at, a.person FROM shelf_records r
       LEFT JOIN shelf_sleeves s ON s.record_id = r.id LEFT JOIN shelf_artists a ON a.id = s.artist_id
       WHERE r.gone_at IS NULL ORDER BY r.id`,
    )
    .toArray();
  for (const r of rows) {
    const id = Number(r.id);
    const album = r.master ? Number(r.master) : -id;
    const cover = r.cover && nowMs - Date.parse(String(r.cover_at)) < COVER_SEND_MS ? String(r.cover) : null;
    const same = albums.get(album);
    if (same) {
      same.cover ??= cover;
      same.songs = [...new Set([...same.songs, ...(songs.get(id) ?? [])])];
      continue;
    }
    const artists = JSON.parse(String(r.acts)) as string[];
    albums.set(album, {
      id,
      title: String(r.title),
      artists,
      person: r.person === null ? null : !!r.person,
      year: r.year === null ? null : Number(r.year),
      cover,
      played: played.get(album) ?? null,
      unsure: artists.flatMap(actKeys).some((k) => unplaced.has(k)),
      songs: [...new Set(songs.get(id) ?? [])],
    });
  }
  const { listedAt, missing } = shelfStatus(sql);
  return { rows: [...albums.values()], settled: !!listedAt && !missing && getMeta(sql, "rematch_after") === null };
}

// ── The shows ──────────────────────────────────────────────────────────────────

/** The part of concerts.json used here. */
export interface ConcertRow {
  date: string;
  headliner: string;
  openers?: string[];
  venue: string;
  city?: string;
  attendedBy?: string;
}

interface Night {
  d: string;
  who?: Who;
  text: string;
  opening: boolean;
  city: string;
}

export interface Shows {
  /** `actKey` → the act's slug. */
  acts: Record<string, string>;
  ambiguous: string[];
  /** Slug → nights, oldest first, shows still to come included. */
  nights: Map<string, Night[]>;
}

/** Every act's nights, or null if the archive can't be trusted (identify.ts). */
export function showsByAct(manifest: unknown, concerts: ConcertRow[] | undefined): Shows | null {
  if (!isManifest(manifest) || manifest.rules !== rulesFingerprint() || !Array.isArray(concerts)) return null;
  const nights = new Map<string, Night[]>();
  for (const c of [...concerts].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    for (const [i, name] of [c.headliner, ...(c.openers ?? [])].entries()) {
      const slug = manifest.acts[actKey(name)];
      if (!slug) continue;
      const list = nights.get(slug) ?? [];
      nights.set(slug, list);
      if (list.some((n) => n.d === c.date)) continue;
      const who = c.attendedBy === "me" || c.attendedBy === "wife" || c.attendedBy === "both" ? c.attendedBy : undefined;
      list.push({ d: c.date, ...(who ? { who } : {}), text: c.venue, city: c.city ?? "", opening: i > 0 });
    }
  }
  return { acts: manifest.acts, ambiguous: manifest.ambiguous, nights };
}

/** The nights with a record's act. Null: it can't be said. Empty: never. */
function nightsOf(name: string, shows: Shows): Night[] | null {
  const { keys, sure } = discogsKeysFor(name);
  if (!keys.length || /^various\b/i.test(name)) return null;
  for (const key of keys) {
    if (shows.ambiguous.includes(key)) return null;
    const slug = shows.acts[key];
    if (slug) return shows.nights.get(slug) ?? null;
  }
  return sure ? [] : null;
}

// ── A to Z ─────────────────────────────────────────────────────────────────────

const PARTICLES = /^(van|von|de|del|della|der|den|di|du|la|le|ter|st\.?)$/i;
/** A stage name that opens with one of these is filed as it's written. */
const TITLES = /^(dj|mc|dr\.?|mr\.?|mrs\.?|ms\.?|lil['’]?|big|kid|king|queen|me|my|our)$/i;

/** How a record shop files an act: without "The", and a person by surname. */
export function filedAs(artist: string, person: boolean | null): string {
  const name = cleanName(artist).trim();
  // "Tom Petty and the Heartbreakers": the band is a band, but it's filed by its singer's surname.
  const front = name.match(/^(\S+ \S.*?)\s+(?:&|\+|and)\s+(?:the|his|her)\s/i)?.[1];
  if (front && !/^the\s/i.test(front)) return bySurname(front);
  if (person) return bySurname(name);
  return name.replace(/^(the|an?)\s+(?=\S)/i, "");
}

function bySurname(name: string): string {
  const words = name.replace(/,(?= (jr|sr|ii|iii)\.?$)/i, "").split(/\s+/);
  if (words.some((w) => w.endsWith(","))) return name;
  const tail = /^(jr|sr|ii|iii)\.?$/i.test(words[words.length - 1]) ? words.splice(-1) : [];
  // "Booker T." has no surname to go by.
  if (words.length < 2 || TITLES.test(words[0]) || /^.\.?$/.test(words[words.length - 1])) return [...words, ...tail].join(" ");
  const at = words.length > 2 && PARTICLES.test(words[words.length - 2]) ? words.length - 2 : words.length - 1;
  return [...words.slice(at), ...words.slice(0, at), ...tail].join(" ");
}

/** Letters that don't come apart into a plain one and an accent. */
const PLAIN: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", đ: "d", ð: "d", þ: "th", ł: "l", ß: "ss", ı: "i", і: "i", ї: "i", є: "e", ґ: "g" };
/** Plain a–z and 0–9, for sorting; another script's name as it's written. */
const sortKey = (s: string) => {
  const plain = latin(s.toLowerCase().replace(/[øæœđðþłßıіїєґ]/g, (c) => PLAIN[c])).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return plain.replace(/[^\p{L}\p{N}]+/gu, " ").trim() || plain;
};

/** Names a search should find a record by that aren't on its sleeve: "Yazoo" for Yaz, "The English Beat" for The Beat. */
function alsoKnownAs(r: ShelfRow): string[] {
  const own = r.artists.flatMap((a) => actKeysFor(cleanName(a)));
  const plain = latin(r.title);
  return [
    ...new Set(r.artists.flatMap((a) => discogsKeysFor(a).keys).filter((k) => !own.includes(k))),
    ...(plain === r.title.normalize("NFC").toLowerCase() ? [] : [plain]),
  ];
}

// ── The whole of it ────────────────────────────────────────────────────────────

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
/** "April 23", with the year when it isn't clear: more than `clear` days from today. */
const dayOf = (iso: string, today: string, clear: number) => (Math.abs(daysBetween(iso, today)) > clear ? `${day(iso)}, ${iso.slice(0, 4)}` : day(iso));

const isRested = (r: ShelfRow, today: string) => !r.played || daysBetween(r.played, today) >= REST_DAYS;

type Kind = "day" | "coming" | "lapsed" | "seen" | "unplayed";

export interface LibraryOptions {
  /** Today's date at home, YYYY-MM-DD. */
  today: string;
  names?: Names;
  random?: () => number;
}

export function buildLibrary(shelf: ShelfRows, shows: Shows | null, opts: LibraryOptions): Library {
  const { today, random = Math.random } = opts;
  const names = cleanNames(opts.names);
  const reasons = new Map<Kind, { id: number; act: string; reason: string }[]>();

  const records = shelf.rows.map((r) => {
    const artist = r.artists.map(cleanName).join(", ");
    const filed = sortKey(filedAs(r.artists[0] ?? "", r.person));
    const first = filed[0]?.toUpperCase() ?? "";
    const letter = /[A-Z]/.test(first) ? first : "#";
    const nights = shows && r.artists.length ? nightsOf(r.artists[0], shows) : null;
    // A record by two acts says which of them it's talking about.
    const them = r.artists.length > 1 ? cleanName(r.artists[0]) : "them";

    const past = (nights ?? []).filter((n) => n.d < today);
    const next = (nights ?? []).find((n) => n.d >= today);
    const v = voiceOf(past, names);
    const seen = past.length ? `${v.Have} seen ${them} ${times(past.length)}` : null;
    let coming: string | null = null;
    if (next) {
      const when = next.d === today ? "tonight" : dayOf(next.d, today, 300);
      const who = voiceOf([next], names);
      coming = who.solo ? `${who.S} is seeing ${them} ${when}` : `Seeing ${them} ${when}`;
    }

    const suggest = (kind: Kind, reason: string) => {
      if (!isRested(r, today)) return;
      const list = reasons.get(kind) ?? [];
      list.push({ id: r.id, act: filed, reason });
      reasons.set(kind, list);
    };
    const onThisDay = past.filter((n) => n.d.slice(5) === today.slice(5)).pop();
    if (onThisDay) suggest("day", `Seen on this day in ${onThisDay.d.slice(0, 4)}`);
    if (coming) suggest("coming", coming);
    if (seen) suggest("seen", seen);
    if (shelf.settled && !r.unsure) {
      if (r.played) suggest("lapsed", `Not played since ${dayOf(r.played, today, 300)}`);
      else suggest("unplayed", "No plays logged yet");
    }

    const headline = seen ?? (nights && r.artists.length === 1 ? (coming ? `Never seen them live. ${coming}.` : "Never seen them live. Yet.") : null);
    const also = alsoKnownAs(r);
    const record: LibraryRecord = {
      id: r.id,
      title: r.title,
      artist,
      letter,
      hue: accentHue(r.title),
      ...(r.year ? { year: String(r.year) } : {}),
      ...(r.cover ? { coverUrl: r.cover } : {}),
      ...(r.songs?.length ? { songs: r.songs } : {}),
      ...(also.length ? { also } : {}),
      ...(headline
        ? {
            live: {
              headline,
              nights: [...past]
                .reverse()
                .slice(0, MAX_NIGHTS)
                .map((n) => ({ dateLabel: dateLabel(n.d), text: `${n.text}${v.tag(n.who) || (n.city ? `, ${n.city}` : "")}${n.opening ? " · opening" : ""}` })),
              moreNights: Math.max(0, past.length - MAX_NIGHTS),
            },
          }
        : {}),
    };
    return { record, sort: `${letter === "#" ? "~" : ""}${filed}\u0000${sortKey(r.title)}` };
  });
  records.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.record.id - b.record.id));
  const picks = choose(reasons, random);
  // Nothing to say of any of them: three all the same, without a reason, so the shelf can be reached.
  return { records: records.map((r) => r.record), picks: picks.length ? picks : anyThree(shelf.rows, today, random) };
}

function anyThree(rows: ShelfRow[], today: string, random: () => number): Library["picks"] {
  const rested = rows.filter((r) => isRested(r, today));
  const left = rested.length ? rested : [...rows];
  return Array.from({ length: Math.min(3, left.length) }, () => ({ id: left.splice(Math.floor(random() * left.length), 1)[0].id, reason: "" }));
}

/**
 * Three at a time, each for a different kind of reason and by a different act where there's a choice.
 * A date worth marking comes first, once for each act.
 */
function choose(reasons: Map<Kind, { id: number; act: string; reason: string }[]>, random: () => number): Library["picks"] {
  const queues = (["day", "coming", "lapsed", "seen", "unplayed"] as const).map((kind) => {
    const list = [...(reasons.get(kind) ?? [])];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return kind === "day" || kind === "coming" ? list.filter((x, i) => list.findIndex((y) => y.act === x.act) === i) : list;
  });
  const used = new Set<number>();
  const picks: Library["picks"] = [];
  while (picks.length < MAX_PICKS) {
    const acts = new Set<string>();
    const three: Library["picks"] = [];
    for (const sameAct of [false, true]) {
      for (let more = true; more && three.length < 3; ) {
        more = false;
        for (const q of queues) {
          if (three.length === 3) break;
          const next = q.find((x) => !used.has(x.id) && (sameAct || !acts.has(x.act)));
          if (!next) continue;
          used.add(next.id);
          acts.add(next.act);
          three.push({ id: next.id, reason: next.reason });
          more = true;
        }
      }
    }
    // The last screen may be short, but only when it's the only one.
    if (three.length === 3 || !picks.length) picks.push(...three);
    if (three.length < 3) break;
  }
  return picks;
}
