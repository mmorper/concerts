import { useRef, useState } from 'react'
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

  return (
    <figure className="mt-8 sm:-mx-8 lg:-mx-24">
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
          aria-label="Now Spinning, the film"
          onPlay={() => {
            if (started) return
            setStarted(true)
            analytics.trackEvent('how_it_works_film_played', { chapter: 'now-spinning' })
          }}
          onEnded={() => analytics.trackEvent('how_it_works_film_completed', { chapter: 'now-spinning' })}
        />
        {!started && (
          <button
            type="button"
            className="hiw-film-play"
            aria-label={`Play the film, ${film.length}, with music`}
            onClick={() => {
              // Focus moves to the video, because this button is about to disappear.
              video.current?.focus()
              video.current?.play().catch(() => setStarted(true))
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
      </figcaption>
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
    </figure>
  )
}
