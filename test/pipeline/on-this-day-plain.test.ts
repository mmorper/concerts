import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inWords, plainSocial, venueName } from '../../scripts/on-this-day/plain'
import { autoPost, type ApprovedSocialDraft } from '../../scripts/on-this-day/publish'
import { attendedShows } from '../../scripts/on-this-day/brief'
import { buildPost, type BuildSources, type BuiltPost } from '../../scripts/on-this-day/build'
import { candidateForDay, isPublishable } from '../../scripts/on-this-day/detect'
import { CAPTION_MAX, HOOK_MAX } from '../../scripts/syndication/budgets'
import type { Concert } from '../../src/types/concert'

const NOW = '2027-02-10T08:12:00.000Z'

const show = (date: string, headliner: string, over: Partial<Concert> = {}): Concert =>
  ({
    id: `c-${date}`,
    date,
    headliner,
    headlinerNormalized: headliner.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    openers: [],
    venue: 'The Venue',
    venueNormalized: 'the-venue',
    city: 'Costa Mesa',
    attendedBy: 'me',
    ...over,
  }) as Concert

const built = (over: Partial<BuiltPost['post']> = {}): BuiltPost['post'] => ({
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
  ...over,
})

describe('the plain On This Day post', () => {
  it('says how long ago, who, where, and that it was the only time', () => {
    const post = plainSocial(built(), [show('2007-02-10', 'The Band')], NOW)
    expect(post).toEqual({
      hook: 'The Band at The Venue, twenty years ago today.',
      caption: 'Twenty years ago today I saw The Band for the only time, at The Venue in Costa Mesa.',
      authoredAt: NOW,
    })
  })

  it('counts every time the act was seen, opening slots included, and places this night among them', () => {
    const concerts = [
      show('2001-05-01', 'Someone Else', { openers: ['The Band'] }),
      show('2007-02-10', 'The Band'),
      show('2019-08-08', 'The Band'),
    ]
    expect(plainSocial(built(), concerts, NOW).caption).toBe('Twenty years ago today I saw The Band for the second of three times, at The Venue in Costa Mesa.')
    expect(plainSocial(built({ showDate: '2019-08-08', age: 8, day: '08-08' }), concerts, NOW).caption).toBe(
      'On this day in 2019 I saw The Band for the third and most recent time, at The Venue in Costa Mesa.',
    )
  })

  it('uses three opening shapes, chosen by the date and never by chance', () => {
    const concerts = [show('2007-02-10', 'The Band'), show('2006-02-10', 'The Band'), show('2005-02-10', 'The Band')]
    const at = (age: number) => plainSocial(built({ age, showDate: `${2027 - age}-02-10` }), concerts, NOW).caption
    expect(at(20)).toMatch(/^Twenty years ago today I saw The Band/)
    expect(at(21)).toMatch(/^On this day in 2006 I saw The Band/)
    expect(at(22)).toBe('Twenty-two years ago today I saw The Band at The Venue in Costa Mesa, the first of three times.')
    expect(at(20)).toBe(at(20))
  })

  it('turns the sentence round for a single sighting in the third shape, and drops the count past the tenth time', () => {
    const once = plainSocial(built({ age: 22, showDate: '2005-02-10' }), [show('2005-02-10', 'The Band')], NOW)
    expect(once.caption).toBe('I have seen The Band once, at The Venue in Costa Mesa, twenty-two years ago today.')
    const many = Array.from({ length: 12 }, (_, i) => show(`${1990 + i}-02-10`, 'The Band'))
    const eleventh = plainSocial(built({ age: 27, showDate: '2000-02-10' }), many, NOW)
    expect(eleventh.caption).toBe('On this day in 2000 I saw The Band at The Venue in Costa Mesa.')
  })

  it('says "the" before a venue that is spoken with it, in the caption, the hook and a list', () => {
    const bowl = { venue: 'Hollywood Bowl', venueNormalized: 'hollywood-bowl', city: 'Los Angeles' }
    const post = plainSocial(built(bowl), [show('2007-02-10', 'The Band')], NOW)
    expect(post.hook).toBe('The Band at the Hollywood Bowl, twenty years ago today.')
    expect(post.caption).toBe('Twenty years ago today I saw The Band for the only time, at the Hollywood Bowl in Los Angeles.')
    expect(venueName('9:30 Club')).toBe('the 9:30 Club')
    expect(venueName('The Coach House')).toBe('The Coach House')
    expect(venueName('Dodger Stadium')).toBe('Dodger Stadium')
    const listed = plainSocial(
      built({ also: [{ showDate: '1986-02-10', age: 41, artist: 'An Older Act', artistNormalized: 'an-older-act', venue: '9:30 Club', city: 'Washington' }] }),
      [show('2007-02-10', 'The Band')],
      NOW,
    )
    expect(listed.caption).toContain('An Older Act at the 9:30 Club in 1986')
  })

  it('names up to three openers and counts a longer bill', () => {
    const one = [show('2007-02-10', 'The Band', { openers: ['A', 'B'] })]
    expect(plainSocial(built(), one, NOW).caption).toMatch(/ A and B opened\.$/)
    const many = [show('2007-02-10', 'The Band', { openers: ['A', 'B', 'C', 'D', 'E'] })]
    expect(plainSocial(built(), many, NOW).caption).toMatch(/ There were five other acts on the bill\.$/)
  })

  it('does not repeat the city when the venue is named for it, and says "a year ago"', () => {
    const post = plainSocial(built({ venue: 'Costa Mesa Hall', age: 1, showDate: '2026-02-10', day: '02-11' }), [show('2026-02-10', 'The Band')], NOW)
    expect(post.caption).toBe('A year ago today I saw The Band for the only time, at Costa Mesa Hall.')
  })

  it('lists the shows on a day with several, oldest first, and says no more', () => {
    const post = plainSocial(
      built({ also: [{ showDate: '1986-02-10', age: 41, artist: 'An Older Act', artistNormalized: 'an-older-act', venue: 'The Hall', city: 'Irvine' }] }),
      [show('2007-02-10', 'The Band'), show('1986-02-10', 'An Older Act')],
      NOW,
    )
    expect(post.hook).toBe('On this day: two shows, 1986 to 2007.')
    expect(post.caption).toBe('On this day I saw An Older Act at The Hall in 1986 and The Band at The Venue in 2007.')
  })

  it('drops the opener sentence before it goes over the budget, and refuses a first sentence that is too long', () => {
    const long = 'An Opening Act With A Very Long Name Indeed'
    const post = plainSocial(built(), [show('2007-02-10', 'The Band', { openers: [long, `${long} Two`, `${long} Three`] })], NOW)
    expect(post.caption).toBe('Twenty years ago today I saw The Band for the only time, at The Venue in Costa Mesa.')
    expect(() => plainSocial(built({ venue: 'V'.repeat(CAPTION_MAX) }), [show('2007-02-10', 'The Band')], NOW)).toThrow(/over/)
  })

  it('writes numbers in words to ninety-nine', () => {
    expect([1, 12, 20, 41, 99, 100].map(inWords)).toEqual(['one', 'twelve', 'twenty', 'forty-one', 'ninety-nine', '100'])
  })
})

