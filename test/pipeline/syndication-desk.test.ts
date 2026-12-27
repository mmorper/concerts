import { describe, expect, it } from 'vitest'
import { deriveDesk, type DraftLite } from '../../scripts/syndication/desk'
import type { SyndicationLedger } from '../../scripts/syndication/types'
import type { LinerNotesPost } from '../../src/types/liner-notes'

const post = (slug: string, publishedAt: string, over: Partial<LinerNotesPost> = {}): LinerNotesPost =>
  ({ id: `story-${slug}`, slug, headline: `About ${slug}`, publishedAt, ...over }) as LinerNotesPost

const rows = (slug: string, status: 'seeded' | 'posted' | 'retracted', postedAt?: string) =>
  ['bluesky', 'mastodon'].map(platform => ({ slug, platform, status, postedAt }))

const ledgerOf = (...entries: unknown[][]): SyndicationLedger => ({ version: 1, entries: entries.flat() }) as unknown as SyndicationLedger

// Sunday 6 December 2026, mid-morning in Los Angeles.
const NOW = new Date('2026-12-06T18:00:00Z')

const desk = (over: Partial<Parameters<typeof deriveDesk>[0]> = {}) =>
  deriveDesk({
    posts: [],
    ledger: ledgerOf(),
    eligible: p => !p.doNotSyndicate,
    latestShow: () => undefined,
    noteDrafts: [],
    socialDrafts: [],
    publishedOnThisDay: [],
    now: NOW,
    ...over,
  })

describe('the queue', () => {
  const posts = [
    post('older', '2026-01-15T00:00:00Z'),
    post('newer', '2026-03-08T00:00:00Z'),
    post('held', '2026-02-01T00:00:00Z', { doNotSyndicate: 'no social post yet' }),
    post('held-unseeded', '2026-02-02T00:00:00Z', { doNotSyndicate: 'no social post yet' }),
    post('already-out', '2026-01-01T00:00:00Z'),
    post('pulled', '2026-01-02T00:00:00Z', { doNotSyndicate: 'taken down' }),
  ]
  const ledger = ledgerOf(
    rows('older', 'seeded'), rows('newer', 'seeded'), rows('held', 'seeded'),
    rows('already-out', 'posted', '2026-11-01T20:00:00Z'), rows('pulled', 'retracted'),
  )

  it('lists the notes cleared to post, oldest first, each on its own planned day, never a Monday', () => {
    const { queue } = desk({ posts, ledger })
    expect(queue.map(q => q.slug)).toEqual(['older', 'newer'])
    expect(queue[0].headline).toBe('About older')
    expect(queue[0].day >= '2026-12-06').toBe(true)
    expect(queue[1].day > queue[0].day).toBe(true)
    for (const q of queue) expect(new Date(`${q.day}T00:00:00Z`).getUTCDay()).not.toBe(1)
  })

  it('counts the notes that have never gone out and are not cleared to, seeded or not', () => {
    // "pulled" went out once and was taken down: it is not waiting for anything.
    expect(desk({ posts, ledger }).heldOnSite).toBe(2)
  })

  it('is empty when nothing is seeded', () => {
    expect(desk({ posts, ledger: ledgerOf() }).queue).toEqual([])
  })
})

