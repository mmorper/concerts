import { describe, it, expect } from 'vitest'
import {
  buildBrief,
  renderBrief,
  otherNightsOf,
  gateDraft,
  writeNote,
  passes,
  WRITER_MODEL,
  WRITER_FALLBACK_MODEL,
  JUDGE_MODEL,
  JUDGE_SYSTEM,
  PROOFREADER_MODEL,
  PROOFREADER_SYSTEM,
  proofText,
  MAX_REVISIONS,
  type Brief,
  type Judgement,
  type ProofNote,
} from '../../scripts/liner-notes/write'
import { buildAliasMap } from '../../scripts/liner-notes/artist-aliases'
import type { Proposal } from '../../scripts/liner-notes/propose'
import type { LeadConcert, LeadSetlist } from '../../scripts/liner-notes/leads'

const TODAY = '2026-12-05'

const concerts: LeadConcert[] = [
  { date: '1986-07-31', headliner: 'The Band', venue: 'The Amphitheatre', venueNormalized: 'the-amphitheatre', cityState: 'Costa Mesa, California', attendedBy: 'me' },
  { date: '2026-07-31', headliner: 'Late Act', openers: ['Support Act'], venue: 'The Amphitheatre', venueNormalized: 'the-amphitheatre', cityState: 'Costa Mesa, California', attendedBy: 'both' },
  { date: '1987-06-30', headliner: 'The Band', venue: 'The Racetrack', venueNormalized: 'the-racetrack', cityState: 'Tijuana, Mexico', attendedBy: 'wife' },
]

const setlists: LeadSetlist[] = [
  { date: '2026-07-31', artistName: 'Late Act', setlist: { sets: { set: [{ song: [{ name: 'Old Song', cover: { name: 'The Band' } }, { name: 'Intro', tape: true }, { name: 'Duet', with: { name: 'A Guest' } }] }] } } },
]

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: 'same-stage',
  title: 'Same stage, forty years on',
  finding: 'I saw The Band at The Amphitheatre on July 31, 1986 and Late Act there on July 31, 2026.',
  shows: ['1986-07-31', '2026-07-31'],
  overlap: '',
  questions: [],
  toCheck: ['Who produced the 1986 record'],
  status: 'accepted',
  proposedOn: TODAY,
  ...over,
})

const sources = (ownerFacts: unknown = {}) => ({
  concerts,
  setlists,
  photos: [{ date: '2026-07-31', source: 'personal' }, { date: '2026-07-31', source: 'press' }],
  ownerFacts,
  today: TODAY,
  settingOf: () => 'outdoor' as const,
})

const memory = { facts: [
  { id: 'm1', show: '2026-07-31', fact: 'It rained for the first three songs.' },
  { id: 'm2', show: '1999-01-01', fact: 'A memory of another night.' },
  { id: 'general', fact: 'I lived in Orange County.' },
] }

const brief = (ownerFacts: unknown = {}, over: Partial<Proposal> = {}): Brief => buildBrief(proposal(over), sources(ownerFacts))

const GOOD = {
  headline: 'July 31 at The Amphitheatre, twice',
  body: 'I saw The Band at The Amphitheatre on July 31, 1986. Forty years later to the day I was back there for Late Act, who played Old Song, a song by The Band.',
}

