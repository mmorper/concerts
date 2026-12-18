import { describe, it, expect } from 'vitest'
import {
  actsNamed,
  buildPost,
  buildLinks,
  pickImage,
  withPost,
  withSocial,
  assertSeeded,
  STORY_HOLD,
  type ApprovedDraft,
  type PublishConcert,
  type PublishSources, MAX_NAMED_LINKS } from '../../scripts/liner-notes/publish'
import { buildPayload } from '../../scripts/syndication/payload'
import type { LinerNotesData, LinerNotesPost } from '../../src/types/liner-notes'
import { artistDeepLink, setlistDeepLink, venueDeepLink } from '../../src/utils/deepLinks'

const concerts: PublishConcert[] = [
  { date: '1986-07-31', headliner: 'The Band', headlinerNormalized: 'the-band', venue: 'The Amphitheatre', venueNormalized: 'the-amphitheatre', cityState: 'Costa Mesa, California', attendedBy: 'me' },
  { date: '2026-07-31', headliner: 'Late Act', headlinerNormalized: 'late-act', venue: 'The Amphitheatre', venueNormalized: 'the-amphitheatre', cityState: 'Costa Mesa, California', attendedBy: 'both' },
  { date: '1987-06-30', headliner: 'The Band', headlinerNormalized: 'the-band', venue: 'The Racetrack', venueNormalized: 'the-racetrack', cityState: 'Tijuana, Mexico', attendedBy: 'wife' },
  { date: '2027-03-01', headliner: 'Next Act', headlinerNormalized: 'next-act', venue: 'The Racetrack', venueNormalized: 'the-racetrack', cityState: 'Tijuana, Mexico', attendedBy: 'me' },
]

const photo = (over: Partial<PublishSources['media'][number]> = {}): PublishSources['media'][number] => ({
  kind: 'image', url: '/images/shows/late-act/a.jpg', date: '2026-07-31', artist: 'Late Act', artistNormalized: 'late-act', order: 1, source: 'personal', ...over,
})

const existing = (over: Partial<LinerNotesPost> = {}): LinerNotesPost => ({
  id: 'venue-loyalty-x', slug: 'same-stage-forty-years-on', category: 'personal', temporality: 'evergreen',
  headline: 'An older note', prose: 'Older.', image: { url: '/x.jpg', alt: 'x', source: 'venue' },
  artists: [], venues: [], years: [2020], tags: [], deepLinks: [], relatedSlugs: [], score: 40, detector: 'venue-loyalty',
  publishedAt: '2026-01-01T00:00:00.000Z', ...over,
})

const sources = (over: Partial<PublishSources> = {}): PublishSources => ({
  concerts,
  media: [],
  venuesMetadata: { 'the-amphitheatre': { name: 'The Amphitheatre', manualPhotos: ['/images/venues/the-amphitheatre.jpg'] } },
  songsByDate: new Map([['2026-07-31', [{ name: 'Old Song', artist: 'late-act' }, { name: 'Intro', artist: 'late-act' }]]]),
  existingPosts: [],
  today: '2026-12-05',
  now: '2026-12-05T18:00:00.000Z',
  ...over,
})

const draft = (over: Partial<ApprovedDraft> = {}): ApprovedDraft => ({
  id: 'same-stage',
  headline: 'Same stage, forty years on',
  body: 'I saw The Band at The Amphitheatre in 1986.\n\nForty years later to the day I was back for Late Act.',
  shows: ['1986-07-31', '2026-07-31'],
  status: 'draft', passed: true, writtenOn: '2026-12-05', writer: 'w', judge: 'j', revisions: 0, judgement: null, unresolved: [],
  approvedOn: '2026-12-05',
  ...over,
} as ApprovedDraft)