describe('what the scheduled run publishes', () => {
  const concerts = [show('2007-02-10', 'The Band')]
  const draft = (over: Partial<ApprovedSocialDraft> = {}): ApprovedSocialDraft => ({
    id: 'otd-2027-02-10', kind: 'on-this-day', hook: 'His hook.', caption: 'His caption.', beats: [], shows: ['2007-02-10'],
    status: 'draft', passed: true, writtenOn: '2027-02-08', writer: 'w', judge: 'j', revisions: 0, judgement: null, proof: [], unresolved: [], lengths: {},
    approvedOn: '2027-02-09', ...over,
  })

  it('uses the owner\'s approved draft when there is one', () => {
    const out = autoPost(built(), concerts, draft(), '2027-02-10', 'card.png', NOW)
    expect(out.words).toBe('approved')
    expect(out.post.social).toMatchObject({ hook: 'His hook.', caption: 'His caption.' })
  })

  it('uses the plain post when there is no draft', () => {
    const out = autoPost(built(), concerts, undefined, '2027-02-10', 'card.png', NOW)
    expect(out).toMatchObject({ words: 'plain', post: { cardPath: 'card.png', publishedAt: NOW, social: { caption: 'Twenty years ago today I saw The Band for the only time, at The Venue in Costa Mesa.' } } })
    expect(out.unused).toBeUndefined()
  })

  it('never sends a draft the owner has not approved, or one about another show: the plain post goes instead', () => {
    const unapproved = autoPost(built(), concerts, draft({ approvedOn: undefined }), '2027-02-10', 'card.png', NOW)
    expect(unapproved.words).toBe('plain')
    expect(unapproved.unused).toMatch(/has not approved/)
    expect(unapproved.post.social?.caption).not.toContain('His caption')
    const wrongShow = autoPost(built(), concerts, draft({ shows: ['1999-02-10'] }), '2027-02-10', 'card.png', NOW)
    expect(wrongShow.words).toBe('plain')
  })
})

