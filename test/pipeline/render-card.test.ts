/**
 * Which night is a post about?
 *
 * The 4:5 render itself needs a browser and is exercised by `npm run render:card`. This is
 * the question around it that is easy to get wrong and does not crash when you do — it
 * prints a false claim on a published card instead.
 */
import { describe, it, expect } from 'vitest'
import { postNightOf, showByline } from '../../scripts/liner-notes/image-refs'


describe('postNightOf', () => {
  it('is undefined for a post about a span, so nothing gets disclaimed', () => {
    // THE BUG THE OWNER CAUGHT. `howard-jones-39-years-of-shows` is about six shows across
    // 39 years and carries no `?show=` link. Feeding it resolveAnchorConcert's fallback —
    // "earliest by the lead artist", 1985 — rendered "Mike Morper · August 2024, not the
    // 1985 night" over a photograph that is legitimately one of the six. The card
    // apologised for being on-subject.
    expect(postNightOf({ deepLinks: [
      { label: 'Howard Jones', url: '/?scene=artists&artist=howard-jones', type: 'artist' },
      { label: '1985', url: '/?scene=timeline&year=1985', type: 'timeline' },
    ] } as never)).toBeUndefined()
    expect(showByline('2024-08-20')).toBe('Mike Morper · 20 August 2024')
  })

  it('reads the night off a setlist deep link when the post has one', () => {
    // The pipeline emits `?show=` only when a setlist backs that night, which is what makes
    // it the durable "this post is about ONE night" signal.
    expect(postNightOf({ deepLinks: [
      { label: 'Setlist', url: '/?scene=artists&artist=howard-jones&show=1985-06-04', type: 'setlist' },
    ] } as never)).toBe('1985-06-04')
  })

  it('survives a post with no deep links at all', () => {
    expect(postNightOf({} as never)).toBeUndefined()
  })
})

// ── The act line ────────────────────────────────────────────────────────────

describe('actLine', () => {
  it('caps a festival bill instead of rendering the whole thing', async () => {
    // THE FAILURE THE MOCK SHEET FOUND. `credit.artists` is every act on the post, and
    // `festival-mega-bill-2018-05-12-the-human-league` has nine. Rendered straight it was
    // five lines of uppercase display type on the wide card, crushing the hook to three —
    // #361's worst-case criterion failing on a real published post.
    const { actLine } = await import('../../scripts/syndication/render-card')
    const bill = ['The Human League', 'The Alarm', 'Dramarama', 'The Motels', 'Naked Eyes',
      'The Untouchables', 'Gene Loves Jezabel', 'When In Rome', 'The Polecats']
    expect(actLine(bill, 'The Human League', 3))
      .toBe('The Human League · The Alarm · Dramarama +6\u00a0more')
  })

  it('leads with the act actually in the photograph', async () => {
    // The byline is about that act and so is the frame. A card naming it fourth is
    // describing something other than the picture above it.
    const { actLine } = await import('../../scripts/syndication/render-card')
    expect(actLine(['The Cult', 'Against Me!'], 'Against Me!', 2)).toBe('Against Me! · The Cult')
  })

  it('leaves a short bill exactly as it is', async () => {
    const { actLine } = await import('../../scripts/syndication/render-card')
    expect(actLine(['Howard Jones'], 'Howard Jones', 3)).toBe('Howard Jones')
    expect(actLine(['Haircut 100', 'Howard Jones'], 'Howard Jones', 3))
      .toBe('Howard Jones · Haircut 100')
  })

  it('keeps the count honest rather than trailing off', async () => {
    // "+6 more" is identification, not withholding — DECISIONS.md §3 holds back the
    // interpretation and never the names, and the caption carries the full bill.
    const { actLine } = await import('../../scripts/syndication/render-card')
    expect(actLine(['a', 'b', 'c', 'd'], 'a', 3)).toContain('+1\u00a0more')
  })

  it('survives an unphotographed lead', async () => {
    const { actLine } = await import('../../scripts/syndication/render-card')
    expect(actLine(['A', 'B'], undefined, 2)).toBe('A · B')
  })
})

// ── The two formats ─────────────────────────────────────────────────────────

describe('FORMATS', () => {
  it('derives the wide card against a SQUARE slot, not the 1.91:1 card', async () => {
    // The whole case for this layout. Deriving at 1.905 would take a letterbox out of the
    // box and discard 58% of it for a slot that wanted none of that; the square slot keeps
    // 80%. The 42% figure belongs to the Open Graph card, which really is a full-bleed
    // 1.91:1 background.
    const { FORMATS } = await import('../../scripts/syndication/render-card')
    expect(FORMATS.wide.slotAspect).toBe(1)
    expect(FORMATS.wide.slot).toEqual({ width: 630, height: 630 })
    expect(FORMATS.wide.width / FORMATS.wide.height).toBeCloseTo(1.905, 2)
  })

  it('derives the 4:5 card against the whole card, where it is the identity', async () => {
    const { FORMATS } = await import('../../scripts/syndication/render-card')
    expect(FORMATS['4x5'].slotAspect).toBeCloseTo(0.8, 3)
  })

  it('gives the wide card a lower ramp, because its column is narrower', async () => {
    const { FORMATS } = await import('../../scripts/syndication/render-card')
    expect(FORMATS.wide.hookSizes[0]).toBeLessThan(FORMATS['4x5'].hookSizes[0])
  })
})

