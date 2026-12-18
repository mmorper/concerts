/**
 * Agentic Liner Notes — App-facing type definitions
 *
 * These types describe the shape of public/data/liner-notes.json
 * as consumed by the React app.
 */

// ── Content classification ──────────────────────────────────────────────────

export type PostCategory = "cultural" | "personal" | "deep-cut";

export type PostTemporality = "evergreen" | "timely";

// ── Media ───────────────────────────────────────────────────────────────────

/**
 * A normalised crop rectangle, authored at 4:5 (#342).
 *
 * A box, not a focal point: a point says *where* the subject is, a box says where **and
 * how tight**. Non-4:5 targets derive from the TOP of the box for the archive's own
 * photography and from the CENTRE for everything else — concert frames are shot upward
 * from a crowd, so the subject sits high and centre-derivation decapitates it.
 */
export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PostImage {
  /**
   * Derived, not authoritative. Re-resolved from `ref` on every pipeline run —
   * third-party image URLs (notably Google Places) can be revoked at any time
   * when the underlying photo is unpublished. Never hand-edit; edit `ref`.
   */
  url: string;
  alt: string;
  /**
   * `"show"` is the archive's OWN photography, from `media-index.json` — tier 1 in the
   * imagery rubric, above an artist press image or a Google Places venue photo. It is the
   * only source here that cannot be revoked by a third party.
   */
  source: "artist" | "venue" | "album" | "placeholder" | "show";
  /**
   * Source of truth for the image: the normalized venue or artist key this
   * image belongs to. Resolved against venues-metadata / artists-metadata,
   * both of which self-heal on the weekly refresh.
   */
  ref?: string;
  /** Album to match when `source` is "album"; `ref` holds the artist key. */
  albumName?: string;
  /**
   * The on-image byline, tier 1 only — `Mike Morper · 20 August 2024`.
   *
   * Rendered into the card, not the caption: a card gets screenshotted and re-shared
   * without its caption, so a claim about whose photograph this is has to travel with the
   * picture. `buildPayload` promotes it to `asset.byline` for tier 1 and drops it
   * otherwise; the absence on tier 2 is what gives the tier-1 byline meaning
   * (`PROVENANCE.md`).
   */
  credit?: string;
  /**
   * The owner's crop box, when `source` is "show". Absent for every other source — a
   * third-party image has no box because nobody drew one.
   *
   * Carried on the post because the renderer cannot re-derive it: it is a per-frame
   * judgement, and a renderer without it falls back to a centre crop.
   */
  crop?: CropBox;
  /**
   * The date the photograph was taken, when `source` is "show". ISO `YYYY-MM-DD`.
   *
   * Distinct from the night the post is about, and that gap is the point: it is what makes
   * the different-night disclosure possible rather than a thing we hope is true.
   */
  shotOn?: string;
  /**
   * True when the OG card was composited on a solid ground because `url`
   * could not be fetched at render time.
   *
   * The card is still written, because for the site's own `og:image` a plain
   * card beats a broken one. But it is **bare type**, which the imagery rubric
   * forbids outright — so syndication must refuse it. Without this flag
   * nothing downstream can tell: `buildPayload` classifies tier and source
   * from `url`, which still looks perfectly good, and checks only that the
   * card file exists.
   *
   * Set by Stage 8. Cleared on the next successful render.
   */
  cardFallback?: boolean;
}

/**
 * The authored social payload text (#329).
 *
 * Written on purpose by the generation step, in the archive's voice, alongside
 * the prose — never chopped out of the first paragraph. Every RSS-to-social
 * bridge in existence fails at exactly that, and it is the single most visible
 * tell that an account is automated.
 *
 * Optional because the 57 notes published before syndication existed do not
 * have it, and must never be back-filled by truncating their prose. A post
 * without it is not eligible to syndicate, which is the correct outcome — the
 * ledger seed suppresses the back catalogue anyway.
 */
export interface PostSocial {
  /** <= 120 chars. The line that earns the click. */
  hook: string;
  /** 3-5, each <= 120 chars. Consumed only by carousel adapters (Phase 3). */
  beats?: string[];
  /** The core sentence pair. Adapters append the link and the tags, nothing else. */
  caption: string;
  /** ISO timestamp of the generation run that authored it. */
  authoredAt: string;
  /**
   * The night the social card shows, YYYY-MM-DD, when the owner picks it for the story.
   *
   * By default the card follows the note's photograph, and the archive has photographs of few
   * nights. A note's best moment is often a night with none: the Rose Bowl in 1988, the 9:30
   * Club in 2015. Mike chose (2026-12-18) that the story picks the card: the card then shows
   * that night, with his own photograph of it if there is one and the venue's photo if not.
   * The site's own picture for the note does not change.
   */
  cardNight?: string;
}

