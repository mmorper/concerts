import { describe, it, expect } from 'vitest'
import { buildBrief, renderBrief, STANDARD_QUESTIONS, type BriefInput } from '../../scripts/liner-notes/interview-brief'
import { askedAbout, buildFactSheet, loadOwnerFacts, memoriesOf } from '../../scripts/liner-notes/fact-sheet'
import type { Proposal } from '../../scripts/liner-notes/propose'
import type { LeadConcert } from '../../scripts/liner-notes/leads'

const TODAY = '2026-12-01'

const concert = (date: string, headliner: string, venue: string, extra: Partial<LeadConcert> = {}): LeadConcert => ({
  date, headliner, venue, venueNormalized: venue.toLowerCase().replace(/\s+/g, '-'), cityState: 'Somewhere, California', attendedBy: 'both', ...extra,
})

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: 'same-stage', title: 'Same stage, forty years on', finding: 'I saw two shows there on the same date.',
  shows: ['1986-07-31', '2026-07-31'], overlap: '', questions: ['Did you know it was the anniversary?'], toCheck: [],
  status: 'proposed', proposedOn: '2026-11-30', ...over,
})

const input = (over: Partial<BriefInput> = {}): BriefInput => ({
  concerts: [
    concert('1986-07-31', 'The Band', 'The Amphitheatre'),
    concert('2026-07-31', 'Late Act', 'The Amphitheatre'),
    concert('2026-10-01', 'Her Act', 'The Club', { attendedBy: 'wife' }),
    concert('2026-11-11', 'New Act', 'The Garden', { openers: ['Support Act'] }),
    concert('2026-11-20', 'Told Act', 'The Club'),
    concert('2027-04-23', 'Future Act', 'The Club'),
  ],
  setlists: [{ date: '2026-11-11', artistName: 'New Act', setlist: { sets: { set: [{ song: [{ name: 'First' }, { name: 'Middle' }, { name: 'Last' }] }] } } }],
  photos: [{ date: '2026-11-11', source: 'personal', url: '/images/shows/2026-11-11-new-act-01.jpg' }, { date: '2026-11-11', source: 'press', url: '/x.jpg' }],
  proposals: [proposal()],
  ownerFacts: loadOwnerFacts({ facts: [{ id: 'told', fact: 'It rained all night.', show: '2026-11-20' }, { id: 'home', fact: 'I lived nearby.' }] }),
  today: TODAY,
  ...over,
})

describe('interview brief', () => {
  it('asks about open story ideas first, then recent shows with nothing on file', () => {
    const items = buildBrief(input())
    expect(items.map(i => i.heading)).toEqual(['Story idea: Same stage, forty years on', 'Recent show: New Act'])
    expect(items[0].questions).toEqual(['Do you want this one written? (yes / no)', 'Did you know it was the anniversary?'])
    expect(items[1].questions).toEqual(STANDARD_QUESTIONS)
  })

  it('never asks about a show that has not happened, one the owner missed, or one already answered', () => {
    const text = renderBrief(buildBrief(input()))
    for (const act of ['Future Act', 'Her Act', 'Told Act']) expect(text).not.toContain(act)
  })

  it('puts what the archive knows next to the question, with his own photos as prompts', () => {
    const recent = buildBrief(input())[1]
    expect(recent.context).toEqual([
      'Wednesday, November 11, 2026, The Garden, Somewhere, California',
      'New Act, with Support Act',
      'Setlist: 3 songs, from "First" to "Last"',
      'First show at The Garden',
    ])
    expect(recent.photos).toEqual(['/images/shows/2026-11-11-new-act-01.jpg'])
  })

  it('does not ask again whether to write an accepted idea, and skips declined ones', () => {
    expect(buildBrief(input({ proposals: [proposal({ status: 'accepted' })] }))[0].questions).toEqual(['Did you know it was the anniversary?'])
    expect(buildBrief(input({ proposals: [proposal({ status: 'declined' })] })).map(i => i.heading)).toEqual(['Recent show: New Act'])
  })

  it('skips a hand-edited proposal that cites a show the owner was not at', () => {
    const items = buildBrief(input({ proposals: [proposal({ shows: ['2026-10-01'] })] }))
    expect(items.map(i => i.heading)).toEqual(['Recent show: New Act'])
  })

  it('says so when there is nothing to ask', () => {
    expect(renderBrief([])).toBe('Nothing to ask.\n')
  })
})

describe('memories of a show', () => {
  const facts = loadOwnerFacts({ facts: [{ id: 'told', fact: 'It rained all night.', show: '2026-11-20' }, { id: 'home', fact: 'I lived nearby.' }] })

  it('belong to that show only', () => {
    expect(memoriesOf(facts, ['2026-11-20']).map(f => f.id)).toEqual(['told'])
    expect(memoriesOf(facts, ['2026-11-11'])).toEqual([])
  })

  it('keeps a "nothing stands out" row out of the memories, but does not ask about that show again', () => {
    const facts = loadOwnerFacts({ facts: [{ id: 'blank', show: '2026-11-02', fact: 'I was asked about this night and nothing stands out.', noMemory: true }] })
    expect(memoriesOf(facts, ['2026-11-02'])).toEqual([])
    expect(askedAbout(facts, '2026-11-02')).toBe(true)
    expect(askedAbout(facts, '2026-11-03')).toBe(false)
  })

  it('are not offered to every note as a general fact', () => {
    const sheet = buildFactSheet({ artists: [], venues: [] }, { concerts: [], ownerFacts: facts } as any)
    expect(sheet).toContain('I lived nearby.')
    expect(sheet).not.toContain('It rained all night.')
  })
})