describe('actLine as a walk-down', () => {
  // The renderer measures and drops names until the pill fits one line, so `show` is the
  // knob that walk turns. These pin its ends.
  it('drops from the END, so the photographed act is the last to go', async () => {
    const { actLine } = await import('../../scripts/syndication/render-card')
    const bill = ['The Cult', 'Against Me!', 'Another Band']
    expect(actLine(bill, 'Against Me!', 1)).toBe('Against Me! +2 more')
  })

  it('never drops below one name — that is identification', async () => {
    const { actLine } = await import('../../scripts/syndication/render-card')
    expect(actLine(['A', 'B', 'C'], 'A', 0)).toBe('A +2 more')
  })

  it('binds "+N more" with a non-breaking space so it cannot split', async () => {
    // "…DRAMARAMA +6 / MORE" was the wrap that prompted the one-line rule. The measured
    // walk-down is what guarantees one line; this guarantees the count is never what breaks
    // it, which no amount of dropping names would fix.
    const { actLine } = await import('../../scripts/syndication/render-card')
    const line = actLine(['A', 'B', 'C'], 'A', 1)
    expect(line).toContain('+2\u00a0more')
    expect(line).not.toContain('+2 more')
  })
})

describe('ACT_PILL', () => {
  it('is DARKENED, because white on the raw category colour fails', async () => {
    // personal #0ea5e9 is 2.77:1 against white — below even large-text AA — and it is 27 of
    // 58 posts. A solid pill at the source value would be worst exactly where it is most
    // common, which is the opposite of a contrast fix.
    const { ACT_PILL } = await import('../../scripts/syndication/render-card')
    const lin = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
    const lum = (h: string) => { const n = h.slice(1); const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16)); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) }
    for (const [category, hex] of Object.entries(ACT_PILL)) {
      const ratio = 1.05 / (lum(hex) + 0.05)
      expect(ratio, `${category} ${hex}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('covers every category the pipeline emits', async () => {
    const { ACT_PILL } = await import('../../scripts/syndication/render-card')
    expect(Object.keys(ACT_PILL).sort()).toEqual(['cultural', 'deep-cut', 'personal'])
  })
})

// ── The renderer draws what the post says ───────────────────────────────────

describe('the tier decision lives in ONE place', () => {
  it('does not re-resolve archive photography behind the pipeline\'s back', async () => {
    // THE BUG. renderCard used to call getShowAsset(lead) itself, which was right when it
    // was the only path to tier 1 — and wrong the moment #416 taught the pipeline to promote
    // a published post. `resolveImage` and `upgradeToOwnPhotography` both REFUSE to put an
    // artist photograph on a venue-subject post, and re-resolving walked past both.
    //
    // Measured live: `universal-amphitheater-5-shows-over-3-decades` is a venue-loyalty post
    // whose stored image is correctly an album cover, and the renderer drew a Howard Jones
    // frame shot at YouTube Theatre in 2024 — different act, different venue, years after
    // Universal was demolished.
    //
    // Asserted on the IMPORT, not on a substring of the body — the body still explains the
    // bug in prose, and a test that greps for the function name matches its own comment.
    // The module cannot call what it does not import.
    const { readFileSync } = await import('fs')
    const src = readFileSync('scripts/syndication/render-card.ts', 'utf8')
    const imports = src.slice(0, src.indexOf('export const CARD_WIDTH'))
    expect(imports).not.toContain('getShowAsset')
  })

  it('takes a PAYLOAD and nothing else — no post, no sources', async () => {
    // The structural fix for the whole bug class. The renderer used to take (post, sources)
    // and re-derive its own tier, night, image and credit while `buildPayload` derived the
    // same things for the adapters. Five bugs on 2026-08-28 came from that, and each fix
    // caught one symptom.
    //
    // Handing it the payload does not catch the sixth — it makes the sixth impossible.
    // Asserted on the signature and the imports, because those are what would have to change
    // for a lookup to come back.
    const { readFileSync } = await import('fs')
    const src = readFileSync('scripts/syndication/render-card.ts', 'utf8')
    const sig = src.slice(src.indexOf('export async function renderCard('), src.indexOf('): Promise<RenderResult>'))
    expect(sig).toContain('payload: SyndicationPayload')
    expect(sig).not.toContain('post:')
    expect(sig).not.toContain('sources')

    // The derivation helpers it no longer needs. If any comes back, so does the bug class.
    const imports = src.slice(0, src.indexOf('export const CARD_WIDTH'))
    for (const gone of ['getShowAsset', 'buildCredit', 'cardConcert', 'classifyImageUrl', 'showByline']) {
      expect(imports, `renderer re-imported ${gone}`).not.toContain(gone)
    }
  })
})

// ── The quality ladder (#342) ───────────────────────────────────────────────

describe('encodeUnder', () => {
  const png = async (w: number, h: number) => {
    const sharp = (await import('sharp')).default
    // Noise, not flat colour — a flat image compresses to nothing and would pass any ceiling.
    const px = Buffer.alloc(w * h * 3)
    for (let i = 0; i < px.length; i++) px[i] = (i * 2654435761) % 256
    return sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer()
  }

  it('lands on q82, the value #342 specifies, when there is room', async () => {
    const { encodeUnder } = await import('../../scripts/syndication/render-card')
    const { quality, buffer } = await encodeUnder(await png(600, 400), 1_000_000)
    expect(quality).toBe(82)
    expect(buffer.length).toBeLessThanOrEqual(1_000_000)
  })

  it('steps down until it fits rather than using one fixed setting', async () => {
    // #342's own argument: one quality is either wasteful or over the limit, and which of
    // the two depends on the photograph.
    const { encodeUnder } = await import('../../scripts/syndication/render-card')
    const big = await png(1200, 630)
    const roomy = await encodeUnder(big, 1_000_000)
    const tight = await encodeUnder(big, Math.floor(roomy.buffer.length * 0.7))
    expect(tight.quality).toBeLessThan(roomy.quality)
    expect(tight.buffer.length).toBeLessThan(roomy.buffer.length)
  })

  it('returns the smallest it managed rather than throwing at the floor', async () => {
    // A card slightly over a limit is a decision for the adapter. Throwing here turns a
    // large photograph into a dropped post at 10am, unattended.
    const { encodeUnder } = await import('../../scripts/syndication/render-card')
    const { quality, buffer } = await encodeUnder(await png(1200, 630), 1)
    expect(quality).toBe(50)
    expect(buffer.length).toBeGreaterThan(1)
  })

  it('never returns the PNG it was handed', async () => {
    // quality: 0 would mean no ladder step ran at all, which is a silent PNG on a channel
    // that asked for JPEG.
    const { encodeUnder } = await import('../../scripts/syndication/render-card')
    expect((await encodeUnder(await png(200, 200), 10)).quality).toBeGreaterThan(0)
  })
})

describe('the byte ceiling', () => {
  it('is Bluesky\'s hard limit, on BOTH formats', async () => {
    // Instagram has no such limit today, but a ceiling that exists on one path only is a
    // ceiling nobody remembers when a third format arrives.
    const { FORMATS } = await import('../../scripts/syndication/render-card')
    expect(FORMATS.wide.maxBytes).toBe(1_000_000)
    expect(FORMATS['4x5'].maxBytes).toBe(1_000_000)
  })
})

describe('the byline pill', () => {
  const vals = (byline: string) => ({
    imageDataUri: 'data:,', alt: 'a', byline, acts: 'A', hook: 'H', hookSize: 50, meta: 'm', pill: '#000',
  })

  it('is not drawn at all when there is no byline', async () => {
    // Tier 2 has no byline by design. It used to render an empty pill — a grey dash in the
    // corner of every press shot.
    const { FORMATS } = await import('../../scripts/syndication/render-card')
    for (const format of Object.values(FORMATS)) {
      expect(format.template(vals(''))).not.toContain('id="byline"')
      expect(format.template(vals('Photo: Mike Morper'))).toContain('id="byline"')
    }
  })
})

describe('a card for a day with several shows', () => {
  it('leads with the date', async () => {
    const { monthDay } = await import('../../scripts/syndication/render-card')
    expect(monthDay('2026-06-04')).toBe('June 4')
    expect(monthDay('1986-12-21')).toBe('December 21')
  })

  it('lists a row a show, marks the year the picture is from, and escapes names', async () => {
    const { dayRows } = await import('../../scripts/syndication/render-card')
    const html = dayRows([
      { year: 1985, artist: 'Howard Jones', venue: 'Irvine Meadows' },
      { year: 2026, artist: 'Hall & Oates', venue: 'Hollywood Bowl' },
    ], 2026)
    expect(html).toContain('color:inherit;">1985<')
    expect(html).toContain('color:#fff;">2026<')
    expect(html).toContain('Hall &amp; Oates')
    expect(html.indexOf('Howard Jones')).toBeLessThan(html.indexOf('Hollywood Bowl'))
    // A long name is cut, never wrapped, so the rows keep their count.
    expect(html.match(/text-overflow:ellipsis/g)).toHaveLength(4)
  })
})

describe('yearsAgo', () => {
  it('is the anniversary eyebrow', async () => {
    const { yearsAgo } = await import('../../scripts/syndication/render-card')
    expect(yearsAgo(10)).toBe('10 years ago today')
    expect(yearsAgo(1)).toBe('1 year ago today')
    expect(yearsAgo(undefined)).toBe('On this day')
  })
})