describe('buildPost: what may be published', () => {
  it('refuses a draft the owner has not approved, even one the judge passed', () => {
    expect(() => buildPost(draft({ approvedOn: undefined, passed: true }), sources())).toThrow(/not approved/)
  })

  it('refuses a note that stands on a show he was not at', () => {
    expect(() => buildPost(draft({ shows: ['1986-07-31', '1987-06-30'] }), sources())).toThrow(/1987-06-30/)
  })

  it('refuses a note that stands on a show that has not happened', () => {
    expect(() => buildPost(draft({ shows: ['2027-03-01'] }), sources())).toThrow(/not happened/)
  })

  it('refuses a show the archive does not have, and a note on no show', () => {
    expect(() => buildPost(draft({ shows: ['1999-01-01'] }), sources())).toThrow(/not in the archive/)
    expect(() => buildPost(draft({ shows: [] }), sources())).toThrow(/no show/)
  })
})

describe('buildPost: the post', () => {
  it('carries the note as written, paragraphs included', () => {
    const post = buildPost(draft(), sources())
    expect(post.headline).toBe('Same stage, forty years on')
    expect(post.prose).toContain('\n\n')
    expect(post.id).toBe('story-same-stage')
    expect(post.detector).toBe('story')
    expect(post.artists).toEqual(['the-band', 'late-act'])
    expect(post.venues).toEqual(['the-amphitheatre'])
    expect(post.years).toEqual([1986, 2026])
    expect(post.publishedAt).toBe('2026-12-05T18:00:00.000Z')
  })

  it('cannot go out to social channels', () => {
    const post = buildPost(draft(), sources())
    expect(post.social).toBeUndefined()
    expect(post.doNotSyndicate).toBe(STORY_HOLD)
    const payload = buildPayload(post, { concerts: concerts as never, artistsMetadata: {}, venuesMetadata: {}, today: '2026-12-05' } as never)
    expect(payload.eligible).toBe(false)
  })

  it('takes a slug no other note has', () => {
    const post = buildPost(draft(), sources({ existingPosts: [existing()] }))
    expect(post.slug).toBe('same-stage-forty-years-on-2')
  })

  it('keeps its address, date and hold decision when published again', () => {
    const first = buildPost(draft(), sources())
    const released = { ...first, doNotSyndicate: undefined }
    const again = buildPost(draft({ headline: 'A better headline' }), sources({ existingPosts: [released], now: '2027-01-01T00:00:00.000Z' }))
    expect(again.slug).toBe(first.slug)
    expect(again.publishedAt).toBe(first.publishedAt)
    expect(again.headline).toBe('A better headline')
    expect(again.doNotSyndicate).toBeUndefined()
  })
})

describe('a note that replaces older ones', () => {
  const old = existing({ slug: 'an-older-note', publishedAt: '2026-12-05T00:00:00.000Z' })
  const neighbour = existing({ id: 'venue-loyalty-y', slug: 'a-neighbour', relatedSlugs: ['an-older-note', 'something-else'] })

  it('records the addresses it took over, and may take the day of a note it replaces', () => {
    const post = buildPost(draft({ replaces: ['an-older-note'] }), sources({ existingPosts: [old] }))
    expect(post.formerSlugs).toEqual(['an-older-note'])
    expect(post.slug).toBe('same-stage-forty-years-on')
    expect(() => buildPost(draft(), sources({ existingPosts: [old] }))).toThrow(/already has that day/)
  })

  it('takes the older notes out of the feed and repoints links to them', () => {
    const post = buildPost(draft({ replaces: ['an-older-note'] }), sources({ existingPosts: [old, neighbour] }))
    const feed = withPost({ posts: [old, neighbour], metadata: {} } as never, post)
    expect(feed.posts.map(p => p.slug).sort()).toEqual(['a-neighbour', 'same-stage-forty-years-on'])
    expect(feed.posts.find(p => p.slug === 'a-neighbour')!.relatedSlugs).toEqual(['same-stage-forty-years-on', 'something-else'])
  })

  it('keeps those addresses when published again', () => {
    const first = buildPost(draft({ replaces: ['an-older-note'] }), sources({ existingPosts: [old] }))
    const again = buildPost(draft(), sources({ existingPosts: [first] }))
    expect(again.formerSlugs).toEqual(['an-older-note'])
  })

  it('has no such field when it replaces nothing', () => {
    expect(buildPost(draft(), sources())).not.toHaveProperty('formerSlugs')
  })
})