describe('the brief', () => {
  it('gives each show its bill, venue, setting, who went, setlist and photo count', () => {
    const text = renderBrief(brief())
    expect(text).toContain('Today is 2026-12-05.')
    expect(text).toContain('- Thursday 1986-07-31: The Band. The Amphitheatre, Costa Mesa, California (outdoors). I went. 0 of my own photos.')
    expect(text).toContain('- Friday 2026-07-31: Late Act, with Support Act.')
    expect(text).toContain('I went with my wife. 1 of my own photos.')
    expect(text).toContain('Setlist, Late Act: Old Song (The Band cover); Duet (with A Guest)')
    expect(text).not.toContain('Intro')
    expect(text).toContain('No setlist on file.')
  })

  it('passes on only the memories of these shows, and says so when there are none', () => {
    expect(brief(memory).memories.map(m => m.id)).toEqual(['m1'])
    expect(renderBrief(brief(memory))).toContain('- (2026-07-31) It rained for the first three songs.')
    expect(renderBrief(brief())).toContain('the note states no memory, feeling or impression')
  })

  it('passes on verified outside facts and never the unverified ones', () => {
    expect(renderBrief(brief())).not.toContain('Who produced')
    expect(renderBrief(brief({}, { checked: ['The Band broke up in 1990.'] }))).toContain('- The Band broke up in 1990.')
  })

  it('gives the writer a sourced fact as its sentence, without the link', () => {
    const text = renderBrief(brief({}, { checked: [{ fact: 'The Band broke up in 1990.', source: 'https://example.org/the-band', label: 'Example: The Band' }] }))
    expect(text).toContain('- The Band broke up in 1990.')
    expect(text).not.toContain('example.org')
  })

  it('refuses a proposal that cites a show the archive does not have', () => {
    expect(() => brief({}, { shows: ['2001-01-01'] })).toThrow('2001-01-01')
  })
})

