/**
 * The film on the Now Spinning chapter. It loads only when asked, and its files stay out of the
 * public repo (they show album covers) and carry a content hash (the bucket caches them forever).
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FILM, FILM_IN_WORDS } from '../../src/components/how-it-works/now-spinning/film'
import { FilmPlayer } from '../../src/components/how-it-works/now-spinning/FilmPlayer'

const film = { src: 'https://example.test/a.mp4', poster: 'https://example.test/a.jpg', length: '1 minute' }

describe('the Now Spinning film', () => {
  const html = renderToStaticMarkup(createElement(FilmPlayer, { film }))

  it('downloads nothing but the still, and never starts by itself', () => {
    expect(html).toContain('preload="none"')
    expect(html).toContain(`poster="${film.poster}"`)
    expect(html).not.toMatch(/autoplay/i)
  })

  it('says how long it is on the play button, and carries the whole story in words', () => {
    expect(html).toContain('aria-label="Play the video, 1 minute, with music"')
    expect(FILM_IN_WORDS.length).toBeGreaterThan(0)
    for (const p of FILM_IN_WORDS) expect(html).toContain(p)
  })

  it.skipIf(!FILM)('is served from the media bucket under a hashed name', () => {
    expect(FILM!.src).toMatch(/^https:\/\/media\.morperhaus\.org\/.+-[0-9a-f]{8,}\.mp4$/)
    expect(FILM!.poster).toMatch(/^https:\/\/media\.morperhaus\.org\/.+-[0-9a-f]{8,}\.jpg$/)
  })
})