describe('buildPost: the artists a note is filed under', () => {
  // A second night where the act the note is about played under someone else.
  const bill: PublishConcert[] = [
    { date: '2017-10-21', headliner: 'Zebulon Quill', headlinerNormalized: 'zebulon-quill', venue: 'The Playhouse', venueNormalized: 'the-playhouse', cityState: 'Washington, District of Columbia', attendedBy: 'both' },
    { date: '2023-07-21', headliner: 'Top Of The Bill', headlinerNormalized: 'top-of-the-bill', openers: ['The Hortense Five', 'Third Act'], venue: 'The Amphitheatre', venueNormalized: 'the-amphitheatre', cityState: 'Costa Mesa, California', attendedBy: 'both' },
  ]
  const from = (over: Partial<ApprovedDraft>) =>
    buildPost(draft({ shows: ['2017-10-21', '2023-07-21'], ...over }), sources({ concerts: bill, songsByDate: new Map() }))

  it('files a note about an opener under the opener, not under whoever headlined that night', () => {
    const post = from({
      headline: 'Zebulon Quill and The Hortense Five playing each other\'s songs',
      body: 'I saw Zebulon Quill at The Playhouse. Years later The Hortense Five played The Amphitheatre.',
    })
    expect(post.artists).toEqual(['zebulon-quill', 'the-hortense-five'])
  })

  it('lists every act the text names, headline first, in the order it names them, each once', () => {
    const post = from({
      headline: 'The Hortense Five, six years on',
      body: 'Third Act went on first, then The Hortense Five, on a bill under Top Of The Bill. I had seen Zebulon Quill before that.',
    })
    expect(post.artists).toEqual(['the-hortense-five', 'third-act', 'top-of-the-bill', 'zebulon-quill'])
  })

  it('leaves out a headliner the text never names', () => {
    const post = from({ headline: 'Two nights', body: 'The second was for The Hortense Five.' })
    expect(post.artists).toEqual(['the-hortense-five'])
  })

  it('falls back to the headliners of its nights when the text names no act', () => {
    const post = from({ headline: 'Two nights, six years apart', body: 'I went back.' })
    expect(post.artists).toEqual(['zebulon-quill', 'top-of-the-bill'])
  })

  it('agrees with the picture and the links about who the note names', () => {
    const text = 'The Hortense Five\nThey opened for Top Of The Bill.'
    expect(actsNamed(text, bill).map(a => a.slug)).toEqual(['the-hortense-five', 'top-of-the-bill'])
    expect(buildLinks(text, bill, new Map()).filter(l => l.type === 'artist').map(l => l.url)).toEqual([
      artistDeepLink('the-hortense-five'),
      artistDeepLink('top-of-the-bill'),
    ])
  })
})

