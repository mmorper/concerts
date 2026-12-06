import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { storyCardPayload } from '../../scripts/liner-notes/story-card'
import type { LinerNotesPost } from '../../src/types/liner-notes'

const read = (rel: string) => JSON.parse(readFileSync(`public/data/${rel}`, 'utf8'))
const sources = {
  concerts: read('concerts.json').concerts,
  artistsMetadata: read('artists-metadata.json'),
  venuesMetadata: read('venues-metadata.json'),
}
const stories: LinerNotesPost[] = read('liner-notes.json').posts.filter((p: LinerNotesPost) => p.detector === 'story')

describe('the house-style share card for a story note', () => {
  it('can be drawn for every story on the site, held from social or not', () => {
    expect(stories.length).toBeGreaterThan(0)
    for (const post of stories) {
      const payload = storyCardPayload(post, sources)
      expect(payload.hook, post.slug).toBe(post.headline)
      expect(payload.media.some(m => m.role === 'card'), post.slug).toBe(true)
    }
  })

  it('names the night the photograph was taken, not another night the note tells', () => {
    for (const post of stories.filter(p => p.image.shotOn)) {
      const { credit } = storyCardPayload(post, sources)
      expect(credit.date, post.slug).toBe(post.image.shotOn)
      expect(credit.artists, post.slug).toHaveLength(1)
    }
  })

  it('names a night at the pictured venue when the picture is of a venue', () => {
    const venuePictures = stories.filter(p => p.image.source === 'venue' && p.image.ref)
    expect(venuePictures.length).toBeGreaterThan(0)
    for (const post of venuePictures) {
      const there = sources.concerts.some((c: { venueNormalized: string; date: string }) =>
        c.venueNormalized === post.image.ref && post.years.includes(Number(c.date.slice(0, 4))))
      if (!there) continue
      const { credit } = storyCardPayload(post, sources)
      const night = sources.concerts.find((c: { date: string }) => c.date === credit.date)
      expect(night.venueNormalized, post.slug).toBe(post.image.ref)
    }
  })

  it('puts no act on the card that was not on the bill of the night it names', () => {
    for (const post of stories) {
      const { credit } = storyCardPayload(post, sources)
      const night = sources.concerts.find((c: { date: string }) => c.date === credit.date)
      // The act line is set in capitals, so a display name's own casing ("DEVO") is not a difference.
      const bill = [night.headliner, ...(night.openers ?? [])].map((n: string) => n.toLowerCase())
      for (const act of credit.artists) expect(bill, `${post.slug}: ${act}`).toContain(act.toLowerCase())
    }
  })
})
