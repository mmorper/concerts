/**
 * The real enrichTopTracks() loop with iTunes stubbed, so a pinned artist ID is tested as
 * wired, not just listed: deleting the pin from ARTIST_ID_OVERRIDES fails here (QA on #882).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { enrichTopTracks } from '../../scripts/enrich-top-tracks'

const KING = 621747487 // Paul King's UK band

let dir: string
let apiUrls: string[]
const dataPath = (file: string) => path.join(dir, 'public', 'data', file)

/** iTunes as it answers: the band by ID, other acts' songs called "King" by name. */
const songs = (byId: boolean) =>
  Array.from({ length: 5 }, (_, i) => ({
    wrapperType: 'track',
    kind: 'song',
    trackName: byId ? `Song ${i}` : 'King',
    artistName: byId ? 'King' : 'Florence + the Machine',
    artistId: byId ? KING : 281070699,
    collectionName: byId ? 'Steps In Time' : 'Dance Fever',
    previewUrl: `https://audio.test/${i}.m4a`,
    trackTimeMillis: 180_000,
    artworkUrl100: 'https://img.test/100x100bb.jpg',
    trackViewUrl: 'https://music.test/track',
  }))

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top-tracks-loop-'))
  fs.mkdirSync(path.join(dir, 'public', 'data'), { recursive: true })
  apiUrls = []
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input)
    if (!url.startsWith('https://itunes.apple.com/')) {
      return new Response(null, { status: 200, headers: { 'content-type': 'audio/mp4' } })
    }
    apiUrls.push(url)
    const results = songs(url.includes(`/lookup?id=${KING}&`))
    return new Response(JSON.stringify({ resultCount: results.length, results }), { status: 200 })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('enrichTopTracks: a pinned artist', () => {
  it("looks King up by ID and stores the band's own songs", async () => {
    fs.writeFileSync(dataPath('concerts.json'), JSON.stringify({ concerts: [{ headliner: 'King', openers: [] }] }))

    await enrichTopTracks({ dryRun: false })

    expect(apiUrls).toHaveLength(1)
    expect(apiUrls[0]).toContain(`/lookup?id=${KING}&`)
    const { king } = JSON.parse(fs.readFileSync(dataPath('artists-top-tracks.json'), 'utf-8'))
    expect(king).toMatchObject({ resolvedVia: 'artist-id', itunesArtistId: KING })
    expect(king.tracks).toHaveLength(5)
  })
})
