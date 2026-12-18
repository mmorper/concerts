/**
 * The social writer (scripts/liner-notes/write-social.ts) and the On This Day
 * brief (scripts/on-this-day/brief.ts): brief → writer → gates → judge.
 *
 * No test here calls a model. The loop runs against a fake client, as
 * liner-notes-write.test.ts does.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import {
  buildNoteSocialBrief,
  channelLengths,
  gateSocial,
  renderSocialBrief,
  writeSocial,
  SOCIAL_WRITER_SYSTEM,
  SOCIAL_JUDGE_SYSTEM,
  SOCIAL_PROOFREADER_SYSTEM,
  socialProofText,
  TAG_ALLOWANCE,
  cardLines,
  type SocialBrief,
  type SocialCard,
  type SocialCopy,
} from '../../scripts/liner-notes/write-social'
import { JUDGE_MODEL, MAX_REVISIONS, PROOFREADER_MODEL, WRITER_FALLBACK_MODEL, WRITER_MODEL, type Judgement, type NoteDraft, type ProofNote } from '../../scripts/liner-notes/write'
import { attendedShows, buildOnThisDayBrief } from '../../scripts/on-this-day/brief'
import { candidateForDay } from '../../scripts/on-this-day/detect'
import { BEATS_MAX, CAPTION_MAX, CHANNEL_LIMITS, HOOK_MAX } from '../../scripts/syndication/budgets'
import { LINK_TEXT } from '../../scripts/syndication/payload'
import type { Proposal } from '../../scripts/liner-notes/propose'
import type { Concert } from '../../src/types/concert'

const TODAY = '2026-07-31'

const concert = (over: Partial<Concert>): Concert => {
  const date = over.date ?? '1986-07-31'
  const headliner = over.headliner ?? 'The Band'
  const venue = over.venue ?? 'The Amphitheatre'
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return {
    id: `${date}-${slug(headliner)}`,
    date,
    headliner,
    headlinerNormalized: slug(headliner),
    genre: 'Rock',
    genreNormalized: 'rock',
    openers: [],
    venue,
    venueNormalized: slug(venue),
    city: 'Costa Mesa',
    state: 'California',
    cityState: 'Costa Mesa, California',
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8)),
    dayOfWeek: '',
    decade: '',
    location: { lat: 0, lng: 0 },
    attendedBy: 'me',
    ...over,
  } as Concert
}

const all: Concert[] = [
  concert({ date: '1986-07-31', openers: ['Support Act'] }),
  concert({ date: '1990-05-01', attendedBy: 'wife' }), // hers, without him
  concert({ date: '1999-03-02', attendedBy: 'both' }),
  concert({ date: '2001-04-04', attendedBy: undefined }), // not recorded
  concert({ date: '2027-01-01' }), // not yet happened
  concert({ date: '2012-07-31', headliner: 'Late Act', venue: 'The Club', attendedBy: 'wife' }),
]

const setlists = [{ date: '1986-07-31', artistName: 'The Band', setlist: { sets: { set: [{ song: [{ name: 'Old Song' }, { name: 'Who Goes There?' }] }] } } }]

const memory = { facts: [{ id: 'm1', show: '1986-07-31', fact: 'A friend drove us down and we stood near the back.' }] }

function otdBrief(ownerFacts: unknown = {}, setting: 'indoor' | 'outdoor' = 'outdoor'): SocialBrief {
  const mine = attendedShows(all, TODAY)
  const candidate = candidateForDay(mine, new Date(`${TODAY}T12:00:00Z`))!
  return buildOnThisDayBrief(candidate, {
    build: { artistsMetadata: {}, venuesMetadata: {}, linerNotes: [], concerts: mine, datesWithSetlists: new Set() },
    brief: { concerts: mine, setlists, photos: [], ownerFacts, today: TODAY, settingOf: () => setting },
    ownPhoto: false,
  })
}

const GOOD: SocialCopy = {
  hook: 'The first of the three times I have seen The Band.',
  caption: 'Forty years ago today I saw The Band at The Amphitheatre, with Support Act opening. They played Old Song.',
  beats: [],
}

describe('On This Day on a date with several shows', () => {
  const two = [...all, concert({ date: '2019-07-31', headliner: 'Second Act', venue: 'The Club', attendedBy: 'both' })]
  const brief = (): SocialBrief => {
    const mine = attendedShows(two, TODAY)
    return buildOnThisDayBrief(candidateForDay(mine, new Date(`${TODAY}T12:00:00Z`))!, {
      build: { artistsMetadata: {}, venuesMetadata: {}, linerNotes: [], concerts: mine, datesWithSetlists: new Set() },
      brief: { concerts: mine, setlists, photos: [], ownerFacts: {}, today: TODAY, settingOf: () => 'outdoor' },
      ownPhoto: false,
    })
  }

  it('tells the writer every show and how long ago each was', () => {
    const b = brief()
    expect(b.base.shows.map(s => s.date)).toEqual(['1986-07-31', '2019-07-31'])
    expect(b.anniversary).toMatchObject({ age: 40, others: [{ age: 7, date: '2019-07-31', headliner: 'Second Act', venue: 'The Club' }] })
    const text = renderSocialBrief(b)
    expect(text).toContain('a date I was at a show on in 2 different years')
    expect(text).toContain('- 40 years ago today, on 1986-07-31: The Band at The Amphitheatre')
    expect(text).toContain('- 7 years ago today, on 2019-07-31: Second Act at The Club')
    expect(text).toContain('The picture on the card is from 1986-07-31.')
    expect(text).not.toContain('The show was 40 years ago today.')
  })

  it('accepts either count of years and no other', () => {
    const copy = (caption: string) => ({ hook: 'I was at a show on July 31 in 1986 and again in 2019.', caption, beats: [] })
    expect(gateSocial(copy('Forty years ago today I saw The Band, and seven years ago today my wife and I saw Second Act.'), brief())).toEqual([])
    expect(gateSocial(copy('Forty years ago today I saw The Band, and eight years ago today I saw Second Act.'), brief()).join(' ')).toContain('The shows were 40, 7 years ago today')
  })

  it('has a rule for it in both prompts', () => {
    expect(SOCIAL_WRITER_SYSTEM).toContain('a date with several shows')
    expect(SOCIAL_JUDGE_SYSTEM).toContain('a date with several shows')
  })
})

describe('which shows On This Day may draw on', () => {
  it('keeps only past shows he was at', () => {
    expect(attendedShows(all, TODAY).map(c => c.date)).toEqual(['1986-07-31', '1999-03-02'])
  })

  it('does not pick a day for a show his wife went to without him', () => {
    // 2012-07-31 is on this date too, and it was hers.
    const candidate = candidateForDay(attendedShows(all, TODAY), new Date(`${TODAY}T12:00:00Z`))!
    expect(candidate.shows.map(s => s.date)).toEqual(['1986-07-31'])
    expect(candidateForDay(attendedShows(all, TODAY), new Date('2026-05-01T12:00:00Z'))).toBeUndefined()
  })

  it('counts his shows only: not hers, not unrecorded ones, not ones still to come', () => {
    const text = renderSocialBrief(otdBrief())
    expect(text).toContain('The show was 40 years ago today.')
    expect(text).toContain('I have seen The Band 2 times; this was number 1.')
    expect(text).toContain('I next saw them in 1999')
    expect(text).toContain('I went.')
    expect(text).toContain('Setlist, The Band: Old Song; Who Goes There?')
    expect(text).not.toMatch(/1990|2001|2027|Late Act/)
  })

  it('shows earlier captions to the writer without making them a source of facts', () => {
    const brief = { ...otdBrief(), recent: ['In 1974 I saw Other Act with Zebulon.'] }
    expect(renderSocialBrief(brief)).toContain('- In 1974 I saw Other Act with Zebulon.')
    const problems = gateSocial({ ...GOOD, caption: `${GOOD.caption} Zebulon came in 1974.` }, brief).join(' | ')
    expect(problems).toContain('It mentions 1974')
    expect(problems).toContain('"Zebulon"')
  })
})

describe('the gates on social copy', () => {
  it('lets plain, sourced copy through', () => {
    expect(gateSocial(GOOD, otdBrief())).toEqual([])
  })

  it('holds the hook, the caption and each beat to their limits', () => {
    const long = (n: number) => `I saw The Band. ${'x'.repeat(n)}`.slice(0, n)
    expect(gateSocial({ ...GOOD, hook: long(HOOK_MAX + 1) }, otdBrief()).join(' ')).toContain(`The hook is ${HOOK_MAX + 1} characters; the limit is ${HOOK_MAX}`)
    expect(gateSocial({ ...GOOD, caption: long(CAPTION_MAX + 1) }, otdBrief()).join(' ')).toContain(`The caption is ${CAPTION_MAX + 1} characters; the limit is ${CAPTION_MAX}`)
    const beats = ['I saw The Band.', long(HOOK_MAX + 1), 'Support Act opened.']
    expect(gateSocial({ ...GOOD, beats }, otdBrief()).join(' ')).toContain(`The beat 2 is ${HOOK_MAX + 1} characters`)
    expect(gateSocial({ ...GOOD, hook: long(HOOK_MAX), caption: `Forty years ago today ${long(CAPTION_MAX - 22)}` }, otdBrief()).filter(p => p.includes('limit'))).toEqual([])
  })

  it('counts graphemes, as a reader does', () => {
    // 120 visible characters, more than 120 code units.
    const hook = `I saw The Band. ${'é'.repeat(HOOK_MAX - 16)}`
    expect(hook.length).toBeGreaterThan(HOOK_MAX)
    expect(gateSocial({ ...GOOD, hook }, otdBrief()).filter(p => p.includes('limit'))).toEqual([])
  })

  it('takes no beats, or three to five, and nothing between', () => {
    const beat = (i: number) => `I saw The Band, part ${i}.`
    const two = gateSocial({ ...GOOD, beats: [1, 2].map(beat) }, otdBrief()).join(' ')
    expect(two).toContain('There are 2 beats')
    expect(gateSocial({ ...GOOD, beats: Array.from({ length: BEATS_MAX + 1 }, (_, i) => beat(i)) }, otdBrief()).join(' ')).toContain(`There are ${BEATS_MAX + 1} beats`)
    expect(gateSocial({ ...GOOD, beats: [1, 2, 3].map(beat) }, otdBrief())).toEqual([])
  })

  it('checks the caption against every channel with its link line added', () => {
    const lengths = channelLengths(GOOD.caption, LINK_TEXT.onThisDay)
    expect(Object.keys(lengths).sort()).toEqual(Object.keys(CHANNEL_LIMITS).sort())
    expect(lengths.bluesky).toBe(GOOD.caption.length + 1 + LINK_TEXT.onThisDay.length)
    expect(lengths.x).toBe(GOOD.caption.length + 24)
    expect(lengths.mastodon).toBeGreaterThan(GOOD.caption.length + TAG_ALLOWANCE)
    expect(lengths.instagram).toBeGreaterThan(GOOD.caption.length + TAG_ALLOWANCE)
    // A full-length caption fits every channel with the longest link text in use.
    const longest = Object.values(LINK_TEXT).sort((a, b) => b.length - a.length)[0]
    const full = channelLengths('x'.repeat(CAPTION_MAX), longest)
    for (const [channel, limit] of Object.entries(CHANNEL_LIMITS)) expect(full[channel as keyof typeof full]).toBeLessThanOrEqual(limit)
    // A longer link line than the budget was worked out for is caught per channel, not hoped away.
    const brief = { ...otdBrief(), linkText: 'y'.repeat(120) }
    const caption = `Forty years ago today I saw The Band. ${'x'.repeat(CAPTION_MAX)}`.slice(0, CAPTION_MAX)
    const problems = gateSocial({ ...GOOD, caption }, brief).join(' | ')
    expect(problems).toContain(`on bluesky; the limit there is ${CHANNEL_LIMITS.bluesky}`)
    // Only the channel that is over is reported: X counts a link as 23 whatever its words.
    expect(problems).not.toMatch(/on (?:x|mastodon|instagram);/)
  })

  it('refuses a show he was not at, and one that has not happened', () => {
    const brief = otdBrief()
    const hers = { ...brief, base: { ...brief.base, shows: [{ ...brief.base.shows[0], attendedBy: 'wife' as const }] } }
    expect(gateSocial(GOOD, hers).join(' ')).toContain('the owner was not at this show')
    const unknown = { ...brief, base: { ...brief.base, shows: [{ ...brief.base.shows[0], attendedBy: undefined }] } }
    expect(gateSocial(GOOD, unknown).join(' ')).toContain('attendance is not recorded')
    const future = { ...brief, base: { ...brief.base, today: '1986-07-31' } }
    expect(gateSocial(GOOD, future).join(' ')).toContain('has not happened yet')
  })

  it('catches a memory or feeling nobody supplied, and allows one that was', () => {
    const felt = { ...GOOD, caption: 'Forty years ago today I saw The Band. I remember standing near the back.' }
    expect(gateSocial(felt, otdBrief()).join(' ')).toContain('claims a memory')
    expect(gateSocial(felt, otdBrief(memory))).toEqual([])
  })

  it('says "we" only where the brief says who else was there', () => {
    const us = { ...GOOD, caption: 'Forty years ago today we saw The Band at The Amphitheatre.' }
    expect(gateSocial(us, otdBrief()).join(' ')).toContain('Use "I"')
    expect(gateSocial(us, otdBrief(memory))).toEqual([])
  })

  it('wants the caption in the first person', () => {
    expect(gateSocial({ ...GOOD, caption: 'Forty years ago today The Band played The Amphitheatre.' }, otdBrief()).join(' ')).toContain('not in the first person')
  })

  it('catches a name, a year and a roof that are not in the brief', () => {
    const bad = { ...GOOD, caption: 'Forty years ago today I saw The Band. Zebulon drove us to the hall in 1991.' }
    const problems = gateSocial(bad, otdBrief(memory)).join(' | ')
    expect(problems).toContain('"Zebulon"')
    expect(problems).toContain('It mentions 1991')
    expect(problems).toContain('"hall"')
    // The same word is fine for a venue marked indoors.
    expect(gateSocial({ ...GOOD, hook: 'The first time I saw The Band was in a hall I went back to.' }, otdBrief({}, 'indoor'))).toEqual([])
  })

  it('catches the wrong number of years, in digits or words', () => {
    expect(gateSocial({ ...GOOD, caption: 'Thirty-nine years ago today I saw The Band.' }, otdBrief()).join(' ')).toContain('wrong count')
    expect(gateSocial({ ...GOOD, caption: '41 years ago today I saw The Band.' }, otdBrief()).join(' ')).toContain('The show was 40 years ago today')
    expect(gateSocial({ ...GOOD, caption: '40 years ago today I saw The Band.' }, otdBrief())).toEqual([])
    expect(gateSocial({ ...GOOD, caption: 'I saw The Band forty years ago tonight.' }, otdBrief())).toEqual([])
    expect(gateSocial({ ...GOOD, caption: 'Forty-one years ago, today, I saw The Band.' }, otdBrief()).join(' ')).toContain('wrong count')
  })

  it('wants an On This Day caption to say it is one', () => {
    expect(gateSocial({ ...GOOD, caption: 'I saw The Band at The Amphitheatre with Support Act opening.' }, otdBrief()).join(' ')).toContain('never says this is an anniversary')
  })

  it('catches dashes, formatting, questions, hashtags, links and emoji', () => {
    const with_ = (extra: string) => gateSocial({ ...GOOD, hook: `${GOOD.hook} ${extra}` }, otdBrief()).join(' | ')
    expect(with_('Forty years — gone.')).toContain('dash')
    expect(with_('**Forty** years.')).toContain('formatting')
    expect(with_('Were you there?')).toContain('question or an exclamation mark')
    expect(with_('What a night!')).toContain('exclamation')
    expect(with_('#TheBand')).toContain('hashtag')
    expect(with_('https://example.org')).toContain('URL')
    expect(with_('Link in bio.')).toContain('link in bio')
    expect(with_('\u{1F3B8}')).toContain('emoji')
    // A title in the brief keeps its own question mark.
    expect(gateSocial({ ...GOOD, caption: 'Forty years ago today I saw The Band play Who Goes There? and Old Song.' }, otdBrief())).toEqual([])
  })

  it('catches weather, crowd, feeling, criticism and "still" that the brief does not give', () => {
    const cap = (extra: string, facts: unknown = {}) => gateSocial({ ...GOOD, caption: `Forty years ago today I saw The Band. ${extra}` }, otdBrief(facts)).join(' | ')
    expect(cap('I loved every minute.')).toContain('a feeling')
    expect(cap('It was in the pouring rain.')).toContain('the weather')
    expect(cap('The crowd was huge and it was hot.')).toContain('the crowd')
    // "hot" is in every brief inside "photos"; that does not supply it.
    expect(cap('It was hot.')).toContain('"hot" is the weather')
    expect(cap('They sounded tired and sloppy.')).toContain('criticism')
    expect(cap('I still have the ticket.')).toContain('may not be true next year')
    // His own memory supplies the word, and then it may be used.
    const rained = { facts: [{ id: 'm', show: '1986-07-31', fact: 'It rained for the first three songs.' }] }
    expect(cap('It rained for three songs.', rained)).toBe('')
    expect(cap('Support Act opened and they played Old Song.')).toBe('')
  })

  it('catches copy that cites the archive, the setlist or his records', () => {
    const with_ = (extra: string) => gateSocial({ ...GOOD, hook: `${GOOD.hook} ${extra}` }, otdBrief()).join(' | ')
    expect(with_('The setlist has Old Song.')).toContain('It says "setlist"')
    expect(with_('My archive credits Support Act.')).toContain('It says "archive"')
    expect(with_('It is in my records.')).toContain('It says "my records"')
    expect(with_('They played Old Song.')).toBe('')
  })

  it('catches a verdict, a claim that will date, and a venue made to act', () => {
    const with_ = (extra: string) => gateSocial({ ...GOOD, hook: `${GOOD.hook} ${extra}` }, otdBrief()).join(' | ')
    expect(with_('A legendary night.')).toContain('legendary')
    expect(with_('It was a masterpiece.')).toContain('critical verdict')
    expect(with_('They never made another record.')).toContain('perishable')
    expect(gateSocial({ ...GOOD, hook: 'The Amphitheatre kept pulling me back.' }, otdBrief()).join(' ')).toContain('a venue is a building')
  })
})

// ── A post for a drafted note ────────────────────────────────────────────────

const proposal: Proposal = {
  id: 'two-nights',
  title: 'The Band, twice',
  finding: 'I saw The Band at The Amphitheatre on July 31, 1986 and again on March 2, 1999.',
  shows: ['1986-07-31', '1999-03-02'],
  overlap: '',
  questions: [],
  toCheck: [],
  status: 'accepted',
  proposedOn: TODAY,
}

const note = (over: Partial<NoteDraft> = {}): NoteDraft => ({
  id: 'two-nights',
  headline: 'The Band at The Amphitheatre, twice',
  body: 'I saw The Band at The Amphitheatre on July 31, 1986, with Support Act opening. I was back on March 2, 1999 with my wife, close to thirteen years later, and that is every time I have been in front of them.',
  shows: ['1986-07-31', '1999-03-02'],
  status: 'draft',
  passed: true,
  writtenOn: TODAY,
  writer: WRITER_MODEL,
  judge: JUDGE_MODEL,
  revisions: 0,
  judgement: null,
  unresolved: [],
  ...over,
})

const noteSources = { concerts: attendedShows(all, TODAY), setlists, photos: [], ownerFacts: {}, today: TODAY, settingOf: () => 'outdoor' as const }
const noteBrief = () => buildNoteSocialBrief(note(), [proposal], noteSources)

const NOTE_COPY: SocialCopy = {
  hook: 'Two nights with The Band, close to thirteen years apart.',
  caption: 'I saw The Band at The Amphitheatre in 1986 and went back with my wife in 1999. Support Act opened the first one.',
  beats: [],
}

describe('a post for a drafted note', () => {
  it('gives the writer the note with the brief the note was written from', () => {
    const text = renderSocialBrief(noteBrief())
    expect(text).toContain('The finding: I saw The Band')
    expect(text).toContain('- Tuesday 1999-03-02: The Band. The Amphitheatre, Costa Mesa, California (outdoors). I went with my wife.')
    expect(text).toContain('Headline: The Band at The Amphitheatre, twice')
    expect(text).toContain('that is every time I have been in front of them')
    expect(noteBrief().linkText).toBe(LINK_TEXT.linerNote)
  })

  it('is not written for a note that has not passed, or has no proposal behind it', () => {
    expect(() => buildNoteSocialBrief(note({ passed: false }), [proposal], noteSources)).toThrow('has not passed')
    // Edited by hand and approved by the owner: ready, though the judge never saw the last edit.
    expect(buildNoteSocialBrief(note({ passed: false, approvedOn: '2026-12-05' }), [proposal], noteSources).kind).toBe('note')
    expect(() => buildNoteSocialBrief(note({ id: 'other' }), [proposal], noteSources)).toThrow('No proposal "other"')
  })

  it('lets plain copy through, with "we" where his wife was there', () => {
    expect(gateSocial(NOTE_COPY, noteBrief())).toEqual([])
    expect(gateSocial({ ...NOTE_COPY, caption: 'I saw The Band at The Amphitheatre in 1986, and in 1999 my wife and I went back. We had not seen them between.' }, noteBrief())).toEqual([])
  })

  it('refuses a hook that restates the headline or a sentence lifted from the note', () => {
    expect(gateSocial({ ...NOTE_COPY, hook: 'The Band at The Amphitheatre, twice.' }, noteBrief()).join(' ')).toContain('restates the headline')
    const lifted = { ...NOTE_COPY, caption: 'I saw The Band twice, and that is every time I have been in front of them.' }
    expect(gateSocial(lifted, noteBrief()).join(' ')).toContain('lifted from the note')
  })

  it('does not ask a note post to say "today"', () => {
    expect(gateSocial(NOTE_COPY, noteBrief()).join(' ')).not.toContain('anniversary')
  })
})

// ── The card the hook sits on ────────────────────────────────────────────────

describe('a note post that knows which show its card shows', () => {
  // The card shows the 1999 night. The note also covers 1986, at another venue here.
  const card: SocialCard = {
    acts: ['The Band'],
    venue: 'The Amphitheatre',
    place: 'Costa Mesa, CA',
    month: 'March 1999',
    note: { acts: ['The Band', 'Support Act'], venues: ['The Amphitheatre', 'The Old Club'] },
  }
  const withCard = () => buildNoteSocialBrief(note(), [proposal], noteSources, [], card)

  it('tells the writer which show the card prints under the hook', () => {
    const text = renderSocialBrief(withCard())
    expect(text).toContain("The card's picture is from one show: The Band at The Amphitheatre, Costa Mesa, CA, March 1999.")
    expect(text).toContain(cardLines(card))
    expect(SOCIAL_WRITER_SYSTEM).toContain('Never write it about a different single show')
  })

  it('shows the proofreader the card lines under the hook, as a reader sees them', () => {
    const proof = socialProofText(NOTE_COPY, card)
    expect(proof.indexOf('Hook:')).toBeLessThan(proof.indexOf('The Band\nThe Amphitheatre · Costa Mesa, CA\nMarch 1999'))
    expect(proof.indexOf('March 1999')).toBeLessThan(proof.indexOf('Caption:'))
    expect(SOCIAL_PROOFREADER_SYSTEM).toContain('printed under the hook')
    // Without a card it is exactly as before.
    expect(socialProofText(NOTE_COPY)).not.toContain('Printed on the card')
  })

  it('refuses a hook about a show the card does not show', () => {
    const off = { ...NOTE_COPY, hook: 'The night at The Old Club is the one I would pick.' }
    expect(gateSocial(off, withCard()).join(' ')).toContain('The hook names The Old Club, but the card shows The Amphitheatre')
    // The same hook with no card known is left to the post-time check.
    expect(gateSocial(off, noteBrief()).join(' ')).not.toContain('the card shows')
    expect(gateSocial(NOTE_COPY, withCard())).toEqual([])
  })
})

// ── The loop ─────────────────────────────────────────────────────────────────

const judgement = (over: Partial<Judgement> = {}): Judgement => ({
  scores: { worthTelling: 4, wasThere: 5, plain: 4, faithful: 5 },
  mustFix: [],
  summary: 'Plain and true to the brief.',
  ...over,
})

type Reply = { refusal: true } | { cutOff: true } | { copy: SocialCopy } | { judgement: Judgement } | { proof: ProofNote[] }
const CLEAN: Reply = { proof: [] }

function fakeClient(replies: Reply[]) {
  const calls: Array<Record<string, any>> = []
  const client = {
    messages: {
      create: async (params: Record<string, any>) => {
        calls.push(params)
        const reply = replies[calls.length - 1]
        if (!reply) throw new Error(`unexpected call ${calls.length}`)
        if ('refusal' in reply) return { stop_reason: 'refusal', content: [] }
        const body = 'copy' in reply ? reply.copy : 'judgement' in reply ? reply.judgement : 'proof' in reply ? { problems: reply.proof } : {}
        return { stop_reason: 'cutOff' in reply ? 'max_tokens' : 'end_turn', content: [{ type: 'text', text: JSON.stringify(body) }] }
      },
    },
  }
  return { client: client as any, calls }
}

describe('writing a social draft', () => {
  it('writes on one model and judges on another, with the request shapes each needs', async () => {
    const { client, calls } = fakeClient([{ copy: GOOD }, { judgement: judgement() }, CLEAN])
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    expect(calls.map(c => c.model)).toEqual([WRITER_MODEL, JUDGE_MODEL, PROOFREADER_MODEL])
    expect([WRITER_MODEL, JUDGE_MODEL, PROOFREADER_MODEL]).toEqual(['claude-fable-5-2', 'claude-opus-5-5', 'claude-opus-5-5'])
    expect(calls[0].thinking).toBeUndefined()
    expect(calls[0].system).toBe(SOCIAL_WRITER_SYSTEM)
    expect(calls[0].output_config.format.type).toBe('json_schema')
    expect(calls[1].thinking).toEqual({ type: 'adaptive' })
    expect(calls[1].system).toBe(SOCIAL_JUDGE_SYSTEM)
    expect(calls[1].output_config.format.type).toBe('json_schema')
    expect(calls[1].messages[0].content).toContain('THE BRIEF')
    expect(calls[1].messages[0].content).toContain(GOOD.caption)
    expect(draft).toMatchObject({ id: 'otd-2026-07-31', kind: 'on-this-day', status: 'draft', passed: true, revisions: 0, shows: ['1986-07-31'], unresolved: [], writer: WRITER_MODEL, judge: JUDGE_MODEL })
    expect(draft.lengths.bluesky).toEqual({ length: GOOD.caption.length + 1 + LINK_TEXT.onThisDay.length, limit: CHANNEL_LIMITS.bluesky })
  })

  it('does not spend a judge call on copy the gates reject, and tells the writer why', async () => {
    const over = { ...GOOD, caption: `Forty years ago today I saw The Band. ${'It was a long time ago. '.repeat(10)}` }
    const { client, calls } = fakeClient([{ copy: over }, { copy: GOOD }, { judgement: judgement() }, CLEAN])
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    expect(calls.map(c => c.model)).toEqual([WRITER_MODEL, WRITER_MODEL, JUDGE_MODEL, PROOFREADER_MODEL])
    expect(calls[1].messages).toHaveLength(3)
    expect(calls[1].messages[2].content).toContain(`the limit is ${CAPTION_MAX}`)
    expect(draft).toMatchObject({ passed: true, revisions: 1 })
  })

  it("sends the judge's objections back for a rewrite", async () => {
    const poor = judgement({ scores: { worthTelling: 4, wasThere: 5, plain: 2, faithful: 5 }, mustFix: [{ quote: 'The first of', problem: 'reads as a slogan' }], summary: 'The hook is a slogan.' })
    const { client, calls } = fakeClient([{ copy: GOOD }, { judgement: poor }, { copy: GOOD }, { judgement: judgement() }, CLEAN])
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    const feedback = calls[2].messages[2].content
    expect(feedback).toContain('"The first of": reads as a slogan')
    expect(feedback).toContain('scored "plain" 2 of 5')
    expect(feedback).toContain('The hook is a slogan.')
    expect(draft).toMatchObject({ passed: true, revisions: 1 })
  })

  it('revises at most twice, then saves the draft as not passed with the reasons', async () => {
    expect(MAX_REVISIONS).toBe(2)
    const poor = judgement({ mustFix: [{ quote: 'x', problem: 'not in the brief' }] })
    const replies: Reply[] = []
    for (let i = 0; i <= MAX_REVISIONS; i++) replies.push({ copy: GOOD }, { judgement: poor })
    const { client, calls } = fakeClient(replies)
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    expect(calls).toHaveLength((MAX_REVISIONS + 1) * 2)
    expect(draft).toMatchObject({ passed: false, revisions: MAX_REVISIONS })
    expect(draft.judgement?.mustFix).toHaveLength(1)
  })

  it('never passes copy that is still over a limit', async () => {
    const over = { ...GOOD, hook: `I saw The Band. ${'x'.repeat(HOOK_MAX)}` }
    const { client, calls } = fakeClient(Array(MAX_REVISIONS + 1).fill({ copy: over }))
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    expect(calls.every(c => c.model === WRITER_MODEL)).toBe(true)
    expect(draft).toMatchObject({ passed: false, judgement: null })
    expect(draft.unresolved.join(' ')).toContain(`the limit is ${HOOK_MAX}`)
  })

  it('tries the second writer once when the first declines, and stays on it', async () => {
    const { client, calls } = fakeClient([{ refusal: true }, { copy: GOOD }, { judgement: judgement() }, CLEAN])
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    expect(calls.map(c => c.model)).toEqual([WRITER_MODEL, WRITER_FALLBACK_MODEL, JUDGE_MODEL, PROOFREADER_MODEL])
    expect(WRITER_FALLBACK_MODEL).toBe('claude-opus-5-5')
    expect(draft.writer).toBe(WRITER_FALLBACK_MODEL)
  })

  it('gives up when both writers decline, and keeps a draft when a later revision is declined', async () => {
    const both = fakeClient([{ refusal: true }, { refusal: true }])
    await expect(writeSocial('x', otdBrief(), { client: both.client })).rejects.toThrow('both models declined')
    const poor = judgement({ mustFix: [{ quote: 'x', problem: 'y' }] })
    const later = fakeClient([{ copy: GOOD }, { judgement: poor }, { refusal: true }, { refusal: true }])
    const draft = await writeSocial('x', otdBrief(), { client: later.client })
    expect(draft).toMatchObject({ passed: false, caption: GOOD.caption })
    expect(draft.unresolved.join(' ')).toContain('declined to revise')
  })

  it('does not pass a draft the judge declined to read', async () => {
    const { client } = fakeClient([{ copy: GOOD }, { refusal: true }])
    const draft = await writeSocial('x', otdBrief(), { client })
    expect(draft).toMatchObject({ passed: false, judgement: null })
    expect(draft.unresolved.join(' ')).toContain('nobody has checked it')
  })

  it('has a proofreader read the post cold, and sends what it trips on back to the writer', async () => {
    const tripped: Reply = { proof: [{ quote: 'and I was in the room', problem: 'It only says he was there.' }] }
    const { client, calls } = fakeClient([{ copy: GOOD }, { judgement: judgement() }, tripped, { copy: GOOD }, { judgement: judgement() }, CLEAN])
    const draft = await writeSocial('otd-2026-07-31', otdBrief(), { client })
    expect(draft).toMatchObject({ passed: true, revisions: 1, proof: [] })
    // The proofreader has the post and nothing else: no brief, no memories, no recent posts.
    expect(calls[2].system).toBe(SOCIAL_PROOFREADER_SYSTEM)
    expect(calls[2].messages).toEqual([{ role: 'user', content: socialProofText(GOOD) }])
    expect(calls[3].messages.at(-1).content).toContain('and I was in the room')
  })

  it('does not pass a post the proofreader still trips on, or declined to read', async () => {
    const tripped: Reply = { proof: [{ quote: 'x', problem: 'unclear' }] }
    const replies: Reply[] = []
    for (let i = 0; i <= MAX_REVISIONS; i++) replies.push({ copy: GOOD }, { judgement: judgement() }, tripped)
    const stuck = await writeSocial('x', otdBrief(), { client: fakeClient(replies).client })
    expect(stuck.passed).toBe(false)
    expect(stuck.unresolved.join(' ')).toContain('Proofreading: "x": unclear')
    const declined = await writeSocial('x', otdBrief(), { client: fakeClient([{ copy: GOOD }, { judgement: judgement() }, { refusal: true }]).client })
    expect(declined).toMatchObject({ passed: false, proof: null })
    expect(declined.unresolved.join(' ')).toContain('nobody has proofread it')
  })

  it('tells the writer and the judge that an On This Day post states no worked-out count and no "I was there" ending', () => {
    for (const prompt of [SOCIAL_WRITER_SYSTEM, SOCIAL_JUDGE_SYSTEM]) {
      expect(prompt).toContain('the first of twelve acts I saw that year')
      expect(prompt).toContain('and I was in the room')
    }
    expect(SOCIAL_WRITER_SYSTEM).toContain('With no memory in the brief, that is the whole post')
    expect(SOCIAL_WRITER_SYSTEM).toContain('the hook is simply the anniversary')
    expect(SOCIAL_JUDGE_SYSTEM).toContain('the hook is rightly just the anniversary')
  })

  it('throws on any other stop reason, from the writer or the judge', async () => {
    await expect(writeSocial('x', otdBrief(), { client: fakeClient([{ cutOff: true }]).client })).rejects.toThrow('Social writer: stopped with "max_tokens"')
    await expect(writeSocial('x', otdBrief(), { client: fakeClient([{ copy: GOOD }, { cutOff: true }]).client })).rejects.toThrow('Social judge: stopped with "max_tokens"')
  })
})

// ── The old prompts are gone ─────────────────────────────────────────────────

describe('the retired social prompt', () => {
  const root = join(__dirname, '..', '..')
  const files = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))

  it('has no module, no caller and no command left', () => {
    expect(existsSync(join(root, 'scripts/liner-notes/social.ts'))).toBe(false)
    expect(existsSync(join(root, 'scripts/backfill-social.ts'))).toBe(false)
    const callers = files('scripts').filter(f => /\bgenerateSocial\s*\(|from ["'][^"']*\/social(?:\.ts)?["']/.test(readFileSync(join(root, f), 'utf8')))
    expect(callers).toEqual([])
    expect(readFileSync(join(root, 'package.json'), 'utf8')).not.toContain('backfill:social')
  })

  it('leaves On This Day with no way to post, and two ways to publish: --publish behind an approved draft, and --auto with no model call', () => {
    const cli = readFileSync(join(root, 'scripts/on-this-day/index.ts'), 'utf8')
    expect(cli).toContain('saveSocialDraft')
    expect(cli).not.toMatch(/syndication\/run/)
    const autoAt = cli.indexOf('if (flag("auto"))')
    const publishAt = cli.indexOf('if (flag("publish"))')
    expect(autoAt).toBeGreaterThan(-1)
    expect(publishAt).toBeGreaterThan(autoAt)
    // Nothing is drawn or written before the two publishing branches.
    expect(cli.slice(0, autoAt)).not.toMatch(/writeFileSync\(|renderCard\(/)
    // --auto: the words come from autoPost (approved draft or the plain post), never from the writer.
    const auto = cli.slice(autoAt, publishAt)
    expect(auto).not.toMatch(/writeSocial\(|ANTHROPIC_API_KEY/)
    expect(auto.indexOf('autoPost(')).toBeGreaterThan(-1)
    expect(auto.indexOf('autoPost(')).toBeLessThan(auto.indexOf('renderCard('))
    expect(auto.match(/writeFileSync\(/g)).toHaveLength(1)
    // --publish: the card and the store are written after checkDraft has let the draft through.
    const publish = cli.slice(publishAt)
    expect(publish.indexOf('checkDraft(')).toBeGreaterThan(-1)
    expect(publish.indexOf('checkDraft(')).toBeLessThan(publish.indexOf('renderCard('))
    expect(publish.match(/writeFileSync\(/g)).toHaveLength(1)
    // The plain writer itself imports no model client and no writer.
    const plain = readFileSync(join(root, 'scripts/on-this-day/plain.ts'), 'utf8')
    expect(plain).not.toMatch(/anthropic|write-social|fetch\(/i)
  })
})
