/**
 * Song title normalization and matching.
 *
 * Reconciles setlist.fm song names with MusicBrainz track titles. The same
 * performance is spelled differently by each source:
 *
 *   setlist.fm                          MusicBrainz
 *   "Enjoy the Silence"            ->   "Enjoy the Silence / Interlude #2: Crucified"
 *   "Behind the Wheel"             ->   "Behind the Wheel (Shave the Monkey remix)"
 *   "Just Can't Get Enough"        ->   "Just Can’t Get Enough"
 *   "Blasphemous Rumours"          ->   "Blasphemous Rumours - 2006 Remaster"
 *
 * ── DESIGN CONSTRAINT: FAIL CLOSED ───────────────────────────────────────────
 * This is the sibling of scripts/utils/album-title.ts and inherits its rule:
 * returning null is a valid, common and CORRECT outcome. Do NOT add a
 * Levenshtein or token-similarity tier.
 *
 * The stakes are higher here than for album titles. A wrongly attributed song
 * becomes a sentence in a first-person liner note claiming the archive owner
 * heard something on a night they did not — and setlist.fm data is
 * fan-contributed, so the input is already noisier than a curated catalogue.
 * An unattributed song is a small gap in a data file. A misattributed one is a
 * fabricated memory.
 *
 * Spec: docs/specs/future/global-setlist-album-attribution.md §Part 2
 */

/**
 * Words marking a parenthetical as a VERSION marker rather than part of the
 * title. Only groups matching this are stripped — see stripSongQualifiers.
 *
 * Deliberately absent: "reprise", "part", "pt", "conclusion", "finale". Those
 * name a distinct track, not a different rendering of the same one — "Encore
 * (Reprise)" and "Encore" can sit on the same record as two tracks.
 */
const VERSION_RE = new RegExp(
  '\\b(' +
    [
      'live',
      'remix(?:ed)?',
      'remaster(?:ed)?',
      're-?master(?:ed)?',
      'mix',
      'edit',
      'radio\\s+edit',
      'single\\s+version',
      'album\\s+version',
      'extended(?:\\s+version)?',
      'acoustic',
      'unplugged',
      'demo',
      'instrumental',
      'a\\s?cappella',
      'mono',
      'stereo',
      'version',
      'take\\s+\\d+',
      'alternate',
      'rehearsal',
      'session',
      'bonus\\s+track',
      'explicit',
      'clean',
      'deluxe',
      'anniversary',
      'reissue',
      '\\d{4}\\s+(?:remaster|mix|version)',
      // Rhino's reissues: "Sub-culture (John Robie Remix) [2023 Digital Master]".
      // Only with "digital" in front: a bare "master" can be part of a title.
      'digital(?:ly)?\\s+master(?:ed)?',
    ].join('|') +
    ')\\b',
  'i'
)

/**
 * Featured-artist credits — never title-bearing on a song. Three shapes, and
 * only these:
 *
 *   "Love Song (feat. Someone)"   "Love Song [with Someone]"   bracketed
 *   "Love Song - feat. Someone"   "Love Song - with Someone"   after a spaced dash
 *   "Love Song feat. Someone"     "Love Song featuring X"      bare, but never "with"
 *
 * A BARE "with" is never a credit. It is one of the commonest words in song
 * titles — "Dancing With Myself", "She Blinded Me With Science", "With or
 * Without You" — and treating it as one truncated 23 setlist titles in the
 * archive, one of them ("With Any Sort of Certainty") to nothing, and let
 * different songs fold to the same key (#689). A BRACKETED "with" is still read
 * as a credit, because catalogues write one that way: "Down Here (With the Rest
 * of Us)" folds to "down here" (pinned in the tests). Bare "ft" needs its dot for the same reason: without one it could
 * be a word.
 */
const FEAT_BRACKETED_RE = /\s*[([]\s*(?:feat|ft|featuring|with)\b\.?\s+[^)\]]*[)\]]\s*/gi
const FEAT_TRAILING_RE = /\s+(?:[-–—]\s+(?:feat\.?|ft\.|featuring|with)|feat\.|ft\.|featuring)\s+.*$/i

const MAX_QUALIFIER_PASSES = 3

/** Unicode punctuation folded to ASCII so both sources compare equal. */
function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
}

