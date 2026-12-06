import { describe, it, expect } from 'vitest'
import { checkDraft, toPost, withPost, type ApprovedSocialDraft } from '../../scripts/on-this-day/publish'
import type { BuiltPost } from '../../scripts/on-this-day/build'
import type { OnThisDayPost } from '../../scripts/on-this-day/types'

const built: BuiltPost['post'] = {
  slug: 'otd-2027-02-10',
  day: '02-10',
  showDate: '2007-02-10',
  age: 20,
  artist: 'The Band',
  artistNormalized: 'the-band',
  venue: 'The Venue',
  venueNormalized: 'the-venue',
  city: 'Costa Mesa',
  score: 20,
  tier: 2,
  source: 'artist-audiodb',
  url: 'https://concerts.morperhaus.org/?scene=artists&artist=the-band',
}

const draft = (over: Partial<ApprovedSocialDraft> = {}): ApprovedSocialDraft => ({
  id: 'otd-2027-02-10',
  kind: 'on-this-day',
  hook: 'Twenty years ago today I saw The Band at The Venue.',
  caption: '20 years ago today I saw The Band at The Venue in Costa Mesa. It was the first time I saw them.',
  beats: [],
  shows: ['2007-02-10'],
  status: 'draft',
  passed: true,
  writtenOn: '2027-02-08',
  writer: 'w',
  judge: 'j',
  revisions: 0,
  judgement: null,
  proof: [],
  unresolved: [],
  lengths: {},
  approvedOn: '2027-02-09',
  ...over,
})

describe('publishing an On This Day draft', () => {
  it('accepts a passed, approved draft about that day\'s show, on the day', () => {
    expect(() => checkDraft(draft(), built, '2027-02-10')).not.toThrow()
  })

  it('refuses a draft the owner has not approved, and takes his approval of one edited by hand', () => {
    expect(() => checkDraft(draft({ approvedOn: undefined }), built, '2027-02-10')).toThrow('the owner has not approved')
    expect(() => checkDraft(draft({ passed: false }), built, '2027-02-10')).not.toThrow()
  })

  it('refuses any day but its own, because the copy says "today"', () => {
    expect(() => checkDraft(draft(), built, '2027-02-09')).toThrow('today is 2027-02-09')
    expect(() => checkDraft(draft(), built, '2027-02-11')).toThrow('today is 2027-02-11')
  })

  it('wants a draft for a day with several shows to be about all of them', () => {
    const several = { ...built, also: [{ showDate: '1991-02-10', age: 36, artist: 'Other Act', artistNormalized: 'other-act', venue: 'Other Room', city: 'Irvine' }] }
    expect(() => checkDraft(draft({ shows: ['2007-02-10', '1991-02-10'] }), several, '2027-02-10')).not.toThrow()
    expect(() => checkDraft(draft(), several, '2027-02-10')).toThrow('the shows for this day are 1991-02-10, 2007-02-10')
  })

  it('refuses a draft written about a different show, and a draft of another kind', () => {
    expect(() => checkDraft(draft({ shows: ['1999-02-10'] }), built, '2027-02-10')).toThrow('the show for this day is 2007-02-10')
    expect(() => checkDraft(draft({ kind: 'note' }), built, '2027-02-10')).toThrow('not an On This Day draft')
    expect(() => checkDraft(draft(), { ...built, slug: 'otd-2027-02-11' }, '2027-02-10')).toThrow('does not match')
  })

  it('carries the approved words onto the post and leaves out empty beats', () => {
    const post = toPost(draft(), built, 'public/og/on-this-day/otd-2027-02-10.png', '2027-02-10T16:00:00.000Z')
    expect(post.social).toEqual({ hook: draft().hook, caption: draft().caption, authoredAt: '2027-02-10T16:00:00.000Z' })
    expect(post).toMatchObject({ slug: 'otd-2027-02-10', showDate: '2007-02-10', cardPath: 'public/og/on-this-day/otd-2027-02-10.png', publishedAt: '2027-02-10T16:00:00.000Z' })
  })

  it('puts the post first in the store and replaces an earlier row for the same day', () => {
    const old = { slug: 'otd-2026-11-17', publishedAt: '2026-11-17T16:00:00.000Z' } as OnThisDayPost
    const stale = { slug: 'otd-2027-02-10', publishedAt: '2027-02-10T08:00:00.000Z' } as OnThisDayPost
    const post = toPost(draft(), built, 'c.png', '2027-02-10T16:00:00.000Z')
    const store = withPost({ generatedAt: 'x', posts: [stale, old] }, post, '2027-02-10T16:00:00.000Z')
    expect(store.posts.map(p => p.slug)).toEqual(['otd-2027-02-10', 'otd-2026-11-17'])
    expect(store.posts[0].publishedAt).toBe('2027-02-10T16:00:00.000Z')
  })
})
