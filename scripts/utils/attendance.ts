/**
 * Who went to a show, from the sheet's "who" column.
 *
 * The archive's notes are written in the first person, so a note may only say
 * "I saw" about a show the owner attended. The sheet records attendance by first
 * name; this turns that into a neutral value so no family name is ever stored
 * in generated data or reaches a prompt.
 *
 * Only the owner's name is known here. The other attendee is whoever the sheet
 * names most often besides the owner; that name is used for this run and never
 * written anywhere. A cell may list other people too (friends, family); they
 * are ignored and never stored. A cell that is not a list of bare names ("?",
 * "Mike (solo)"), or that names neither of the two, resolves to undefined
 * rather than a guess.
 */
export type AttendedBy = 'me' | 'wife' | 'both'

/** The owner's first name as it appears in the sheet. */
export const OWNER_NAME = process.env.ARCHIVE_OWNER_NAME ?? 'Mike'

/** A cell as a list of lower-cased names, or null if any part is not a bare name. */
function namesIn(raw: string | undefined): string[] | null {
  const parts = (raw ?? '')
    .split(/[,&/+]|\band\b/i)
    .map(n => n.trim().toLowerCase())
    .filter(Boolean)
  return parts.every(p => /^\p{L}+$/u.test(p)) ? parts : null
}

/**
 * Resolve every row's "who" cell at once. Returns one value per cell, in order,
 * and the cells that could not be read (for a warning; row numbers only).
 */
export function resolveAttendance(
  cells: Array<string | undefined>,
  ownerName = OWNER_NAME,
): { values: Array<AttendedBy | undefined>; unreadable: number[] } {
  const owner = ownerName.trim().toLowerCase()
  const parsed = cells.map(namesIn)
  const counts = new Map<string, number>()
  for (const names of parsed) for (const n of new Set(names ?? [])) if (n !== owner) counts.set(n, (counts.get(n) ?? 0) + 1)
  const other = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]

  const unreadable: number[] = []
  const values = parsed.map((names, i): AttendedBy | undefined => {
    if (names && names.length === 0) return undefined // blank: not recorded
    const set = new Set(names ?? [])
    if (set.has(owner)) return other !== undefined && set.has(other) ? 'both' : 'me'
    if (other !== undefined && set.has(other)) return 'wife'
    unreadable.push(i)
    return undefined
  })
  return { values, unreadable }
}

/** May a first-person note say "I was there"? Unknown attendance is not a yes. */
export function ownerAttended(attendedBy: AttendedBy | undefined): boolean {
  return attendedBy === 'me' || attendedBy === 'both'
}