/**
 * Strip ONLY parentheticals whose contents look like a version marker.
 *
 * Blanket-stripping every parenthetical is wrong — plenty of songs carry a
 * title-bearing group, and it is usually at the FRONT, which is why the
 * trailing-anchored pattern leaves these intact:
 *
 *   "(Don't Fear) The Reaper"
 *   "(I Can't Get No) Satisfaction"
 *   "(What's So Funny 'Bout) Peace, Love and Understanding"
 *
 * Loops because titles stack qualifiers: "Halo (Goldfrapp remix) [2006
 * Remaster]" needs two passes.
 */
export function stripSongQualifiers(title: string): string {
  let out = fold(title).replace(FEAT_BRACKETED_RE, ' ').replace(FEAT_TRAILING_RE, '')

  for (let i = 0; i < MAX_QUALIFIER_PASSES; i++) {
    const next = out.replace(/\s*[([]([^)\]]*)[)\]]\s*$/, (match, inner: string) =>
      VERSION_RE.test(inner) ? ' ' : match
    )
    if (next === out) break
    out = next
  }

  // Hyphen form: "Blasphemous Rumours - 2006 Remaster", "Halo - Live".
  // The dash must have a space before it. Unspaced, it is a hyphen inside the
  // title, and cutting there turned "Sub-culture (John Robie Remix) [2023
  // Digital Master]" into "Sub" — a different, shorter title that could match
  // another song.
  out = out.replace(/\s+[-–—]\s*[^-–—]*$/, (match) =>
    VERSION_RE.test(match) ? '' : match
  )

  return out.trim()
}

/**
 * Split a track title that carries more than one song.
 *
 * MusicBrainz pressings sometimes merge a hidden interlude or a segue into one
 * track title, which is how *Violator*'s canonical nine tracks arrive as:
 *
 *   "Enjoy the Silence / Interlude #2: Crucified"
 *   "Blue Dress / Interlude #3"
 *
 * Left alone, "Enjoy the Silence" would not match the album it is famously on.
 * Each component is a complete title in its own right, so indexing all of them
 * is exact rather than fuzzy — the worst case is an extra index key that no
 * setlist song ever matches.
 *
 * Only splits on a SPACED slash. "AC/DC" and "24/7" keep their slash.
 */
export function splitMedley(title: string): string[] {
  const parts = title
    .split(/\s+\/\s+/)
    .map(p => p.trim())
    .filter(Boolean)

  return parts.length > 1 ? parts : [title]
}

/**
 * Canonical comparison key.
 *
 * MUST be applied to BOTH sides of every comparison — never compare a raw
 * title against a normalized one.
 *
 * @example
 * foldSongTitle("Enjoy the Silence")            // => "enjoy the silence"
 * foldSongTitle("Behind the Wheel (Remix)")     // => "behind the wheel"
 * foldSongTitle("Just Can’t Get Enough")        // => "just cant get enough"
 * foldSongTitle("Blasphemous Rumours - 2006 Remaster") // => "blasphemous rumours"
 */
export function foldSongTitle(title: string): string {
  if (!title) return ''

  return stripSongQualifiers(title)
    .toLowerCase()
    .replace(/'/g, '') // "can't" -> "cant", not "can t"
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s*\+\s*/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Every comparison key a track title should be indexed under.
 *
 * One title can yield several: a merged track contributes each component, and
 * each component is folded independently.
 */
export function songIndexKeys(trackTitle: string): string[] {
  const keys = splitMedley(trackTitle).map(foldSongTitle).filter(Boolean)
  return [...new Set(keys)]
}

/**
 * The lookup key for one artist's performance of one song.
 *
 * Hyphenated lowercase, matching the project's normalized-name convention:
 * `depeche-mode::never-let-me-down-again`.
 *
 * EXPORTED so no consumer hand-builds it. Every reader — the MCP, the v6.0
 * detectors — must derive the key through this function, or a caller that
 * folds differently will miss every entry while looking like it simply found
 * nothing. Same discipline as deepLinks.ts.
 *
 * ── WHY IT LIVES HERE AND NOT IN THE RESOLVER ────────────────────────────────
 * It was defined in `resolve-song-albums.ts` through Window 2. That file imports
 * `fs` and both API clients, so the MCP Worker — named above as a required
 * consumer — could not import it without dragging Node built-ins into a Workers
 * bundle. The instruction above and the file it sat in were in direct conflict,
 * and the Worker would have had to hand-build the key to read the data at all.
 *
 * This module is pure string manipulation with zero imports, so both the build
 * scripts and the Worker can share the one implementation. `resolve-song-albums.ts`
 * re-exports it, so existing importers are unaffected.
 */
export function songAlbumKey(artistKey: string, songTitle: string): string {
  return `${artistKey}::${foldSongTitle(songTitle).replace(/ /g, '-')}`
}
