/**
 * The shapes Now Spinning reads and writes.
 *
 * The index is many small files, not one big one: the Cloudflare account is on the free tier
 * (10 ms of CPU per request), and parsing one 360 KB file was too close to that. A lookup reads
 * the manifest, then at most one act file and the covers files the manifest lists.
 *
 * Spec: docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md §Data, §Worker API
 */

export const INDEX_VERSION = 1 as const;

export interface Photo {
  /** Site-relative URL, e.g. /images/shows/2023-03-28-depeche-mode-01.jpg */
  u: string;
  /** Focal point (the centre of the crop Mike chose), 0–1. */
  fx: number;
  fy: number;
  /**
   * The thumbnail: a 4:5 box `[x, y, w, h]`, in fractions of the image. Mike's crop, widened to
   * exactly 4:5 where the photo allows. Absent when the media index has no size for the photo.
   */
  t?: Box;
}

/** `[x, y, w, h]`, in fractions of an image: 0–1, and x + w, y + h at most 1. */
export type Box = [number, number, number, number];

export interface Album {
  t: string;
  /** Release year, or "". */
  y: string;
  /** Cover image URL, 600×600 where available. */
  c: string | null;
}

/** public/data/now-spinning/manifest.json */
export interface Manifest {
  v: typeof INDEX_VERSION;
  generatedAt: string;
  /** `rulesFingerprint()` at build time. */
  rules: string;
  /** `actKey` of every name an act is billed under → the act's file slug. */
  acts: Record<string, string>;
  /** `actKey`s that have a covers file. */
  covers: string[];
  /** `actKey`s shared by two different acts. The lookup never guesses between them. */
  ambiguous: string[];
  /** Data the builder left out rather than fail the site's build. Empty when all is well. */
  problems: { kind: "no-key" | "no-act-key" | "ambiguous-act"; what: string }[];
}

/**
 * Who of the household was at a show: the owner alone, his wife alone, or both. The same values
 * as `attendedBy` in concerts.json. Absent when the sheet doesn't say.
 */
export type Who = "me" | "wife" | "both";

export interface Night {
  d: string;
  who?: Who;
  /** The billing slug that night (one act can play under several billings). */
  billing: string;
  venue: string;
  city: string;
  role: "h" | "o";
  /** Is there a whole setlist for this act on this night? False when songs are known to be missing. */
  setlist: boolean;
  /** There is a setlist, but not a whole one. */
  partial?: true;
  /** The name on the bill, on a night with photos where it isn't the act's `name`. */
  as?: string;
  /** All of the night's photos, in the order they're shown. */
  photos: Photo[];
}

/** Where a song came in a night's set: `[place, songs in the set]`, counting from 1. */
export type Place = [number, number];

/** public/data/now-spinning/acts/<slug>.json — one act, its billings merged. */
export interface ActFile {
  slug: string;
  name: string;
  /** Every name the act is billed under. Covers are looked up under each one. */
  names: string[];
  /** Oldest first. */
  nights: Night[];
  songs: {
    /** The setlist's spelling. */
    n: string;
    /** Strict keys: `titleKeys(n)`. */
    k: string[];
    /** Near-miss keys: `nearKeys(n)`. */
    nk: string[];
    /** Indexes into `nights`. */
    on: number[];
    /** Its place in the set on each of those nights, null where the set isn't whole. Absent from an older index. */
    at?: (Place | null)[];
    album: Album | null;
  }[];
}

/** One time someone else played this act's song, at a show in the archive. */
export interface CoverRow {
  n: string;
  who?: Who;
  k: string[];
  /** The performer's display name. */
  by: string;
  /** The performer's act slug. */
  bySlug: string;
  d: string;
  venue: string;
  city: string;
  /** Absent from an older index. */
  at?: Place;
  photos: Photo[];
}

/** public/data/now-spinning/covers/<actKey>.json */
export interface CoversFile {
  rows: CoverRow[];
}

/**
 * The two display names, for "just <name>". They come from Worker secrets and are never in the
 * repo; without them the copy says "just one of us".
 */