describe('the plain post across the real archive', () => {
  const read = <T,>(f: string) => JSON.parse(readFileSync(join(__dirname, '../../public/data', f), 'utf8')) as T
  const today = '2026-12-06'
  const concerts = attendedShows(read<{ concerts: Concert[] }>('concerts.json').concerts, today)
  const sources: BuildSources = {
    artistsMetadata: read('artists-metadata.json'),
    venuesMetadata: read('venues-metadata.json'),
    linerNotes: read<{ posts: never[] }>('liner-notes.json').posts,
    mediaIndex: read('media-index.json'),
    concerts,
    datesWithSetlists: new Set(),
  }

  it('fits the budgets and reads as whole sentences on every day of the year that qualifies', () => {
    const captions: string[] = []
    for (let i = 0; i < 366; i++) {
      const d = new Date(`${today}T12:00:00Z`)
      d.setUTCDate(d.getUTCDate() + i)
      const day = candidateForDay(concerts, d)
      if (!day || day.deferred || !isPublishable(day)) continue
      const b = buildPost(day, sources)
      if (b.ineligible) continue
      const { hook, caption } = plainSocial(b.post, concerts, NOW)
      captions.push(caption)
      expect(caption.length, caption).toBeLessThanOrEqual(CAPTION_MAX)
      expect(hook.length, hook).toBeLessThanOrEqual(HOOK_MAX)
      for (const text of [hook, caption]) {
        expect(text).toMatch(/^[A-Z].*\.$/)
        expect(text).not.toMatch(/undefined|null|NaN| {2}|\s[.,]|—/)
      }
    }
    expect(captions.length).toBeGreaterThan(50)
    // No one sentence shape carries the year: each of the three is used, and none by more than half.
    const single = captions.filter(c => !c.startsWith('On this day I saw'))
    const shapes = [
      single.filter(c => /^On this day in \d{4} I saw/.test(c)).length,
      single.filter(c => /ago today I saw .+ for the /.test(c)).length,
      single.filter(c => /^I have seen .+ once,|, the [a-z]+ (of [a-z-]+ times|and most recent time)\./.test(c)).length,
    ]
    for (const n of shapes) {
      expect(n).toBeGreaterThan(5)
      expect(n).toBeLessThan(single.length / 2)
    }
    // Every venue the list says takes "the" is a real venue, so a renamed one cannot go stale unnoticed.
    const venues = Object.keys(read<Record<string, unknown>>('venues-metadata.json'))
    const plainSource = readFileSync(join(__dirname, '../../scripts/on-this-day/plain.ts'), 'utf8')
    const listed = plainSource.slice(plainSource.indexOf('TAKES_THE = new Set(['), plainSource.indexOf(']);')).match(/"[a-z0-9-]+"/g) ?? []
    expect(listed.length).toBeGreaterThan(20)
    for (const slug of listed) expect(venues, slug).toContain(slug.replace(/"/g, ''))
  })
})
