import { describe, it, expect } from 'vitest'
import { gatherLeads, eligibleConcerts, todayIn, type LeadConcert, type LeadSetlist } from '../../scripts/liner-notes/leads'
import {
  proposeStories,
  checkProposals,
  buildPrompt,
  PROPOSE_MODEL,
  PROPOSE_FALLBACK_MODEL,
  citationsOf,
  factText,
} from '../../scripts/liner-notes/propose'

const TODAY = '2026-12-01'

function concert(date: string, headliner: string, venue: string, extra: Partial<LeadConcert> = {}): LeadConcert {
  return {
    date,
    headliner,
    venue,
    venueNormalized: venue.toLowerCase().replace(/\s+/g, '-'),
    cityState: 'Somewhere, California',
    attendedBy: 'me',
    ...extra,
  }
}

function setlist(date: string, artistName: string, songs: Array<Record<string, unknown>>): LeadSetlist {
  return { date, artistName, setlist: { sets: { set: [{ song: songs }] } } }
}

const CONCERTS: LeadConcert[] = [
  concert('1986-07-31', 'The Band', 'The Amphitheatre'),
  concert('1987-06-30', 'The Band', 'The Racetrack', { attendedBy: 'wife' }),
  concert('1990-03-01', 'Other Act', 'The Club', { openers: ['Support Act'] }),
  concert('2022-10-28', 'The Singer', 'The Bowl', { attendedBy: 'both' }),
  concert('2024-05-01', 'Unrecorded Act', 'The Club', { attendedBy: undefined }),
  concert('2026-07-31', 'Late Act', 'The Amphitheatre'),
  concert('2026-11-11', 'New Act', 'The Garden', { openers: ['Support Act'] }),
  concert('2027-04-23', 'Future Act', 'The Club'),
]

const SETLISTS: LeadSetlist[] = [
  setlist('2022-10-28', 'The Singer', [
    { name: 'Old Song', cover: { name: 'The Band' } },
    { name: 'Intro', tape: true, cover: { name: 'The Band' } },
    { name: 'Duet', with: { name: 'Other Act' } },
  ]),
  setlist('1987-06-30', 'The Band', [{ name: 'Old Song', with: { name: 'A Guest' } }]),
]

const input = { concerts: CONCERTS, setlists: SETLISTS, photos: [{ date: '2026-11-11', source: 'personal' }], today: TODAY }

describe('story leads', () => {
  it('uses only past shows the owner attended', () => {
    expect(eligibleConcerts(CONCERTS, TODAY).map(c => c.date)).toEqual([
      '1986-07-31', '1990-03-01', '2022-10-28', '2026-07-31', '2026-11-11',
    ])
    const cited = new Set(gatherLeads(input).flatMap(l => l.shows))
    for (const date of ['1987-06-30', '2024-05-01', '2027-04-23']) expect(cited.has(date)).toBe(false)
  })

  it('does not count tonight\'s show, or tomorrow\'s seen from a UTC clock, as over', () => {
    const tonight = [concert('2026-11-11', 'New Act', 'The Garden')]
    expect(eligibleConcerts(tonight, '2026-11-11')).toEqual([])
    expect(eligibleConcerts(tonight, '2026-11-12')).toHaveLength(1)
    // 5pm on March 9 in California is already March 10 in UTC.
    expect(todayIn('America/Los_Angeles', new Date('2027-03-10T01:00:00Z'))).toBe('2027-03-09')
  })

  it('finds the same date at the same venue', () => {
    const lead = gatherLeads(input).find(l => l.kind === 'same-date')!
    expect(lead.shows).toEqual(['1986-07-31', '2026-07-31'])
    expect(lead.summary).toContain('all at The Amphitheatre')
  })

  it('links a performer to the act whose songs they played, leaving out the show the owner missed', () => {
    const lead = gatherLeads(input).find(l => l.kind === 'act-family')!
    expect(lead.summary).toContain('The Singer played 1 song(s) credited to The Band (Old Song)')
    expect(lead.shows).toEqual(['1986-07-31', '2022-10-28'])
  })

  it('records a guest, and no guest from a show the owner missed', () => {
    const guests = gatherLeads(input).filter(l => l.kind === 'guest')
    expect(guests).toHaveLength(1)
    expect(guests[0].summary).toContain('Other Act joined The Singer on 2022-10-28 for Duet')
    expect(guests[0].summary).toContain('also on the bill on 1990-03-01')
  })

  it('describes what a recent show added', () => {
    const recent = gatherLeads(input).filter(l => l.kind === 'new-show')
    expect(recent.map(l => l.shows[0])).toEqual(['2026-11-11'])
    expect(recent[0].summary).toContain('no setlist yet; 1 of my photos; first show at The Garden; seen before: Support Act')
  })

  it('finds nothing when no attendance is recorded', () => {
    const unrecorded = CONCERTS.map(c => ({ ...c, attendedBy: undefined }))
    expect(gatherLeads({ ...input, concerts: unrecorded })).toEqual([])
  })
})

const draft = (over: Record<string, unknown> = {}) => ({
  title: 'Same stage, forty years on',
  finding: 'I saw The Band at The Amphitheatre on July 31, 1986 and Late Act there on July 31, 2026.',
  shows: ['1986-07-31', '2026-07-31'],
  overlap: '',
  questions: ['Did you know it was the anniversary?'],
  toCheck: [],
  ...over,
})

