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

/** Shown under the song on the site and in Ask, so it isn't credited to setlist.fm. */
export const ADDED_SONG_NOTE = 'Added from my own memory of the night'
/** setlist.fm's own wording for a set it has only part of. The site prints it above the songs. */
export const PARTIAL_NOTE = 'Setlist incomplete'

interface Song {
  name: string
  info?: string
}
interface Entry {
  date: string
  artistName: string
  setlist: { sets: { set: { song: Song[] }[] }; info?: string; partial?: boolean } | null
}

export function readSetlistAdditions(): SetlistAddition[] {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'setlist-additions.json'), 'utf-8')).additions
}

/** Returns new entries, plus the additions that found no setlist page to go on. */
export function applySetlistAdditions<T extends Entry>(
  entries: T[],
  additions: SetlistAddition[],
): { entries: T[]; unplaced: SetlistAddition[] } {
  const out = [...entries]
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
    const listed = new Set(sets.flatMap((s) => s.song ?? []).map((s) => foldSongTitle(s.name)))
    const missing = add.songs.filter((name) => !listed.has(foldSongTitle(name)))
    if (!missing.length) continue

    const songs = missing.map((name) => ({ name, info: ADDED_SONG_NOTE }))
    // Into the main set, not after an encore: where it came in the night isn't known.
    const set = sets.length
      ? sets.map((s, j) => (j === 0 ? { ...s, song: [...(s.song ?? []), ...songs] } : s))
      : [{ song: songs }]
    const info = !setlist.info
      ? PARTIAL_NOTE
      : /incomplete/i.test(setlist.info) ? setlist.info : `${setlist.info}. ${PARTIAL_NOTE}`
    out[i] = { ...out[i], setlist: { ...setlist, sets: { ...setlist.sets, set }, info, partial: true } }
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
