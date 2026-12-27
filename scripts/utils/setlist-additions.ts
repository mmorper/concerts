/**
 * Songs the owner heard that setlist.fm doesn't list (data/setlist-additions.json).
 *
 * Applied to every pre-fetch, forced or not, so they survive a refresh. A set that gains a
 * song is marked `partial`: setlist.fm was missing at least one song, so neither its length
 * nor the place of any song in it can be stated.
 *
 * Usage, after editing the file (no network, no API key):
 *   npm run apply:setlist-additions
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeArtistName } from '../../src/utils/normalize.js'
import { foldSongTitle } from './song-title.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export interface SetlistAddition {
  /** The show's date, YYYY-MM-DD. */
  date: string
  /** The act, as concerts.json bills it. */
  artist: string
  songs: string[]
}

/** Shown under the song on the site and in Ask, and how an added song is told from setlist.fm's. */
export const ADDED_SONG_NOTE = 'Added from my own memory of the night'

interface Song {
  name: string
  info?: string
  tape?: boolean
}
interface SongSet {
  encore?: number
  song: Song[]
}
interface Entry {
  date: string
  artistName: string
  setlist: { sets: { set: SongSet[] }; partial?: boolean } | null
}

export function readSetlistAdditions(): SetlistAddition[] {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'setlist-additions.json'), 'utf-8')).additions
}

/**
 * The entry as setlist.fm gave it. Additions are always taken out before anything else is
 * decided, so a corrected or deleted row leaves nothing behind, and an empty page that gained a
 * song here still counts as empty when the pre-fetch decides whether to ask setlist.fm again.
 */
export function withoutAdditions<T extends Entry>(entry: T): T {
  if (!entry.setlist?.partial) return entry
  const { partial: _partial, ...setlist } = entry.setlist
  const set = setlist.sets.set.flatMap((s) => {
    const song = s.song.filter((x) => x.info !== ADDED_SONG_NOTE)
    return song.length || !s.song.length ? [{ ...s, song }] : []
  })
  return { ...entry, setlist: { ...setlist, sets: { ...setlist.sets, set } } }
}

/** Returns new entries, plus the additions that found no setlist page to go on. */
export function applySetlistAdditions<T extends Entry>(
  entries: T[],
  additions: SetlistAddition[],
): { entries: T[]; unplaced: SetlistAddition[] } {
  const out = entries.map(withoutAdditions)
  const unplaced: SetlistAddition[] = []
  for (const add of additions) {
    const i = out.findIndex(
      (e) => e.date === add.date && normalizeArtistName(e.artistName) === normalizeArtistName(add.artist),
    )
    const setlist = out[i]?.setlist
    if (!setlist) {
      unplaced.push(add)
      continue
    }
    const sets = setlist.sets?.set ?? []
    // A tape entry is a recording played to the room, so it isn't the song being performed.
    const listed = new Set(sets.flatMap((s) => s.song ?? []).filter((s) => !s.tape).map((s) => foldSongTitle(s.name)))
    const songs: Song[] = []
    for (const name of add.songs) {
      const key = foldSongTitle(name)
      if (listed.has(key)) continue
      listed.add(key)
      songs.push({ name, info: ADDED_SONG_NOTE })
    }
    if (!songs.length) continue

    // Into the main set, never an encore: where it came in the night isn't known.
    const main = sets.findIndex((s) => !s.encore)
    const set = main < 0
      ? [{ song: songs }, ...sets]
      : sets.map((s, j) => (j === main ? { ...s, song: [...(s.song ?? []), ...songs] } : s))
    out[i] = { ...out[i], setlist: { ...setlist, sets: { ...setlist.sets, set }, partial: true } }
  }
  return { entries: out, unplaced }
}

export function warnUnplaced(unplaced: SetlistAddition[]): void {
  for (const a of unplaced) {
    console.warn(`⚠️  data/setlist-additions.json: no setlist page for ${a.artist} on ${a.date}; not added: ${a.songs.join(', ')}`)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const cachePath = path.join(ROOT, 'public', 'data', 'setlists-cache.json')
  const cache = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
  const { entries, unplaced } = applySetlistAdditions(cache.entries as Entry[], readSetlistAdditions())
  fs.writeFileSync(cachePath, JSON.stringify({ ...cache, entries }, null, 2))
  warnUnplaced(unplaced)
  if (unplaced.length) process.exitCode = 1
}
