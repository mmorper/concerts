import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { linkifyProse, footerLinks, FOOTER_LINKS_MAX } from '../../src/components/liner-notes/linkifyProse'
import type { DeepLink } from '../../src/types/liner-notes'

const link = (label: string, url = `/?x=${encodeURIComponent(label)}`): DeepLink => ({ label, url, type: 'artist' })
const html = (prose: string, links: DeepLink[]) =>
  renderToStaticMarkup(<MemoryRouter><p>{linkifyProse(prose, links, '#000')}</p></MemoryRouter>)
const count = (s: string, needle: string) => s.split(needle).length - 1

describe('linkifyProse', () => {
  it('links a label where the text has it', () => {
    const out = html('I saw The Band at The Amphitheatre.', [link('The Band'), link('The Amphitheatre')])
    expect(count(out, '<a ')).toBe(2)
    expect(out).toContain('>The Band</a>')
  })

  it('links only the first mention', () => {
    const out = html('The Band opened. The Band closed. The Band came back.', [link('The Band')])
    expect(count(out, '<a ')).toBe(1)
    expect(count(out, 'The Band')).toBe(3)
  })

  it('prefers the longer of two labels that overlap', () => {
    const out = html('The Band Orchestra played, then The Band.', [link('The Band'), link('The Band Orchestra')])
    expect(out).toContain('>The Band Orchestra</a>')
    expect(count(out, '<a ')).toBe(2)
  })

  it('keeps emphasis and links inside it', () => {
    const out = html('They played *The Band Album* in full.', [link('The Band')])
    expect(out).toContain('<em>')
    expect(count(out, '<a ')).toBe(1)
  })
})

describe('footerLinks', () => {
  const few = [link('The Band'), link('Somewhere Else')]

  it('shows a short list whole, as every older note has it', () => {
    expect(footerLinks({ prose: 'I saw The Band.', deepLinks: few })).toEqual(few)
  })

  it('leaves out of a long list what the text already links', () => {
    const many = [...Array.from({ length: FOOTER_LINKS_MAX }, (_, i) => link(`Act ${i}`)), link('Act 0 setlist, July 2026')]
    const prose = many.slice(0, FOOTER_LINKS_MAX).map(l => l.label).join(', ')
    expect(footerLinks({ prose, deepLinks: many }).map(l => l.label)).toEqual(['Act 0 setlist, July 2026'])
  })
})
