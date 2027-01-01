/**
 * The real enrichDiscography() loop, with MusicBrainz mocked — so the WIRING of
 * keepCachedReason() is tested, not just the rule. Dropping `pinned: !!correction`
 * at either call site, or skipping a guard, fails a case here (QA on #746).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const mb = vi.hoisted(() => ({
  searchArtist: vi.fn<(name: string) => Promise<string | null>>(),
  getDiscography: vi.fn<(mbid: string, name: string) => Promise<unknown[]>>(),
}))

vi.mock('../../scripts/utils/musicbrainz-client', () => ({
  MusicBrainzClient: class {
    searchArtist = mb.searchArtist
    getDiscography = mb.getDiscography
  },
}))
vi.mock('../../scripts/utils/backup', () => ({ createBackup: vi.fn() }))

import { enrichDiscography } from '../../scripts/enrich-discography'

const STALE = '2020-01-01T00:00:00.000Z'
const album = (title: string) => ({ title, releaseDate: '1982-01-01', coverAvailable: false })
const YAZOO = '42922db2-2e80-44b8-9cdf-0b3a6634c124' // yaz's pin in MBID_CORRECTIONS

let dir: string
const write = (file: string, data: unknown) =>
  fs.writeFileSync(path.join(dir, 'public', 'data', file), JSON.stringify(data))
const discography = () =>
  JSON.parse(fs.readFileSync(path.join(dir, 'public', 'data', 'discography.json'), 'utf-8'))

async function run(slug: string, name: string, cached: Record<string, unknown>) {
  write('artists-metadata.json', { [slug]: { name, normalizedName: slug, fetchedAt: STALE } })
  write('discography.json', {
    [slug]: { artistName: name, normalizedName: slug, cachedAt: STALE, fetchedAt: STALE, ...cached },
  })
  await enrichDiscography({ dryRun: false, force: false, artist: slug })
  return discography()[slug]
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enrich-loop-'))
  fs.mkdirSync(path.join(dir, 'public', 'data'), { recursive: true })
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  mb.searchArtist.mockReset()
  mb.getDiscography.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('enrichDiscography — re-fetching a stale record', () => {
  const held = { mbid: 'cached-mbid', albumCount: 2, albums: [album('A'), album('B')] }

  it('keeps the record when an unpinned search lands on a different artist', async () => {
    mb.searchArtist.mockResolvedValue('some-other-act')
    mb.getDiscography.mockResolvedValue([album('Wrong')])
    const rec = await run('some-band', 'Some Band', held)
    expect(rec.mbid).toBe('cached-mbid')
    expect(rec.albums).toHaveLength(2)
    expect(rec.cachedAt).not.toBe(STALE)
    expect(mb.getDiscography).not.toHaveBeenCalled()
  })

  it('lets a pinned MBID replace a record held under a different one', async () => {
    mb.getDiscography.mockResolvedValue([album('Upstairs at Eric’s'), album('You and Me Both'), album('Situation')])
    const rec = await run('yaz', 'Yaz', { ...held, mbid: 'the-unrelated-yaz' })
    expect(mb.searchArtist).not.toHaveBeenCalled()
    expect(rec.mbid).toBe(YAZOO)
    expect(rec.albums).toHaveLength(3)
  })

  it("fetches King's albums by pin, since the name search never returns the band", async () => {
    mb.getDiscography.mockResolvedValue([album('Steps in Time')])
    const rec = await run('king', 'King', { mbid: null, albumCount: 0, albums: [] })
    expect(mb.searchArtist).not.toHaveBeenCalled()
    expect(mb.getDiscography).toHaveBeenCalledWith('e6b770d2-4fb6-4416-8722-471717fdd41d', 'King')
    expect(rec.albums).toHaveLength(1)
  })

  it('keeps the record when search finds nothing', async () => {
    mb.searchArtist.mockResolvedValue(null)
    const rec = await run('some-band', 'Some Band', held)
    expect(rec.mbid).toBe('cached-mbid')
    expect(rec.albums).toHaveLength(2)
  })

  it('keeps the record when the same artist comes back with no albums', async () => {
    mb.searchArtist.mockResolvedValue('cached-mbid')
    mb.getDiscography.mockResolvedValue([])
    const rec = await run('some-band', 'Some Band', held)
    expect(rec.albums).toHaveLength(2)
  })

  it('replaces the record on an ordinary successful re-fetch', async () => {
    mb.searchArtist.mockResolvedValue('cached-mbid')
    mb.getDiscography.mockResolvedValue([album('A'), album('B'), album('C')])
    const rec = await run('some-band', 'Some Band', held)
    expect(rec.albums).toHaveLength(3)
  })
})