function fakeClient(replies: Array<{ stop_reason: string; proposals?: unknown[] }>) {
  const calls: Array<Record<string, any>> = []
  const client = {
    messages: {
      create: async (params: Record<string, any>) => {
        calls.push(params)
        const reply = replies[calls.length - 1]
        return {
          stop_reason: reply.stop_reason,
          content: reply.proposals ? [{ type: 'text', text: JSON.stringify({ proposals: reply.proposals }) }] : [],
        }
      },
    },
  }
  return { client: client as any, calls }
}

describe('story proposals', () => {
  const allowed = new Set(['1986-07-31', '2026-07-31'])

  it('drops a proposal that cites a show the owner was not at', () => {
    const { kept, dropped } = checkProposals(
      [draft(), draft({ title: 'The racetrack', shows: ['1987-06-30'] }), draft({ title: 'Nothing', shows: [] })],
      allowed, new Set(), TODAY,
    )
    expect(kept.map(p => p.id)).toEqual(['same-stage-forty-years-on'])
    expect(dropped).toEqual([
      '"The racetrack": cites 1987-06-30, not a past show the owner attended',
      '"Nothing": rests on no show',
    ])
  })

  it('drops a proposal whose text mentions a year none of its shows fall in', () => {
    const { kept, dropped } = checkProposals(
      [draft({ finding: 'I saw The Band there in 1986 and 2026, and at The Racetrack in 1987.' })],
      allowed, new Set(), TODAY,
    )
    expect(kept).toEqual([])
    expect(dropped).toEqual(['"Same stage, forty years on": mentions 1987, a year of none of its shows'])
  })

  it('keeps two questions at most and never repeats an earlier idea', () => {
    const { kept, dropped } = checkProposals(
      [draft({ questions: ['One?', ' ', 'Two?', 'Three?'] }), draft()],
      allowed, new Set(), TODAY,
    )
    expect(kept[0].questions).toEqual(['One?', 'Two?'])
    expect(kept[0]).toMatchObject({ status: 'proposed', proposedOn: TODAY })
    expect(dropped).toEqual(['"Same stage, forty years on": already proposed'])
    expect(checkProposals([draft()], allowed, new Set(['same-stage-forty-years-on']), TODAY).kept).toEqual([])
  })

  it('tells the model what is already written or proposed', () => {
    const prompt = buildPrompt([{ kind: 'guest', summary: 'A guest walked on.', shows: [] }], ['An existing note'], TODAY)
    expect(prompt).toContain('- An existing note')
    expect(prompt).toContain('- [guest] A guest walked on.')
  })

  it('asks the model once and checks what comes back', async () => {
    const { client, calls } = fakeClient([{ stop_reason: 'end_turn', proposals: [draft(), draft({ title: 'Next year', shows: ['2027-04-23'] })] }])
    const result = await proposeStories({ ...input, existingNotes: ['An existing note'], earlier: [], client })
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe(PROPOSE_MODEL)
    expect(calls[0].thinking).toBeUndefined()
    expect(calls[0].output_config.format.type).toBe('json_schema')
    expect(result.proposals.map(p => p.title)).toEqual(['Same stage, forty years on'])
    expect(result.dropped).toHaveLength(1)
  })

  it('tries the second model once when the first declines', async () => {
    const { client, calls } = fakeClient([{ stop_reason: 'refusal' }, { stop_reason: 'end_turn', proposals: [draft()] }])
    const result = await proposeStories({ ...input, existingNotes: [], earlier: [], client })
    expect(calls.map(c => c.model)).toEqual([PROPOSE_MODEL, PROPOSE_FALLBACK_MODEL])
    expect(result.model).toBe(PROPOSE_FALLBACK_MODEL)
    expect(result.proposals).toHaveLength(1)
  })

  it('fails loudly on a cut-off answer instead of parsing half of one', async () => {
    const { client } = fakeClient([{ stop_reason: 'max_tokens', proposals: [draft()] }])
    await expect(proposeStories({ ...input, existingNotes: [], earlier: [], client })).rejects.toThrow('max_tokens')
  })

  it('makes no model call when there are no leads', async () => {
    const { client, calls } = fakeClient([])
    const result = await proposeStories({ ...input, concerts: [], existingNotes: [], earlier: [], client })
    expect(calls).toHaveLength(0)
    expect(result.proposals).toEqual([])
  })
})

describe('citationsOf', () => {
  const fact = (source: string, label = 'A page') => ({ fact: 'A fact.', source, label })

  it('lists each page once, in order, and skips facts with no source', () => {
    const out = citationsOf({ id: 'p', checked: ['Bare fact.', fact('https://a.example/x', 'A'), fact('https://b.example/y', 'B'), fact('https://a.example/x', 'A again')] })
    expect(out).toEqual([{ label: 'A', url: 'https://a.example/x' }, { label: 'B', url: 'https://b.example/y' }])
  })

  it('refuses a source that is not an https address, or has no label', () => {
    expect(() => citationsOf({ id: 'p', checked: [fact('http://a.example/x')] })).toThrow(/https/)
    expect(() => citationsOf({ id: 'p', checked: [fact('javascript:alert(1)')] })).toThrow(/https/)
    expect(() => citationsOf({ id: 'p', checked: [fact('not a link')] })).toThrow(/not a web address/)
    expect(() => citationsOf({ id: 'p', checked: [fact('https://a.example/x', ' ')] })).toThrow(/no label/)
  })

  it('reads a sourced fact and a bare one alike', () => {
    expect(factText('Bare.')).toBe('Bare.')
    expect(factText(fact('https://a.example/x'))).toBe('A fact.')
  })
})
