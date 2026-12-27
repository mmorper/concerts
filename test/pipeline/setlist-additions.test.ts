/**
 * Songs the owner heard that setlist.fm doesn't list, and what Now Spinning may say about
 * the partial sets they land in.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { applySetlistAdditions, readSetlistAdditions } from '../../scripts/utils/setlist-additions.ts'
import { buildIndex, readInputs } from '../../scripts/build-now-spinning-index.ts'
import { describe as describeTrack } from '../../workers/now-spinning/src/identify.ts'
import type { ActFile } from '../../workers/now-spinning/src/types.ts'

const entry = (set: { name?: string; encore?: number; song: { name: string }[] }[] | null, info?: string) => ({
  date: '1984-05-12',
  artistName: 'Thompson Twins',
  setlist: set && { sets: { set }, ...(info ? { info } : {}) },
})
const add = (...songs: string[]) => [{ date: '1984-05-12', artist: 'Thompson Twins', songs }]
const names = (e: ReturnType<typeof entry>) => e.setlist!.sets.set.map((s) => s.song.map((x) => x.name))

describe('applySetlistAdditions', () => {
  it('adds a missing song and marks the set partial', () => {
    const { entries } = applySetlistAdditions([entry([{ song: [{ name: 'Hold Me Now' }] }])], add('In the Name of Love'))
    expect(names(entries[0])).toEqual([['Hold Me Now', 'In the Name of Love']])
    expect(entries[0].setlist).toMatchObject({ partial: true, info: 'Setlist incomplete' })
  })

  it('fills an empty setlist.fm page', () => {
    expect(names(applySetlistAdditions([entry([])], add('Hold Me Now')).entries[0])).toEqual([['Hold Me Now']])
  })

  it('goes in the main set, never the encore, and keeps an existing note', () => {
    const { entries } = applySetlistAdditions([entry([{ song: [{ name: 'A' }] }, { encore: 1, song: [{ name: 'B' }] }], 'Rain')], add('C'))
    expect(names(entries[0])).toEqual([['A', 'C'], ['B']])
    expect(entries[0].setlist!.info).toBe('Rain. Setlist incomplete')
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

  const act = buildIndex(readInputs('public/data')).files['acts/thompson-twins.json'] as ActFile
  const track = (title: string) => describeTrack({ title, artist: 'Thompson Twins' }, act, [], { today: '2026-12-27' })

  it('counts the songs on the TV on every night they were heard', () => {
    expect(track('Hold Me Now')).toMatchObject({ screen: 'heard', count: { n: 3 } })
    expect(track('In the Name of Love')).toMatchObject({ screen: 'heard', count: { n: 2 } })
  })

  it('never says a song was not played on a night whose set is partial', () => {
    const unheard = track('A Song On No Setlist')
    expect(unheard.headline).not.toMatch(/never heard/)
    expect(act.nights.map((n) => [n.d, n.setlist])).toEqual([['1984-05-12', false], ['1985-11-02', false], ['2026-09-16', true]])
  })

  it('gives no place in the set on a partial night', () => {
    expect(act.songs.find((s) => s.n === 'Hold Me Now')!.at!.map((p) => !!p)).toEqual([false, false, true])
  })
})