describe('buildPost: the date a note carries', () => {
  it('is today unless he gives one', () => {
    expect(buildPost(draft(), sources()).publishedAt).toBe('2026-12-05T18:00:00.000Z')
  })

  it('can be placed earlier, on or after the newest show it tells of', () => {
    expect(buildPost(draft(), sources({ publishOn: '2026-07-31' })).publishedAt).toBe('2026-07-31T12:00:00.000Z')
    expect(buildPost(draft(), sources({ publishOn: '2026-09-21' })).publishedAt).toBe('2026-09-21T12:00:00.000Z')
  })

  it('cannot be dated before a show it tells of, or in the future, or with a non-date', () => {
    expect(() => buildPost(draft(), sources({ publishOn: '2026-07-30' }))).toThrow(/tells of a show on 2026-07-31/)
    expect(() => buildPost(draft(), sources({ publishOn: '2026-12-06' }))).toThrow(/future/)
    expect(() => buildPost(draft(), sources({ publishOn: 'last spring' }))).toThrow(/not a date/)
  })

  it('will not put two notes on one day, dated or not', () => {
    const other = { ...buildPost(draft(), sources({ publishOn: '2026-09-21' })), id: 'story-other', slug: 'other' }
    expect(() => buildPost(draft(), sources({ existingPosts: [other], publishOn: '2026-09-21' }))).toThrow(/already has that day/)
    expect(buildPost(draft(), sources({ existingPosts: [other], publishOn: '2026-09-22' })).publishedAt).toContain('2026-09-22')
    const today = { ...other, publishedAt: '2026-12-05T09:00:00.000Z' }
    expect(() => buildPost(draft(), sources({ existingPosts: [today] }))).toThrow(/already has that day/)
  })

  it('moves an already published note when he gives a new date', () => {
    const first = buildPost(draft(), sources())
    const moved = buildPost(draft(), sources({ existingPosts: [first], publishOn: '2026-09-21' }))
    expect(moved.publishedAt).toBe('2026-09-21T12:00:00.000Z')
    expect(moved.slug).toBe(first.slug)
  })
})

describe('pickImage', () => {
  const shows = concerts.slice(0, 2)

  it('uses his own photograph of the newest night that has one, with his byline', () => {
    const image = pickImage(shows, { media: [photo({ url: '/b.jpg', order: 2 }), photo({ url: '/hero.jpg', order: 3, hero: true })], venuesMetadata: {} }, 'h')
    expect(image).toMatchObject({ url: '/hero.jpg', source: 'show', shotOn: '2026-07-31', ref: 'late-act' })
    expect(image.credit).toBeTruthy()
  })

  it('is chosen from the nights the note names', () => {
    const post = buildPost(draft({ body: 'I saw The Band at The Amphitheatre in 1986 and went back there forty years later, to the day.' }), sources({ media: [photo()] }))
    // The only photograph is of Late Act, whom this text never names.
    expect(post.image.source).toBe('venue')
  })

  it('passes over a frame another note already runs under, when the night has another', () => {
    const media = [photo({ url: '/hero.jpg', hero: true, order: 1 }), photo({ url: '/b.jpg', order: 2 })]
    expect(pickImage(shows, { media, venuesMetadata: {} }, 'h', new Set(['/hero.jpg'])).url).toBe('/b.jpg')
    expect(pickImage(shows, { media: [media[0]], venuesMetadata: {} }, 'h', new Set(['/hero.jpg'])).url).toBe('/hero.jpg')
  })

  it('prefers the headliner over a marked frame of another act on the bill', () => {
    const image = pickImage(shows, { media: [photo({ url: '/support-hero.jpg', artistNormalized: 'support-act', hero: true, order: 1 }), photo({ url: '/headliner.jpg', order: 9 })], venuesMetadata: {} }, 'h')
    expect(image.url).toBe('/headliner.jpg')
  })

  it('does not run a note about the opener under the headliner\'s photograph', () => {
    const bill = shows.map(s => (s.date === '2026-07-31' ? { ...s, openers: ['Support Act'] } : s))
    const media = [photo({ url: '/headliner.jpg' }), photo({ url: '/support.jpg', artistNormalized: 'support-act', order: 5 })]
    expect(pickImage(bill, { media, venuesMetadata: {} }, 'Support Act came back').url).toBe('/support.jpg')
    // With only the headliner photographed, the venue is the honest picture.
    expect(pickImage(bill, { media: [photo()], venuesMetadata: sources().venuesMetadata }, 'Support Act came back')).toMatchObject({ source: 'venue' })
    // A headline that names no act leaves the choice as it was.
    expect(pickImage(bill, { media: [photo({ url: '/headliner.jpg' })], venuesMetadata: {} }, 'Forty years on').url).toBe('/headliner.jpg')
  })

  it('falls back to the venue the headline names before the newest night\'s', () => {
    const two = [concerts[0], { ...concerts[1], venue: 'The Other Place', venueNormalized: 'the-other-place' }]
    const venuesMetadata = { ...sources().venuesMetadata, 'the-other-place': (sources().venuesMetadata as Record<string, unknown>)['the-amphitheatre'] } as never
    expect(pickImage(two, { media: [], venuesMetadata }, 'A day at The Amphitheatre')).toMatchObject({ source: 'venue', ref: 'the-amphitheatre' })
    expect(pickImage(two, { media: [], venuesMetadata }, 'Forty years on')).toMatchObject({ source: 'venue', ref: 'the-other-place' })
  })

  it('never uses a photograph that is not his', () => {
    const image = pickImage(shows, { media: [photo({ source: 'press' })], venuesMetadata: sources().venuesMetadata }, 'h')
    expect(image.source).toBe('venue')
  })

  it('falls back to the venue, then to the placeholder', () => {
    expect(pickImage(shows, { media: [], venuesMetadata: sources().venuesMetadata }, 'h')).toMatchObject({ source: 'venue', ref: 'the-amphitheatre' })
    expect(pickImage(shows, { media: [], venuesMetadata: {} }, 'h').source).toBe('placeholder')
  })
})

