/**
 * Songs the owner heard that setlist.fm doesn't list, and what Now Spinning may say about
 * the partial sets they land in.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { canReuseCachedSetlist } from '../../scripts/prefetch-setlists.ts'
import { applySetlistAdditions, readSetlistAdditions, withoutAdditions } from '../../scripts/utils/setlist-additions.ts'
import { buildIndex, readInputs } from '../../scripts/build-now-spinning-index.ts'
import { describe as describeTrack } from '../../workers/now-spinning/src/identify.ts'
import type { ActFile } from '../../workers/now-spinning/src/types.ts'

const entry = (set: { name?: string; encore?: number; song: { name: string; tape?: boolean }[] }[] | null) => ({
  date: '1984-05-12',
  artistName: 'Thompson Twins',
  setlist: set && { sets: { set } },
})
const add = (...songs: string[]) => [{ date: '1984-05-12', artist: 'Thompson Twins', songs }]
const names = (e: ReturnType<typeof entry>) => e.setlist!.sets.set.map((s) => s.song.map((x) => x.name))

describe('applySetlistAdditions', () => {
  it('adds a missing song and marks the set partial', () => {
    const { entries } = applySetlistAdditions([entry([{ song: [{ name: 'Hold Me Now' }] }])], add('In the Name of Love'))
    expect(names(entries[0])).toEqual([['Hold Me Now', 'In the Name of Love']])
    expect(entries[0].setlist).toMatchObject({ partial: true })
  })

  it('fills an empty setlist.fm page', () => {
    expect(names(applySetlistAdditions([entry([])], add('Hold Me Now')).entries[0])).toEqual([['Hold Me Now']])
  })

  it('goes in the main set, never the encore, even when only the encore is listed', () => {
    const encore = { encore: 1, song: [{ name: 'B' }] }
    expect(names(applySetlistAdditions([entry([{ song: [{ name: 'A' }] }, encore])], add('C')).entries[0])).toEqual([['A', 'C'], ['B']])
    expect(names(applySetlistAdditions([entry([encore])], add('C')).entries[0])).toEqual([['C'], ['B']])
  })

  it('adds a song listed only as tape, and a repeated title once', () => {
    const { entries } = applySetlistAdditions([entry([{ song: [{ name: 'Lies', tape: true }] }])], add('Lies', 'Lies'))
    expect(names(entries[0])).toEqual([['Lies', 'Lies']])
  })

  it('leaves nothing behind when a row is corrected or deleted', () => {
    const before = [entry([])]
    const typo = applySetlistAdditions(before, add('Lise')).entries
    expect(names(applySetlistAdditions(typo, add('Lies')).entries[0])).toEqual([['Lies']])
    expect(applySetlistAdditions(typo, []).entries).toEqual(before)
  })

  it("doesn't stop a recent empty page being asked about again", () => {
    const added = applySetlistAdditions([{ ...entry([]), fetchedAt: '1984-05-14T00:00:00Z' }], add('Lies')).entries[0]
    expect(canReuseCachedSetlist(withoutAdditions(added) as never)).toBe(false)
  })

  it('leaves a set alone once setlist.fm lists the song, and is safe to run twice', () => {
    const listed = [entry([{ song: [{ name: 'Hold Me Now' }] }])]
    expect(applySetlistAdditions(listed, add('hold me now')).entries).toEqual(listed)
    const once = applySetlistAdditions(listed, add('Lies')).entries
    expect(applySetlistAdditions(once, add('Lies')).entries).toEqual(once)
  })

  it('reports an addition with no setlist page rather than dropping it silently', () => {
    expect(applySetlistAdditions([entry(null)], add('Lies')).unplaced).toHaveLength(1)
  })
})

describe('the shipped archive', () => {
  const cache = JSON.parse(readFileSync('public/data/setlists-cache.json', 'utf-8'))

  it('already carries every addition', () => {
    const { entries, unplaced } = applySetlistAdditions(cache.entries, readSetlistAdditions())
    expect(unplaced).toEqual([])
    expect(entries).toEqual(cache.entries)
  })

  const inputs = readInputs('public/data')
  const acts = Object.values(buildIndex(inputs).files).filter((f): f is ActFile => 'nights' in (f as object))

  // A night setlist.fm has since completed is no longer partial, so each check is per night.
  for (const { date, artist, songs } of readSetlistAdditions()) {
    const act = acts.find((a) => a.names.includes(artist))!
    const night = act.nights.findIndex((n) => n.d === date)
    const track = (title: string) => describeTrack({ title, artist }, act, [], { today: '9999-12-31' })

    it.each(songs)(`counts "%s" on the TV for ${date}`, (title) => {
      const song = act.songs.find((s) => s.k.includes(title.toLowerCase().replace(/[^a-z0-9]/g, '')) || s.n === title)!
      expect(song.on).toContain(night)
      expect(track(title)).toMatchObject({ screen: 'heard', count: { n: song.on.length } })
    })

    // From the cache, not the index, so an index that lost the flag fails rather than skips.
    const partial = inputs.setlists.find((s) => s.date === date && s.artistName === artist)!.setlist!.partial
    it.runIf(partial)(`claims nothing more about ${date} than the songs it has`, () => {
      expect(act.nights[night]).toMatchObject({ setlist: false, partial: true })
      for (const s of act.songs) if (s.on.includes(night)) expect(s.at![s.on.indexOf(night)]).toBeNull()
      const unheard = track('A Song On No Setlist')
      expect(unheard.headline).not.toMatch(/never heard/)
      expect(unheard.lines.join(' ')).toMatch(/no full setlist/)
    })
  }
})
