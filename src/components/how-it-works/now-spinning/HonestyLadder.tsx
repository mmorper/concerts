/**
 * What the screen is allowed to say.
 *
 * HonestyLadder: pick a record and the page runs the TV's real lookup against the published
 * archive, then shows the screen the TV would show and, in one line, why it says that. Nothing on
 * the screen is written for the page: if the archive can't be reached, it shows the song alone.
 *
 * HonestyRules: the full list of questions, in the order the screen asks them, for "Under the hood".
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Track } from '../../../../workers/now-spinning/src/types'
import { analytics } from '../../../services/analytics'
import { ask, EXAMPLES, rungOf, RUNG_ORDER, siteLoader, type RungId, type SeenWording } from './ladder'

const RUNGS: Record<RungId, { q: string; rule: string }> = {
  unknown: {
    q: 'The archive can’t be reached.',
    rule: 'Show the song and nothing else. Don’t guess.',
  },
  heard: {
    q: 'We saw this band play this song.',
    rule: 'Say how many times, and list the concerts. Opening acts count too.',
  },
  'seen-cover': {
    q: 'We saw this band, but we heard someone else play this song.',
    rule: 'Say who played it.',
  },
  seen: {
    q: 'We saw this band, but this song isn’t on their setlists.',
    rule: 'The wording depends on what the setlists can show:',
  },
  'cover-of-this': {
    q: 'We never saw this band, but we heard someone else play this song.',
    rule: 'Say who played it, and when.',
  },
  covers: {
    q: 'We never saw this band, but we heard other bands play some of their songs.',
    rule: 'Say how many of their songs we’ve heard that way.',
  },
  none: {
    q: 'None of the above.',
    rule: 'Say “Never seen them live. Yet.”',
  },
}

const WORDINGS: { id: SeenWording; when: string; says: string }[] = [
  { id: 'near', when: 'A similar title is on a setlist.', says: 'Name it. Don’t say “heard” or “never heard.”' },
  { id: 'never', when: 'Every one of those concerts has a setlist.', says: 'Only then is it safe to say “never heard this one live.”' },
  { id: 'maybe', when: 'At least one concert has no setlist.', says: 'Say so, and don’t say “never heard.”' },
]

/** Why the screen says what it says, in one line. No "we": some nights were only one of us, and the screen says so. */
const WHY: Record<Exclude<RungId, 'seen'> | SeenWording, string> = {
  unknown: 'The archive didn’t answer just now, so the TV shows only the song. It doesn’t guess.',
  heard: 'The song is on this band’s setlists in the archive, so the TV says how many times and lists the nights.',
  'seen-cover': 'It isn’t on this band’s setlists, but it is on someone else’s. The TV says whose.',
  near: 'A similar title is on one of this band’s setlists. The TV names it and leaves it there.',
  never: 'The archive has a setlist for every one of this band’s concerts. The song isn’t on any of them, so the TV can say never.',
  maybe: 'At least one of this band’s concerts has no setlist in the archive. The song might have been played that night, so the TV doesn’t say never.',
  'cover-of-this': 'This band isn’t in the archive, but someone else played this song. The TV says who, and when.',
  covers: 'This band isn’t in the archive, but other bands have played some of their songs.',
  none: 'This band isn’t in the archive, and none of their songs are on anyone else’s setlist.',
}