describe('waiting on the owner', () => {
  const noteDrafts: DraftLite[] = [
    { id: 'a-new-note', headline: 'A new note', status: 'draft', passed: true },
    { id: 'failed-note', headline: 'A headline that failed the name check', status: 'draft', passed: false },
    { id: 'approved-note', headline: 'Approved', status: 'draft', approvedOn: '2026-12-05' },
    { id: 'published-note', headline: 'Published', status: 'published' },
  ]
  const socialDrafts: DraftLite[] = [
    { id: 'note-on-the-site', kind: 'note' },
    { id: 'note-a-new-note', kind: 'note' },
    { id: 'note-unknown', kind: 'note' },
    { id: 'note-failed-note', kind: 'note' },
    { id: 'note-done', kind: 'note', approvedOn: '2026-12-05' },
    { id: 'otd-2026-12-05', kind: 'on-this-day' },
    { id: 'otd-2026-12-06', kind: 'on-this-day', approvedOn: '2026-12-01' },
    { id: 'otd-2026-12-09', kind: 'on-this-day', approvedOn: '2026-12-05' },
    { id: 'otd-2026-12-21', kind: 'on-this-day' },
  ]
  const posts = [post('whatever', '2026-11-01T00:00:00Z', { id: 'story-on-the-site', headline: 'On the site' })]

  it('names every unapproved draft by its headline, and On This Day by its day', () => {
    expect(desk({ posts, noteDrafts, socialDrafts }).waiting).toEqual([
      { kind: 'note', label: 'A new note' },
      { kind: 'note', label: 'a draft that did not pass its checks' },
      { kind: 'social', label: 'On the site' },
      { kind: 'social', label: 'A new note' },
      { kind: 'social', label: 'a note not yet on the site' },
      { kind: 'social', label: 'a note not yet on the site' },
      { kind: 'on-this-day', label: '2026-12-21' },
    ])
  })

  it('never writes a headline that failed its checks, or a draft id, into the file', () => {
    const text = JSON.stringify(desk({ posts, noteDrafts, socialDrafts }))
    expect(text).not.toContain('failed the name check')
    expect(text).not.toContain('failed-note')
    expect(text).not.toContain('unknown')
  })

  it('lists the days with an approved On This Day post still to publish, and drops days that have passed or gone out', () => {
    expect(desk({ socialDrafts }).onThisDayReady).toEqual(['2026-12-06', '2026-12-09'])
    expect(desk({ socialDrafts, publishedOnThisDay: ['otd-2026-12-06'] }).onThisDayReady).toEqual(['2026-12-09'])
  })
})

describe('what went out', () => {
  it('lists a note once, at the first channel\'s time, and leaves out On This Day and anything older than two weeks', () => {
    const ledger = ledgerOf(
      [{ slug: 'a-note', platform: 'mastodon', status: 'posted', postedAt: '2026-12-04T19:20:00Z' }],
      [{ slug: 'a-note', platform: 'bluesky', status: 'posted', postedAt: '2026-12-04T19:07:00Z' }],
      rows('otd-2026-12-03', 'posted', '2026-12-03T14:00:00Z'),
      rows('long-ago', 'posted', '2026-11-01T20:00:00Z'),
      rows('queued', 'seeded'),
    )
    expect(desk({ posts: [post('a-note', '2026-01-15T00:00:00Z')], ledger }).posted).toEqual([
      { slug: 'a-note', headline: 'About a-note', at: '2026-12-04T19:07:00Z', channels: ['mastodon', 'bluesky'] },
    ])
  })

  it('lists every post per channel, On This Day included, oldest first, and leaves out anything older than two weeks', () => {
    const ledger = ledgerOf(
      [{ slug: 'a-note', platform: 'mastodon', status: 'posted', postedAt: '2026-12-04T19:20:00Z' }],
      [{ slug: 'a-note', platform: 'bluesky', status: 'posted', postedAt: '2026-12-04T19:07:00Z' }],
      rows('otd-2026-12-03', 'posted', '2026-12-03T14:00:00Z'),
      rows('long-ago', 'posted', '2026-11-01T20:00:00Z'),
      rows('pulled', 'retracted'),
      rows('queued', 'seeded'),
    )
    expect(desk({ posts: [post('a-note', '2026-01-15T00:00:00Z')], ledger }).deliveries).toEqual([
      { slug: 'otd-2026-12-03', channel: 'bluesky', at: '2026-12-03T14:00:00Z' },
      { slug: 'otd-2026-12-03', channel: 'mastodon', at: '2026-12-03T14:00:00Z' },
      { slug: 'a-note', channel: 'bluesky', at: '2026-12-04T19:07:00Z' },
      { slug: 'a-note', channel: 'mastodon', at: '2026-12-04T19:20:00Z' },
    ])
  })

  it('lists a video as a delivery, not as a liner note', () => {
    const out = desk({ ledger: ledgerOf(rows('reel-now-spinning', 'posted', '2026-12-04T19:07:00Z')) })
    expect(out.posted).toEqual([])
    expect(out.deliveries).toHaveLength(2)
  })

  it('passes the channels and their pause state through, and writes none when given none', () => {
    const channels = [{ channel: 'bluesky', paused: false, configured: true }, { channel: 'mastodon', paused: true, configured: false }]
    expect(desk({ channels }).channels).toEqual(channels)
    expect(desk().channels).toEqual([])
  })
})
