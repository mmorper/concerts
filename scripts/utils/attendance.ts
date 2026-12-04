/**
 * Who went to a show, from the sheet's "who" column.
 *
 * The archive's notes are written in the first person, so a note may only say
 * "I saw" about a show the owner attended. The sheet records attendance by first
 * name; this turns that into a neutral value so no family name is ever stored
 * in generated data or reaches a prompt.
 */
export type AttendedBy = 'me' | 'wife' | 'both'

/** The owner's first name as it appears in the sheet. */
export const OWNER_NAME = process.env.ARCHIVE_OWNER_NAME ?? 'Mike'

/**
 * "Mike" → me; any other single name → wife; the owner plus anyone → both.
 * Empty or missing → undefined (unknown, which callers must not read as "me").
 */
export function parseAttendedBy(raw: string | undefined, ownerName = OWNER_NAME): AttendedBy | undefined {
  const names = (raw ?? '')
    .split(/[,&/+]|\band\b/i)
    .map(n => n.trim().toLowerCase())
    .filter(Boolean)
  if (names.length === 0) return undefined
  const owner = names.includes(ownerName.trim().toLowerCase())
  const others = names.some(n => n !== ownerName.trim().toLowerCase())
  if (owner && others) return 'both'
  return owner ? 'me' : 'wife'
}

/** May a first-person note say "I was there"? Unknown attendance is not a yes. */
export function ownerAttended(attendedBy: AttendedBy | undefined): boolean {
  return attendedBy === 'me' || attendedBy === 'both'
}