export interface Names {
  me?: string;
  wife?: string;
}

/** What the listener sends for a song. */
export interface TrackInput {
  artist: string;
  title: string;
  album?: string;
  artworkUrl?: string;
}

export type Screen = "heard" | "seen-cover" | "seen" | "cover-of-this" | "covers" | "none" | "unknown";

/** The `track` part of the state contract. The Worker writes every word; displays only lay out. */
export interface Track {
  title: string;
  artist: string;
  album: { title: string; year?: string; coverUrl?: string } | null;
  screen: Screen;
  /** The big numeral; `times` → draw the "×". */
  count?: { n: number; times: boolean };
  headline: string;
  /** 0–3 supporting lines, already written. */
  lines: string[];
  /** Newest first, at most 4. */
  nights: { date: string; dateLabel: string; text: string; hasPhotos: boolean }[];
  moreNights: number;
  /**
   * Absolute URLs, newest night first, at most 24. `fx`/`fy` place the blurred backdrop; `thumb`,
   * when present, is the 4:5 box the strip shows (the index's `t`). The rest is for the photo on
   * its own: who is in it, the city, and `song`, where this track came in that night's set.
   */
  photos: {
    url: string;
    caption: string;
    fx: number;
    fy: number;
    thumb?: { x: number; y: number; w: number; h: number };
    artist: string;
    city: string;
    /** "Song 2 of 21 that night" */
    song?: string;
  }[];
  /** For the generated sleeve and the glow. */
  accentHue: number;
}

export type Kind = "idle" | "unmatched" | "track" | "gap";

/** The state contract every display renders. */
export interface NowSpinningState {
  v: typeof INDEX_VERSION;
  kind: Kind;
  /** When this state began (server clock). */
  at: string;
  /** Server clock when this message was sent. */
  now: string;
  /** Idle only: one line the Worker writes when the listener is offline or can't identify. */
  notice?: string;
  track?: Track;
  /** The owner's shelf. Absent unless adding to it is set up. */
  shelf?: ShelfState;
}

/** A record that was played and isn't on the shelf, with the Worker's guess at what it is. */
export interface Offer {
  id: number;
  title: string;
  artist: string;
  year?: string;
  /** From Discogs. */
  coverUrl?: string;
  /** For the drawn sleeve. */
  hue: number;
  /** "New record? Looks like …", for the now-playing screen. */
  line: string;
  /** Why this one: "The last 5 songs all fit it." */
  evidence: string;
  /** To ask about once its record is over: not since he said "Not now", unless it has played again. */
  ask: boolean;
  /** At most two others it might be. */
  others: { title: string; year?: string; note: string; coverUrl?: string; hue: number }[];
  /** One question that tells its versions apart. `result` reads after "Got it: ". */
  question?: { text: string; options: { label: string; note: string; result: string }[] };
}

export interface ShelfState {
  /** Different records on the shelf. */
  count: number;
  /** Unanswered, the next one to ask about first. */
  waiting: Offer[];
  /** The offer to show while its record plays. */
  now?: number;
}

/** One record in the owner's library. */
export interface LibraryRecord {
  id: number;
  title: string;
  artist: string;
  year?: string;
  /** From Discogs. */
  coverUrl?: string;
  /** For the drawn sleeve and the spine. */
  hue: number;
  /** Where it's filed: A–Z, or "#". */
  letter: string;
  /** Its songs, for the TV's search. */
  songs?: string[];
  /** What else the TV's search finds it by: the act's other names, and the title spelled out in a–z. */
  also?: string[];
  /** The act's shows, for the closer look. Absent when the archive can't say. */
  live?: { headline: string; nights: { dateLabel: string; text: string }[]; moreNights: number };
}

/** GET /library: what the TV shows while nothing plays. */
export interface Library {
  /** In the order they're filed. */
  records: LibraryRecord[];
  /** Records to play tonight, to be shown three at a time in this order. */
  picks: { id: number; reason: string }[];
}