describe('the gates on a draft', () => {
  it('lets a plain, sourced draft through', () => {
    expect(gateDraft(GOOD, brief())).toEqual([])
  })

  it('catches a show his wife went to without him', () => {
    const b = brief({}, { shows: ['1987-06-30'] })
    expect(gateDraft(GOOD, b).join(' ')).toContain('the owner was not at this show')
  })

  it('catches a memory nobody supplied, and allows one that was', () => {
    const felt = { ...GOOD, body: `${GOOD.body} I remember the rain on the first three songs.` }
    expect(gateDraft(felt, brief()).join(' ')).toContain('claims a memory')
    // A memory of one of the two shows is not a memory of the other.
    expect(gateDraft(felt, brief(memory)).join(' ')).toContain('no memory of 1986-07-31')
    expect(gateDraft(felt, brief(memory, { shows: ['2026-07-31'] }))).toEqual([])
  })

  it('allows "we" where one of his memories says who he was with, and catches it in a headline', () => {
    const alone = { shows: ['1986-07-31'] }
    const us = { ...GOOD, body: 'A friend\'s older brother drove us to The Amphitheatre on July 31, 1986 to see The Band, and it was my first show.' }
    expect(gateDraft(us, brief({}, alone)).join(' ')).toContain('Use "I"')
    expect(gateDraft(us, brief({ facts: [{ id: 'm', show: '1986-07-31', fact: 'A friend and his older brother took us.' }] }, alone))).toEqual([])
    expect(gateDraft({ ...GOOD, headline: 'We went to The Band' }, brief({}, alone)).join(' ')).toContain('Use "I"')
  })

  it('catches a name that opens a sentence, and lets a holiday through', () => {
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} Zebulon was there too.` }, brief()).join(' ')).toContain('"Zebulon"')
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} My friend Eve came too.` }, brief()).join(' ')).toContain('"Eve"')
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} My friend Valentine came too.` }, brief()).join(' ')).toContain('"Valentine"')
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} The one before it was on New Year's Eve, and another on Valentine's Day.` }, brief())).toEqual([])
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} Parking was a mess. The next one fell on the Fourth of July in Southern California.` }, brief())).toEqual([])
  })

  it('catches a memory copied out word for word, and allows it retold', () => {
    const said = { facts: [{ id: 'm', show: '2026-07-31', fact: 'When we got to the gate the fire brigade was out front answering an alarm, and there was smoke.' }] }
    const b = brief(said, { shows: ['2026-07-31'] })
    const body = 'I saw Late Act at The Amphitheatre on July 31, 2026, forty years after The Band played there.'
    expect(gateDraft({ ...GOOD, body: `${body} When we got to the gate the fire brigade was out front answering an alarm.` }, b).join(' ')).toContain('copied from what he said')
    expect(gateDraft({ ...GOOD, body: `${body} The fire brigade was at the gate when we arrived.` }, b)).toEqual([])
    // Who played can only be said one way.
    const bill = { facts: [{ id: 'm', show: '2026-07-31', fact: 'We saw Late Act and Support Act at The Amphitheatre in Costa Mesa.' }] }
    expect(gateDraft({ ...GOOD, body: `${body} We saw Late Act and Support Act at The Amphitheatre in Costa Mesa.` }, brief(bill, { shows: ['2026-07-31'] }))).toEqual([])
  })

  it('does not call an act\'s own song a cover', () => {
    const own: LeadSetlist = { date: '1986-07-31', artistName: 'The Band', setlist: { sets: { set: [{ song: [{ name: 'Own Song', cover: { name: 'the band' } }, { name: 'Borrowed', cover: { name: 'Late Act' } }] }] } } }
    const text = renderBrief(buildBrief(proposal(), { ...sources(), setlists: [own] }))
    expect(text).toContain('Setlist, The Band: Own Song; Borrowed (Late Act cover)')
  })

  it('catches a year, a name and a roof that are not in the brief', () => {
    const bad = { ...GOOD, body: `${GOOD.body} In 1991 Barry drove us to the same hall.` }
    const problems = gateDraft(bad, brief()).join(' | ')
    expect(problems).toContain('It mentions 1991')
    expect(problems).toContain('"Barry"')
    expect(problems).toContain('"hall"')
  })

  it('catches "we" at a show he went to alone', () => {
    const alone = brief({}, { shows: ['1986-07-31'] })
    expect(gateDraft({ ...GOOD, body: 'We saw The Band at The Amphitheatre on July 31, 1986, and the whole of the place sang along to it.' }, alone).join(' ')).toContain('Use "I"')
    expect(gateDraft({ ...GOOD, body: 'I saw The Band at The Amphitheatre on July 31, 1986, my first show in the US after a year away from it.' }, alone)).toEqual([])
  })

  it('catches a note that cites his records instead of saying what happened', () => {
    for (const phrase of ['My archive has Late Act there in 2026.', 'The setlist has Old Song in it.', 'By my records that is forty years.']) {
      expect(gateDraft({ ...GOOD, body: `${GOOD.body} ${phrase}` }, brief()).join(' ')).toContain('would not cite his records')
    }
    // "record" alone is also an album, so it passes.
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} They played the whole record.` }, brief()).join(' ')).not.toContain('cite his records')
  })

  it('catches dashes, formatting and a body that is too short or too long', () => {
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} Forty years — to the day.` }, brief()).join(' ')).toContain('dash')
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} **Forty** years.` }, brief()).join(' ')).toContain('formatting')
    expect(gateDraft({ ...GOOD, body: 'I saw The Band.' }, brief()).join(' ')).toContain('too short')
    expect(gateDraft({ ...GOOD, body: Array(460).fill('word').join(' ') }, brief()).join(' ')).toContain('cut it')
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} They toured *Old Song* that year.` }, brief())).toEqual([])
  })
})

const judgement = (over: Partial<Judgement> = {}): Judgement => ({
  scores: { worthTelling: 4, wasThere: 5, plain: 4, faithful: 5 },
  mustFix: [],
  summary: 'Clear and plain.',
  ...over,
})

const CLEAN = { proof: [] as ProofNote[] }

type Reply = { refusal: true } | { cutOff: true } | { draft: typeof GOOD } | { judgement: Judgement } | { proof: ProofNote[] }

function fakeClient(replies: Reply[]) {
  const calls: Array<Record<string, any>> = []
  const client = {
    messages: {
      create: async (params: Record<string, any>) => {
        calls.push(params)
        const reply = replies[calls.length - 1]
        if (!reply) throw new Error(`unexpected call ${calls.length}`)
        if ('refusal' in reply) return { stop_reason: 'refusal', content: [] }
        const body = 'draft' in reply ? reply.draft : 'judgement' in reply ? reply.judgement : 'proof' in reply ? { problems: reply.proof } : {}
        return { stop_reason: 'cutOff' in reply ? 'max_tokens' : 'end_turn', content: [{ type: 'text', text: JSON.stringify(body) }] }
      },
    },
  }
  return { client: client as any, calls }
}

describe('writing a note', () => {
  it('passes only with no must-fix and every score at four or more', () => {
    expect(passes(judgement())).toBe(true)
    expect(passes(judgement({ scores: { worthTelling: 3, wasThere: 5, plain: 5, faithful: 5 } }))).toBe(false)
    expect(passes(judgement({ mustFix: [{ quote: 'x', problem: 'y' }] }))).toBe(false)
  })

  it('writes on one model and judges on another', async () => {
    const { client, calls } = fakeClient([{ draft: GOOD }, { judgement: judgement() }, CLEAN])
    const note = await writeNote('same-stage', brief(), { client })
    expect(calls.map(c => c.model)).toEqual([WRITER_MODEL, JUDGE_MODEL, PROOFREADER_MODEL])
    expect(WRITER_MODEL).not.toBe(JUDGE_MODEL)
    expect(calls[0].thinking).toBeUndefined()
    expect(calls[0].output_config.format.type).toBe('json_schema')
    expect(calls[1].messages[0].content).toContain('THE BRIEF')
    expect(calls[1].messages[0].content).toContain(GOOD.body)
    expect(note).toMatchObject({ id: 'same-stage', status: 'draft', passed: true, revisions: 0, shows: ['1986-07-31', '2026-07-31'], unresolved: [] })
  })

  it('does not spend a judge call on a draft the gates reject, and tells the writer why', async () => {
    const bad = { ...GOOD, body: `${GOOD.body} I remember the rain.` }
    const { client, calls } = fakeClient([{ draft: bad }, { draft: GOOD }, { judgement: judgement() }, CLEAN])
    const note = await writeNote('same-stage', brief(), { client })
    expect(calls.map(c => c.model)).toEqual([WRITER_MODEL, WRITER_MODEL, JUDGE_MODEL, PROOFREADER_MODEL])
    expect(calls[1].messages).toHaveLength(3)
    expect(calls[1].messages[2].content).toContain('claims a memory')
    expect(note).toMatchObject({ passed: true, revisions: 1 })
  })

  it("sends the judge's objections back for a rewrite", async () => {
    const poor = judgement({ scores: { worthTelling: 4, wasThere: 5, plain: 2, faithful: 5 }, mustFix: [{ quote: 'to the day', problem: 'written to be quoted' }], summary: 'Ends on a flourish.' })
    const { client, calls } = fakeClient([{ draft: GOOD }, { judgement: poor }, { draft: GOOD }, { judgement: judgement() }, CLEAN])
    const note = await writeNote('same-stage', brief(), { client })
    const feedback = calls[2].messages[2].content
    expect(feedback).toContain('"to the day": written to be quoted')
    expect(feedback).toContain('scored "plain" 2 of 5')
    expect(feedback).toContain('Ends on a flourish.')
    expect(note).toMatchObject({ passed: true, revisions: 1 })
  })

  it('stops after the allowed revisions and reports the draft as not passed, with the reasons', async () => {
    const poor = judgement({ mustFix: [{ quote: 'x', problem: 'not in the brief' }] })
    const replies: Reply[] = []
    for (let i = 0; i <= MAX_REVISIONS; i++) replies.push({ draft: GOOD }, { judgement: poor })
    const { client, calls } = fakeClient(replies)
    const note = await writeNote('same-stage', brief(), { client })
    expect(calls).toHaveLength((MAX_REVISIONS + 1) * 2)
    expect(note.passed).toBe(false)
    expect(note.revisions).toBe(MAX_REVISIONS)
    expect(note.judgement?.mustFix).toHaveLength(1)
  })

  it('keeps the gate problems on a draft that never cleared them', async () => {
    const bad = { ...GOOD, body: `${GOOD.body} I remember the rain.` }
    const { client, calls } = fakeClient(Array(MAX_REVISIONS + 1).fill({ draft: bad }))
    const note = await writeNote('same-stage', brief(), { client })
    expect(calls.every(c => c.model === WRITER_MODEL)).toBe(true)
    expect(note).toMatchObject({ passed: false, judgement: null })
    expect(note.unresolved.join(' ')).toContain('claims a memory')
  })

  it('tries the second writer once when the first declines, and stays on it', async () => {
    const { client, calls } = fakeClient([{ refusal: true }, { draft: GOOD }, { judgement: judgement() }, CLEAN])
    const note = await writeNote('same-stage', brief(), { client })
    expect(calls.map(c => c.model)).toEqual([WRITER_MODEL, WRITER_FALLBACK_MODEL, JUDGE_MODEL, PROOFREADER_MODEL])
    expect(note.writer).toBe(WRITER_FALLBACK_MODEL)
  })

  it('fails loudly on a cut-off answer or when every model declines', async () => {
    await expect(writeNote('x', brief(), { client: fakeClient([{ cutOff: true }]).client })).rejects.toThrow('max_tokens')
    await expect(writeNote('x', brief(), { client: fakeClient([{ refusal: true }, { refusal: true }]).client })).rejects.toThrow('declined')
  })

  it('keeps a draft already written when the judge, or the writer on a revision, declines', async () => {
    const unjudged = await writeNote('x', brief(), { client: fakeClient([{ draft: GOOD }, { refusal: true }]).client })
    expect(unjudged).toMatchObject({ body: GOOD.body, passed: false, judgement: null })
    expect(unjudged.unresolved.join(' ')).toContain('judge declined')

    const poor = judgement({ mustFix: [{ quote: 'x', problem: 'y' }] })
    const stuck = await writeNote('x', brief(), { client: fakeClient([{ draft: GOOD }, { judgement: poor }, { refusal: true }, { refusal: true }]).client })
    expect(stuck).toMatchObject({ body: GOOD.body, passed: false, revisions: 0 })
    expect(stuck.judgement?.mustFix).toHaveLength(1)
    expect(stuck.unresolved.join(' ')).toContain('writer declined')
  })

  describe('the proofreader', () => {
    const STRAY: ProofNote = { quote: 'The opener came back for the last song.', problem: 'Nothing else in this paragraph is about the opener.' }

    it('is shown the note and nothing else, after the judge has passed it', async () => {
      const { client, calls } = fakeClient([{ draft: GOOD }, { judgement: judgement() }, CLEAN])
      const note = await writeNote('same-stage', brief(), { client })
      expect(calls[2].system).toBe(PROOFREADER_SYSTEM)
      expect(calls[2].messages).toEqual([{ role: 'user', content: proofText(GOOD) }])
      expect(calls[2].messages[0].content).not.toContain('THE BRIEF')
      expect(note.proof).toEqual([])
    })

    it('is not asked about a draft the judge has not passed', async () => {
      const poor = judgement({ mustFix: [{ quote: 'x', problem: 'y' }] })
      const replies: Reply[] = []
      for (let i = 0; i <= MAX_REVISIONS; i++) replies.push({ draft: GOOD }, { judgement: poor })
      const { client, calls } = fakeClient(replies)
      const note = await writeNote('same-stage', brief(), { client })
      expect(calls.some(c => c.system === PROOFREADER_SYSTEM)).toBe(false)
      expect(note.proof).toBeNull()
    })

    it('sends what it trips on back to the writer, and the rewrite is judged and proofread again', async () => {
      const { client, calls } = fakeClient([{ draft: GOOD }, { judgement: judgement() }, { proof: [STRAY] }, { draft: GOOD }, { judgement: judgement() }, CLEAN])
      const note = await writeNote('same-stage', brief(), { client })
      const feedback = calls[3].messages[2].content
      expect(feedback).toContain(`"${STRAY.quote}": ${STRAY.problem}`)
      expect(feedback).toContain('had only the note')
      expect(calls.slice(4).map(c => c.system)).toEqual([JUDGE_SYSTEM, PROOFREADER_SYSTEM])
      expect(note).toMatchObject({ passed: true, revisions: 1, proof: [], unresolved: [] })
    })

    it('does not pass a note it still trips on when the revisions run out', async () => {
      const replies: Reply[] = []
      for (let i = 0; i <= MAX_REVISIONS; i++) replies.push({ draft: GOOD }, { judgement: judgement() }, { proof: [STRAY] })
      const note = await writeNote('same-stage', brief(), { client: fakeClient(replies).client })
      expect(note.passed).toBe(false)
      expect(note.proof).toEqual([STRAY])
      expect(note.unresolved).toEqual([`Proofreading: "${STRAY.quote}": ${STRAY.problem}`])
    })

    it('does not pass a note it declined to read', async () => {
      const note = await writeNote('x', brief(), { client: fakeClient([{ draft: GOOD }, { judgement: judgement() }, { refusal: true }]).client })
      expect(note).toMatchObject({ body: GOOD.body, passed: false, proof: null })
      expect(note.unresolved.join(' ')).toContain('proofreader declined')
    })

    it('is told to look for a sentence that does not belong to its paragraph', () => {
      expect(PROOFREADER_SYSTEM).toContain('Does it belong to what the paragraph is about?')
      expect(PROOFREADER_SYSTEM).toContain('You cannot check its facts')
    })
  })
})

describe('the other nights that bear on a note', () => {
  const night = (date: string, headliner: string, over: Partial<LeadConcert> = {}): LeadConcert =>
    ({ date, headliner, venue: 'The Racetrack', venueNormalized: 'the-racetrack', cityState: 'Tijuana, Mexico', attendedBy: 'me', ...over })
  const aliases = buildAliasMap({
    sameAct: [{ canonical: 'the-band', billings: ['the-band', 'the-band-orchestra'] }],
    sharesMember: [{ acts: ['the-band', 'side-project'], who: 'A Member' }],
  })
  const all = [
    ...concerts,
    night('1990-05-01', 'The Band'),
    night('1995-05-01', 'The Band Orchestra', { attendedBy: 'both' }),
    night('2001-05-01', 'Side Project'),
    night('2003-05-01', 'Someone Else', { openers: ['Support Act'] }),
    night('2005-05-01', 'Unrelated Act'),
    night('2027-05-01', 'The Band'),
  ]
  const from = (withAliases: boolean) => otherNightsOf(proposal(), { ...sources(), concerts: all, aliases: withAliases ? aliases : undefined })

  it('lists every attended night by an act on the bills, under any of its names, and by an act sharing a member', () => {
    expect(from(true).map(n => n.date)).toEqual(['1990-05-01', '1995-05-01', '2001-05-01', '2003-05-01'])
  })

  it('leaves out the nights the note is about, nights he was not at, and nights still to come', () => {
    const dates = from(true).map(n => n.date)
    expect(dates).not.toContain('1986-07-31')
    expect(dates).not.toContain('1987-06-30')
    expect(dates).not.toContain('2027-05-01')
    expect(dates).not.toContain('2005-05-01')
  })

  it('matches exact names only when there is no alias map', () => {
    expect(from(false).map(n => n.date)).toEqual(['1990-05-01', '2003-05-01'])
  })

  it('puts them in the brief as nights to count against, so their years and names clear the gates', () => {
    const b = buildBrief(proposal(), { ...sources(), concerts: all, aliases })
    const text = renderBrief(b)
    expect(text).toContain('any count, first, last or gap it states must be right against this whole list')
    expect(text).toContain('- 1995-05-01: The Band Orchestra. The Racetrack, Tijuana, Mexico. I went with my girlfriend, who is now my wife (we married in 1995).')
    expect(gateDraft({ ...GOOD, body: `${GOOD.body} I saw The Band Orchestra in 1995 too.` }, b).join(' ')).not.toContain('1995')
    expect(renderBrief(brief())).not.toContain('Every other night')
  })
})

describe('the words he would use', () => {
  it('tells the writer and the judge to say what happened, not describe the pattern', async () => {
    const { WRITER_SYSTEM } = await import('../../scripts/liner-notes/write')
    expect(WRITER_SYSTEM).toContain('Do not step back and describe the pattern for the reader')
    expect(WRITER_SYSTEM).toContain('"I noticed it as it happened"')
    expect(JUDGE_SYSTEM).toContain('a sentence that describes the pattern instead of telling what happened')
  })
})

describe('who she was to him on the night', () => {
  it('says girlfriend before the month they married, and wife from then on', async () => {
    const { companionOn, MARRIED_MONTH } = await import('../../scripts/liner-notes/write')
    expect(MARRIED_MONTH).toBe('1995-07')
    expect(companionOn('1991-10-04')).toContain('my girlfriend, who is now my wife')
    expect(companionOn('1995-03-26')).toContain('my girlfriend, who is now my wife')
    expect(companionOn('1995-10-14')).toBe('I went with my wife')
    expect(companionOn('2003-09-20')).toBe('I went with my wife')
  })
})

describe('what a note on the site has already told', () => {
  it('lists story notes that tell a remembered night, and leaves out other notes and the note itself', async () => {
    const { alreadyTold } = await import('../../scripts/liner-notes/write')
    const proposal = { id: 'new-idea', shows: ['2003-09-20'] } as any
    const memories = [{ id: 'm', show: '2003-09-20', fact: 'We sat on the lawn.' }]
    const note = (id: string, detector: string, show: string) => ({ id, headline: `H ${id}`, prose: 'We sat on the lawn all day.', detector, deepLinks: [{ url: `/?scene=artists&artist=x&show=${show}` }] })
    const told = alreadyTold(proposal, memories, [
      note('story-older', 'story', '2003-09-20'),
      note('story-new-idea', 'story', '2003-09-20'),
      note('story-elsewhere', 'story', '1999-01-01'),
      note('venue-thing', 'venue-ghost', '2003-09-20'),
    ])
    expect(told).toEqual([{ headline: 'H story-older', body: 'We sat on the lawn all day.' }])
  })

  it('shows them in the brief and stops a draft that repeats their words', async () => {
    const { gateDraft, renderBrief, WRITER_SYSTEM, JUDGE_SYSTEM } = await import('../../scripts/liner-notes/write')
    const brief: any = {
      today: '2026-12-05', title: 'T', finding: 'F', otherNights: [], memories: [], checked: [],
      shows: [{ date: '2003-09-20', weekday: 'Saturday', headliner: 'The Band', openers: [], venue: 'The Pavilion', cityState: 'Devore, California', setting: 'outdoor', attendedBy: 'me', setlists: [], photos: 0 }],
      told: [{ headline: 'An older note', body: 'I stayed until the very last of the fifteen acts had finished playing that evening.' }],
    }
    expect(renderBrief(brief)).toContain('- "An older note": I stayed until')
    const draft = { headline: 'A new note', body: 'I saw The Band in 2003. I stayed until the very last of the fifteen acts had finished playing that evening. Then I went home and thought about what else there was to say here.' }
    expect(gateDraft(draft, brief).join(' ')).toContain('already in a note on the site')
    expect(WRITER_SYSTEM).toContain('A memory he has told there is told')
    expect(JUDGE_SYSTEM).toContain('a note already on the site tells')
  })
})
