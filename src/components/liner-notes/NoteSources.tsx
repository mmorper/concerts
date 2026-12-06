/**
 * The pages a note's outside facts were checked on, as a row of links under
 * its text. Shared by the feed card and the note's own page. Renders nothing
 * for a note that states nothing from outside the archive.
 */
import type { PostSource } from '../../types/liner-notes'
import { analytics } from '../../services/analytics'

interface Props {
  sources?: PostSource[]
  slug: string
  accentColor: string
  className?: string
}

export function NoteSources({ sources, slug, accentColor, className = '' }: Props) {
  if (!sources?.length) return null
  return (
    <p className={`font-sans text-xs ${className}`} style={{ color: '#6b7280', lineHeight: 1.6 }}>
      <span className="font-semibold uppercase tracking-wider text-gray-400">Sources</span>{' '}
      {sources.map((source, i) => (
        <span key={source.url}>
          {i > 0 && <span className="text-gray-400 mx-1">·</span>}
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline transition-colors"
            style={{ color: '#6b7280' }}
            onMouseEnter={(e) => (e.currentTarget.style.color = accentColor)}
            onMouseLeave={(e) => (e.currentTarget.style.color = '#6b7280')}
            onClick={() => analytics.trackEvent('liner_note_source_clicked', { slug, host: new URL(source.url).hostname })}
          >
            {source.label}
          </a>
        </span>
      ))}
    </p>
  )
}