export function HonestyLadder() {
  const load = useMemo(() => siteLoader(), [])
  const [sel, setSel] = useState(0)
  const [track, setTrack] = useState<Track | null>(null)
  const runId = useRef(0)

  const run = async (i: number) => {
    const id = ++runId.current
    setSel(i)
    setTrack(null)
    const ex = EXAMPLES[i]
    const t = await ask({ artist: ex.artist, title: ex.title, album: ex.album, artworkUrl: ex.artworkUrl }, load)
    if (id === runId.current) setTrack(t)
  }

  // Royal Blood, the record in the photo, is already on when the reader gets here.
  useEffect(() => {
    run(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pick = (i: number) => {
    analytics.trackEvent('how_it_works_example_selected', { chapter: 'now-spinning', example: EXAMPLES[i].label, surface: 'chip' })
    run(i)
  }

  const hit = track ? rungOf(track) : null

  return (
    <figure className="hiw-figure px-4 sm:px-6 py-5" aria-labelledby="ladder-cap">
      <div className="hiw-step mb-3" style={{ color: 'var(--hiw-ink-3)' }}>
        Pick a record
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="group" aria-label="Example records">
        {EXAMPLES.map((ex, i) => (
          <button key={ex.title} type="button" className="hiw-chip" aria-pressed={sel === i} onClick={() => pick(i)}>
            {ex.label}
            <small>{ex.artist}</small>
          </button>
        ))}
      </div>

      {/* The screen's space, and on phones its words', is kept while the archive is asked, so the page doesn't jump. */}
      <div className="relative mt-5">{track ? <TvScreen key={sel} track={track} /> : <div className="pb-[104px] sm:pb-0"><div style={{ aspectRatio: '16 / 9' }} /></div>}</div>

      <figcaption
        id="ladder-cap"
        className="font-sans mt-4 min-h-[6.2em] sm:min-h-[3.1em]"
        aria-live="polite"
        style={{ fontSize: 15.5, lineHeight: 1.55,  color: 'var(--hiw-ink-2)' }}
      >
        {hit ? (
          <>
            <strong style={{ color: 'var(--hiw-ink)', fontWeight: 600 }}>Why it says that:</strong> {WHY[hit.rung === 'seen' ? (hit.wording ?? 'maybe') : hit.rung]}
          </>
        ) : (
          'Asking the archive…'
        )}
      </figcaption>
    </figure>
  )
}

/** Every question the screen asks, in order. */
export function HonestyRules() {
  return (
    <ol className="hiw-rules mt-3">
      {RUNG_ORDER.map((id) => (
        <li key={id}>
          <strong>{RUNGS[id].q}</strong> {RUNGS[id].rule}
          {id === 'seen' && (
            <ul className="mt-1">
              {WORDINGS.map((w) => (
                <li key={w.id}>
                  {w.when} {w.says}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  )
}

/**
 * The real TV screen: public/now-spinning.html in ?embed mode, the web twin of the tvOS app,
 * drawn from the same state. It is framed rather than copied, so any change to the screen's
 * design shows here too. It stays hidden until it has painted, so the idle screen never flashes.
 */
const SCREEN_URL = import.meta.env.DEV ? '/now-spinning.html?embed' : '/now-spinning?embed'

function TvScreen({ track }: { track: Track }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const [painted, setPainted] = useState(false)

  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin === location.origin && e.source === frame.current?.contentWindow && e.data?.type === 'now-spinning:ready') setReady(true)
    }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  }, [])

  useEffect(() => {
    if (!ready) return
    const now = new Date().toISOString()
    frame.current?.contentWindow?.postMessage(
      // Mirrored: the sleeve on the right, as on the TV in the photo at the top of the page.
      { type: 'now-spinning:show', mirrored: true, state: { v: 1, kind: 'track', at: now, now, track } },
      location.origin,
    )
    // Two frames: the message is handled, then the screen has drawn.
    let id = requestAnimationFrame(() => (id = requestAnimationFrame(() => setPainted(true))))
    return () => cancelAnimationFrame(id)
  }, [ready, track])

  return (
    <div className={`hiw-land${painted ? ' is-in' : ''}`}>
      <div
        style={{
          position: 'relative',
          aspectRatio: '16 / 9',
          borderRadius: 12,
          overflow: 'hidden',
          background: '#0b0918',
          border: '6px solid #05060d',
          outline: '1px solid rgba(165,180,252,0.22)',
          boxShadow: '0 30px 60px rgba(0,0,0,0.45), 0 0 80px rgba(59,130,246,0.12)',
        }}
      >
        <iframe
          ref={frame}
          src={SCREEN_URL}
          title="The Now Spinning TV screen"
          aria-hidden="true"
          tabIndex={-1}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0, pointerEvents: 'none' }}
        />
      </div>
      {/* The screen's words, readable on a phone (where the TV is too small) and by a screen reader. */}
      <div className="mt-3 min-h-[92px] sm:min-h-0 sm:sr-only">
        <p className="font-sans" style={{ fontSize: 15, lineHeight: 1.5, color: 'var(--hiw-ink-2)' }}>
          <span style={{ color: 'var(--hiw-ink)', fontWeight: 600 }}>
            {track.title}, {track.artist}.
          </span>{' '}
          {track.headline} {track.lines.join(' ')}
        </p>
      </div>
    </div>
  )
}
