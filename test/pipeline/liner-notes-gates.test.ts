import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { indoorWords, unknownNames, unsourcedRecollection, notAttended, venueSetting } from '../../scripts/liner-notes/gates'
import { resolveAttendance, ownerAttended } from '../../scripts/utils/attendance'

describe('attendance', () => {
  it('maps sheet cells to neutral values, never a name', () => {
    const cells = ['Mike', ' mike ', 'Zaphod', 'Mike, Zaphod', 'Zaphod & Mike', '', undefined, 'Zaphod']
    expect(resolveAttendance(cells, 'Mike').values).toEqual(['me', 'me', 'wife', 'both', 'both', undefined, undefined, 'wife'])
  })
  it('ignores other people in the cell and never stores them', () => {
    const cells = ['Mike, Zaphod', 'Zaphod', 'Mike, Trillian', 'Mike, Zaphod, Trillian, Ford', 'Zaphod, Ford', 'Mike and friends']
    const { values, unreadable } = resolveAttendance(cells, 'Mike')
    expect(values).toEqual(['both', 'wife', 'me', 'both', 'wife', 'me'])
    expect(unreadable).toEqual([])
  })
  it('leaves a cell unrecorded when it is not names, or names neither of the two', () => {
    const cells = ['Mike, Zaphod', 'Zaphod', '?', 'Mike (solo)', 'Trillian', 'Ford, Trillian']
    const { values, unreadable } = resolveAttendance(cells, 'Mike')
    expect(values).toEqual(['both', 'wife', undefined, undefined, undefined, undefined])
    expect(unreadable).toEqual([2, 3, 4, 5])
  })
  it('does not read unknown attendance as the owner being there', () => {
    expect(ownerAttended(undefined)).toBe(false)
    expect(ownerAttended('wife')).toBe(false)
    expect(ownerAttended('both')).toBe(true)
  })
  it('flags a show the owner missed and a show with no attendance recorded', () => {
    expect(notAttended([{ date: '1987-01-01', attendedBy: 'wife' }, { date: '1990-01-01', attendedBy: 'both' }, { date: '1991-01-01' }]).map(i => i.detail))
      .toEqual(['1987-01-01: the owner was not at this show', '1991-01-01: attendance is not recorded for this show'])
  })
})

describe('venue settings', () => {
  it('covers every venue in the archive', () => {
    const venues = Object.keys(JSON.parse(readFileSync('public/data/venues-metadata.json', 'utf8')))
    const listed = JSON.parse(readFileSync('data/venue-settings.json', 'utf8')).venues
    expect(venues.filter(v => !(v in listed))).toEqual([])
  })
  it('knows an amphitheatre from a club', () => {
    expect(venueSetting('irvine-meadows')).toBe('outdoor')
    expect(venueSetting('9-30-club')).toBe('indoor')
    expect(venueSetting('a-venue-added-tomorrow')).toBe('unsure')
  })
})

describe('indoor words', () => {
  it('rejects "room" for an amphitheatre or an unknown venue', () => {
    expect(indoorWords('More than any other room I have been to.', ['outdoor'])).toHaveLength(1)
    expect(indoorWords('The whole room sang.', ['unsure'])).toHaveLength(1)
    expect(indoorWords('The whole room sang.', ['indoor', 'outdoor'])).toHaveLength(1)
    expect(indoorWords('The whole room sang.', [])).toHaveLength(1)
  })
  it('allows it indoors, and leaves innocent words alone', () => {
    expect(indoorWords('The whole room sang.', ['indoor'])).toEqual([])
    expect(indoorWords('There was no room to move and we met in the hallway.', ['outdoor'])).toEqual([])
  })
})

describe('names', () => {
  const known = ['Adam Ant', 'Irvine Meadows', 'Irvine, California', 'Goody Two Shoes']
  it('flags a person who is not a performer', () => {
    expect(unknownNames('I went with my neighbor Zaphod to see Adam Ant at Irvine Meadows.', known).map(i => i.detail)).toEqual([
      expect.stringContaining('"Zaphod"'),
    ])
  })
  it('flags a name that opens a sentence', () => {
    expect(unknownNames('Zaphod drove us. Trillian and I went in.', known)).toHaveLength(2)
  })
  it('leaves ordinary sentence openers alone', () => {
    for (const t of ['Everything was loud.', 'Nobody knew it was the last tour.', 'Parking was a mess.', "Tonight's show was long.", 'Somebody brought a sign.', 'Dad drove us.'])
      expect(unknownNames(t, known), t).toEqual([])
  })
  it('passes acts, places, titles, months and sentence openers', () => {
    expect(unknownNames("Both nights were Saturdays. He played Let's Dance late.", [...known, "Let's Dance"])).toEqual([])
    expect(unknownNames("Adam Ant played Goody Two Shoes in March. My neighbor's brother drove us to Irvine.", known)).toEqual([])
  })
})

describe('recollection', () => {
  it('needs an owner interview behind it', () => {
    expect(unsourcedRecollection('I remember it being really cold.', false)).toHaveLength(1)
    expect(unsourcedRecollection('I remember it being really cold.', true)).toEqual([])
    expect(unsourcedRecollection('I saw them five times at this venue.', false)).toEqual([])
    for (const t of ['I remembered the rain.', "I'll always remember that night.", 'I never forgot that encore.', 'It gave me chills.', 'I was moved to tears.', 'We remember the rain.'])
      expect(unsourcedRecollection(t, false), t).toHaveLength(1)
  })
})