describe('buildLinks', () => {
  const shows = concerts.slice(0, 2)
  const song = (name: string, artist: string) => ({ name, artist })
  const songs = new Map([['2026-07-31', [song('Old Song', 'late-act'), song('Intro', 'late-act')]], ['1986-07-31', [song('Old Song', 'the-band')]]])

  it('links what the text names, in the order it names them, then the setlists', () => {
    const links = buildLinks('Late Act played The Amphitheatre, where I once saw The Band.', shows, new Map([['2026-07-31', [song('Old Song', 'late-act')]]]))
    expect(links.map(l => l.url)).toEqual([
      artistDeepLink('late-act'),
      venueDeepLink('the-amphitheatre'),
      artistDeepLink('the-band'),
      setlistDeepLink('late-act', '2026-07-31'),
    ])
    expect(links[3].label).toBe('Late Act setlist, July 2026')
  })

  it('links a song the text names to the newest night it was played', () => {
    const links = buildLinks('They closed with Old Song.', shows, songs)
    expect(links[0]).toEqual({ label: 'Old Song', url: setlistDeepLink('late-act', '2026-07-31'), type: 'setlist' })
  })

  it('links an opener\'s song to the opener\'s set, not the headliner\'s', () => {
    const bill = new Map([['2026-07-31', [song('Support Song', 'support-act')]]])
    const links = buildLinks('Support Act played Support Song.', shows, bill)
    expect(links).toEqual([{ label: 'Support Song', url: setlistDeepLink('support-act', '2026-07-31'), type: 'setlist' }])
  })

  it('does not link a one-word song title, which may be an ordinary word', () => {
    expect(buildLinks('The Intro ran long.', shows, songs).map(l => l.label)).not.toContain('Intro')
  })

  it('makes setlist links for the nights the text names, not every night it stands on', () => {
    const links = buildLinks('I saw The Band.', shows, songs)
    expect(links.filter(l => l.label.includes('setlist,')).map(l => l.url)).toEqual([setlistDeepLink('the-band', '1986-07-31')])
  })

  it('gives each night with songs its own setlist link, newest first', () => {
    const links = buildLinks('Nothing named.', shows, songs)
    expect(links.map(l => l.url)).toEqual([setlistDeepLink('late-act', '2026-07-31'), setlistDeepLink('the-band', '1986-07-31')])
  })

  it('makes no setlist link for a night with no songs on record', () => {
    expect(buildLinks('The Band', shows, new Map()).map(l => l.type)).toEqual(['artist'])
  })

  it('always makes at least one link', () => {
    expect(buildLinks('Nothing named here.', shows, new Map())).toHaveLength(1)
  })
})

