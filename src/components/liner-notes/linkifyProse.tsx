/**
 * Turning a note's deep links into links inside its text, shared by the feed
 * card and the note's own page.
 */
import React from 'react'
import { Link } from 'react-router-dom'
import type { DeepLink, LinerNotesPost } from '../../types/liner-notes'
import { splitEmphasis } from '../../utils/prose'

/** Past this many links, the row under a note stops repeating the ones already in its text. */
export const FOOTER_LINKS_MAX = 6

/**
 * The links listed under a note. A short list is shown whole. A long one, as a
 * story about many nights has, leaves out every link the text already carries,
 * so the row holds only what the reader could not reach from the sentences.
 */
export function footerLinks(post: Pick<LinerNotesPost, 'prose' | 'deepLinks'>): DeepLink[] {
  if (post.deepLinks.length <= FOOTER_LINKS_MAX) return post.deepLinks
  return post.deepLinks.filter((link) => !post.prose.includes(link.label))
}

type Segment = string | React.ReactNode

/**
 * Wraps the first mention of each deepLink label in a <Link>.
 * Matches are case-sensitive and non-overlapping (longer labels first).
 */
function linkifyRun(
  text: string,
  deepLinks: DeepLink[],
  accentColor: string,
  runIndex: number,
  used: Set<string>
): Segment[] {
  let segments: Segment[] = [text]

  for (const link of deepLinks) {
    const next: Segment[] = []
    for (const seg of segments) {
      if (typeof seg !== 'string') {
        next.push(seg)
        continue
      }
      // Only the first mention is a link. A name that comes up five times in
      // a note would otherwise turn the paragraph blue.
      const at = used.has(link.label) ? -1 : seg.indexOf(link.label)
      if (at < 0) {
        next.push(seg)
        continue
      }
      used.add(link.label)
      const parts = [seg.slice(0, at), seg.slice(at + link.label.length)]
      parts.forEach((part, i) => {
        if (part) next.push(part)
        if (i < parts.length - 1) {
          next.push(
            <Link
              key={`${runIndex}-${link.url}-${i}`}
              to={link.url}
              className="transition-colors hover:underline"
              style={{ color: accentColor, fontWeight: 500 }}
            >
              {link.label}
            </Link>
          )
        }
      })
    }
    segments = next
  }

  return segments
}

/**
 * Renders prose: the *asterisk* album titles the generator leaves in the text
 * become emphasis, and deepLink labels become <Link> elements.
 *
 * Emphasis is resolved first because an album title can contain a deep-link
 * label — "*(Who's Afraid of) The Art of Noise?*" wraps the artist link —
 * and linkifying first splits the two markers into separate runs where they
 * no longer pair up, printing them literally.
 */
export function linkifyProse(prose: string, deepLinks: DeepLink[], accentColor: string): Segment[] {
  // Sort longest first to prevent shorter substrings clobbering longer matches
  const sorted = [...deepLinks].sort((a, b) => b.label.length - a.label.length)

  const used = new Set<string>()
  const segments: Segment[] = []
  splitEmphasis(prose).forEach((run, i) => {
    const linked = linkifyRun(run.text, sorted, accentColor, i, used)
    if (run.emphasis) segments.push(<em key={`em-${i}`}>{linked}</em>)
    else segments.push(...linked)
  })

  return segments
}