export interface PostAudio {
  trackName: string;
  artistName: string;
  albumName: string;
  previewUrl: string;
  albumArt: string;
  streamingUrl: string;
  source: "itunes";
  /**
   * Why this track is the one playing (#299).
   *
   * `"subject"`    — the song the post is actually about.
   * `"best-known"` — the post names a song, that song could not be resolved,
   *                  and this is the artist's best-known track standing in.
   *                  The player must SAY so: presenting it silently is how a
   *                  post headlined *"Notorious"* came to play *Get Lucky*.
   *
   * Only ever set when the post HAS a subject song. Absent means the post is
   * about a night, an artist or a venue — there is nothing to mislabel — or
   * that it published before #299. Both render unlabelled, as they always have.
   */
  role?: "subject" | "best-known";
}

// ── Deep links ───────────────────────────────────────────────────────────────

export interface DeepLink {
  /** Display label, e.g. "Depeche Mode" or "Irvine Meadows" */
  label: string;
  /** App URL, e.g. "/?scene=artists&artist=depeche-mode" */
  url: string;
  /**
   * Members name the *destination the reader arrives at*, not the param that
   * selects it — which is why `"timeline"` covers `?scene=timeline&year=2024`
   * rather than being called `"year"`. By the same rule a link to one night's
   * setlist is `"setlist"`, even though the URL param is `show=` (#198).
   */
  type: "artist" | "venue" | "timeline" | "setlist";
}

// ── Post ─────────────────────────────────────────────────────────────────────

/** A page outside the archive that a fact in a note was verified on. */
export interface PostSource {
  /** What the link says, e.g. "Billboard Hot 100, July 14, 1984". */
  label: string;
  /** https address of the page. */
  url: string;
}

export interface LinerNotesPost {
  /** Deterministic ID, e.g. "longevity-social-distortion" */
  id: string;
  /** URL-safe permalink slug, e.g. "38-years-of-depeche-mode" */
  slug: string;
  category: PostCategory;
  temporality: PostTemporality;

  // Content
  headline: string;
  /** First-person editorial prose, 2–5 sentences */
  prose: string;

  // Media
  image: PostImage;
  audio?: PostAudio;

  /** Authored social payload text. Absent on notes published before #329. */
  social?: PostSocial;
  /**
   * Why this note may live on the site but must never be syndicated.
   *
   * The site is editable and social is not: a note deleted here leaves its
   * copies standing on servers we do not control. So a claim that is true today
   * and false later belongs in one place and not the other.
   *
   * Blancmange is the case this exists for. "Caught Once, Never Again" is
   * accurate as written — and they open for Thompson Twins on 2026-09-16, after
   * which it is not. The note is fine where it can be corrected. A permanent
   * copy of it is not.
   *
   * Free text rather than a boolean, because the reason is the point: anyone
   * reading the queue later needs to know whether it still applies.
   */
  doNotSyndicate?: string;

  /**
   * Where the note's outside facts come from: a chart, a tour date, a release.
   * Listed under the text as links. Absent on a note that states nothing from
   * outside the archive.
   */
  sources?: PostSource[];

  // Cross-references
  /** Normalized artist names */
  artists: string[];
  /** Normalized venue names */
  venues: string[];
  years: number[];
  /** Auto-derived tags, e.g. ["#artist-longevity", "#multi-decade"] */
  tags: string[];
  /** At least one deep link is required per post */
  deepLinks: DeepLink[];
  /** Slugs of related posts (0–2) */
  relatedSlugs: string[];
  /** Addresses of older notes this one replaced. /liner-notes/<old> opens this note. */
  formerSlugs?: string[];

  // Metadata
  score: number;
  detector: string;
  publishedAt: string;      // ISO timestamp
  /**
   * When this post's FACTS were derived from the archive, if that differs from
   * when it was first published.
   *
   * The staleness gate asks "has this post's subject played since these numbers
   * were counted", and used `publishedAt` as the proxy. That proxy breaks on a
   * repair: #232 established that a regenerated post keeps its original
   * `publishedAt` so it holds its feed position rather than resurfacing as new —
   * which would leave a freshly-correct post looking months out of date and
   * permanently blocked by its own guard.
   *
   * Absent on every post written before repairs existed, and the gate falls back
   * to `publishedAt`, so nothing already published changes behaviour.
   */
  factsAsOf?: string;
  /** When true, post covers the full archive and is excluded from artist/venue URL filters */
  aggregate?: boolean;

  // AI discoverability
  searchableNarrative?: string;
}

// ── Feed store (liner-notes.json root) ───────────────────────────────────────

export interface LinerNotesFeedMetadata {
  totalPosts: number;
  /** Lifetime candidate posts generated (including unpublished) */
  totalGenerated: number;
  averageScore: number;
  lastPipelineRun: string;  // ISO timestamp
  concertsAnalyzed: number;
  feedUrl: string;          // "/liner-notes.xml"
}

export interface LinerNotesData {
  /** ISO timestamp of last pipeline run */
  generatedAt: string;
  /** Hash of concerts.json at time of run */
  dataHash: string;
  /** All published posts, newest first */
  posts: LinerNotesPost[];
  metadata: LinerNotesFeedMetadata;
}