describe('withPost', () => {
  const data: LinerNotesData = {
    generatedAt: 'g', dataHash: 'h', posts: [existing()],
    metadata: { totalPosts: 1, totalGenerated: 9, averageScore: 40, lastPipelineRun: 'l', concertsAnalyzed: 3, feedUrl: 'f' },
  }

  it('files a backdated note among the older ones by its date', () => {
    const newer = existing({ id: 'newer', slug: 'newer', publishedAt: '2026-11-01T00:00:00.000Z' })
    const post = buildPost(draft(), sources({ existingPosts: [newer, ...data.posts], publishOn: '2026-08-15' }))
    const next = withPost({ ...data, posts: [newer, ...data.posts] }, post)
    expect(next.posts.map(p => p.id)).toEqual(['newer', 'story-same-stage', 'venue-loyalty-x'])
  })

  it('puts a new note first and counts it', () => {
    const post = buildPost(draft(), sources({ existingPosts: data.posts }))
    const next = withPost(data, post)
    expect(next.posts.map(p => p.id)).toEqual(['story-same-stage', 'venue-loyalty-x'])
    expect(next.metadata.totalPosts).toBe(2)
    expect(next.metadata.totalGenerated).toBe(9)
  })

  it('replaces a republished note where it stands', () => {
    const post = buildPost(draft(), sources())
    const once = withPost(data, post)
    const twice = withPost(once, { ...post, headline: 'Changed' })
    expect(twice.posts).toHaveLength(2)
    expect(twice.posts[0].headline).toBe('Changed')
  })
})

describe('links at the limit', () => {
  it('drops venues before acts when a note names more than it can link', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...concerts[0], date: `2001-01-${String(i + 1).padStart(2, '0')}`,
      headliner: `Act Number${i}`, headlinerNormalized: `act-number${i}`, openers: [],
      venue: `Hall Number${i}`, venueNormalized: `hall-number${i}`,
    }))
    const text = many.map(s => `${s.headliner} at ${s.venue}.`).join(' ')
    const links = buildLinks(text, many, new Map())
    expect(links.filter(l => l.type === 'artist')).toHaveLength(12)
    expect(links.filter(l => l.type === 'venue')).toHaveLength(MAX_NAMED_LINKS - 12)
    // The venues kept are the first named.
    expect(links.find(l => l.type === 'venue')!.label).toBe('Hall Number0')
  })
})

describe('links for a note about an act lower on the bill', () => {
  const shows = concerts.slice(0, 2).map(s => (s.date === '2026-07-31' ? { ...s, openers: ['Support Act'] } : s))
  const songs = new Map([['2026-07-31', [{ name: 'Old Song', artist: 'late-act' }, { name: 'Their Song', artist: 'support-act' }]]])

  it('links an opener the text names, and opens that act\'s set under the note', () => {
    const text = 'Support Act opened for Late Act at The Amphitheatre, and Support Act played Their Song.'
    const links = buildLinks(text, shows, songs)
    expect(links).toContainEqual(expect.objectContaining({ label: 'Support Act', type: 'artist' }))
    const footer = links.filter(l => l.label.includes(' setlist, '))
    expect(footer.map(l => l.label)).toEqual(['Support Act setlist, July 2026'])
    expect(footer[0].url).toContain('artist=support-act')
  })

  it('keeps the headliner\'s set when the note is about the headliner', () => {
    const footer = buildLinks('I saw Late Act at The Amphitheatre with Support Act.', shows, songs).filter(l => l.label.includes(' setlist, '))
    expect(footer.map(l => l.label)).toEqual(['Late Act setlist, July 2026'])
  })

  it('makes no setlist link when the act the note is about has no songs on record', () => {
    const onlyHeadliner = new Map([['2026-07-31', [{ name: 'Old Song', artist: 'late-act' }]]])
    const text = 'Support Act played under Late Act at The Amphitheatre. It was the third time I had seen Support Act.'
    expect(buildLinks(text, shows, onlyHeadliner).filter(l => l.type === 'setlist')).toEqual([])
  })

  it('takes the act the headline names as the one the note is about, however often the headliner comes up', () => {
    const onlyHeadliner = new Map([['2026-07-31', [{ name: 'Old Song', artist: 'late-act' }]]])
    const text = 'Support Act, under other bands\nThey played under Late Act at The Amphitheatre, and Late Act were on the same stage a year later.'
    expect(buildLinks(text, shows, onlyHeadliner).filter(l => l.type === 'setlist')).toEqual([])
  })
})

