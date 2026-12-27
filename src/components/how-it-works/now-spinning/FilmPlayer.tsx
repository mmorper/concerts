import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Play } from 'lucide-react'
import { analytics } from '../../../services/analytics'
import { FILM_IN_WORDS, type Film } from './film'

/**
 * The film, and the same story in words. Nothing but the still loads until someone presses play
 * (`preload="none"`), and it never starts by itself.
 */
export function FilmPlayer({ film }: { film: Film }) {
  const video = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  const [failed, setFailed] = useState(false)
  const counted = useRef(false)
  const playButton = useRef<HTMLButtonElement>(null)

  // After a failed try, hand the keyboard back to the play button that has just returned.
  useEffect(() => {
    if (failed && document.activeElement === video.current) playButton.current?.focus()
  }, [failed])

  return (
    <div className="mt-8 lg:-mx-24">
      <figure>
        <div className="hiw-film">
          <video
            ref={video}
            src={film.src}
            poster={film.poster}
            width={1920}
            height={1080}
            preload="none"
            playsInline
            controls={started}
            // Until it starts, the button below is the one way in.
            tabIndex={started ? 0 : -1}
            aria-label="The Now Spinning video"
            onPlay={() => setStarted(true)}
            // Counted once pictures are moving: `play` fires even when the file never arrives.
            onPlaying={() => {
              setFailed(false)
              if (counted.current) return
              counted.current = true
              analytics.trackEvent('how_it_works_film_played', { chapter: 'now-spinning' })
            }}
            onError={() => {
              // Bring the play button back, so another press tries again.
              setStarted(false)
              setFailed(true)
            }}
            onEnded={() => analytics.trackEvent('how_it_works_film_completed', { chapter: 'now-spinning' })}
          />
          {!started && (
            <button
              ref={playButton}
            type="button"
              className="hiw-film-play"
              aria-label={`Play the video, ${film.length}, with music`}
              onClick={() => {
                // Focus moves to the video, because this button is about to disappear.
                video.current?.focus()
                if (failed) video.current?.load()
              setFailed(false) // so a second failure is announced again
                video.current?.play().catch(() => {}) // onError reports a file that won't load
              }}
            >
              <span>
                <Play size={28} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              </span>
            </button>
          )}
        </div>
        <figcaption className="hiw-figcaption mt-3 px-1">
          Watch the video: {film.length}, with music and no talking.
          {failed && (
            <span role="alert" className="block mt-1" style={{ color: 'var(--hiw-ink)' }}>
              The video didn’t load. Press play to try again, or read it below.
            </span>
          )}
        </figcaption>
      </figure>
      <details
        className="hiw-hood mt-4"
        onToggle={(e) => {
          if (e.currentTarget.open) analytics.trackEvent('how_it_works_film_text_opened', { chapter: 'now-spinning' })
        }}
      >
        <summary>
          <span>Read what happens in the video</span>
          <ChevronRight className="hiw-hood-chev" size={18} aria-hidden="true" />
        </summary>
        <div className="hiw-hood-body">
          {FILM_IN_WORDS.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      </details>
    </div>
  )
}