describe('assertSeeded', () => {
  const rows = (slug: string, ...platforms: string[]) => ({ entries: platforms.map(platform => ({ slug, platform })) })

  it('lets a note lose its hold only when the ledger has a row for it on every channel', () => {
    expect(() => assertSeeded('a-note', rows('a-note', 'bluesky', 'mastodon', 'instagram'))).not.toThrow()
    expect(() => assertSeeded('a-note', rows('another', 'bluesky', 'mastodon', 'instagram'))).toThrow(/Seed it first/)
    expect(() => assertSeeded('a-note', {})).toThrow(/Seed it first/)
  })

  it('refuses a note seeded on one channel only, and names the channels it is missing from', () => {
    expect(() => assertSeeded('a-note', rows('a-note', 'bluesky'))).toThrow(/for mastodon, instagram\. Seed it first/)
  })
})

describe('withSocial', () => {
  const post = { id: 'story-an-idea', headline: 'A note', doNotSyndicate: STORY_HOLD } as LinerNotesPost
  const social = (over = {}) => ({ id: 'note-an-idea', kind: 'note', hook: 'A hook.', caption: 'I saw The Band.', beats: [], approvedOn: '2026-12-06', ...over })

  it('puts approved copy on the note and lifts the story hold', () => {
    const next = withSocial(post, social(), '2026-12-06T00:00:00.000Z')
    expect(next.social).toEqual({ hook: 'A hook.', caption: 'I saw The Band.', authoredAt: '2026-12-06T00:00:00.000Z' })
    expect(next.doNotSyndicate).toBeUndefined()
    expect(withSocial(post, social({ beats: ['One.', 'Two.', 'Three.'] }), 'now').social?.beats).toHaveLength(3)
  })

  it('refuses copy the owner has not approved, copy for another note, and copy over the limits', () => {
    expect(() => withSocial(post, social({ approvedOn: undefined }), 'now')).toThrow('the owner has not approved this post')
    expect(() => withSocial(post, social({ id: 'note-another' }), 'now')).toThrow('is not the social draft for')
    expect(() => withSocial(post, social({ kind: 'on-this-day' }), 'now')).toThrow('is not the social draft for')
    expect(() => withSocial(post, social({ hook: 'x'.repeat(121) }), 'now')).toThrow('the hook is 121 characters')
    expect(() => withSocial(post, social({ caption: ' ' }), 'now')).toThrow('no hook or no caption')
  })

  it('keeps the card night the owner picked when new copy is approved', () => {
    const picked = { ...post, social: { hook: 'Old.', caption: 'Old.', authoredAt: 'then', cardNight: '1988-06-18' } } as LinerNotesPost
    expect(withSocial(picked, social(), 'now').social?.cardNight).toBe('1988-06-18')
    expect(withSocial(post, social(), 'now').social).not.toHaveProperty('cardNight')
  })

  it('keeps a hold placed for another reason', () => {
    expect(withSocial({ ...post, doNotSyndicate: 'the photo is being replaced' }, social(), 'now').doNotSyndicate).toBe('the photo is being replaced')
  })
})

describe('sources under a note', () => {
  const cite = { label: 'Example: The Band', url: 'https://example.org/the-band' }

  it('puts the pages its outside facts were checked on onto the post', () => {
    expect(buildPost(draft(), sources({ citations: [cite] })).sources).toEqual([cite])
  })

  it('leaves the field off a note with none', () => {
    expect(buildPost(draft(), sources())).not.toHaveProperty('sources')
    expect(buildPost(draft(), sources({ citations: [] }))).not.toHaveProperty('sources')
  })
})
