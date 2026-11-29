/**
 * The `page_not_found` GA event's parameters (NotFoundPage).
 *
 * The event is how bot traffic on made-up paths gets filtered out of GA reports, so its
 * parameters must survive GA4's 100-character cap on values, and an empty referrer must
 * still produce a value you can filter on. Rendering, the route and noindex are covered
 * in a real browser by test/scenes/test-not-found.mjs.
 */
import { describe, it, expect } from 'vitest'
import { notFoundEventParams } from '../../src/components/not-found/NotFoundPage'

describe('notFoundEventParams', () => {
  it('passes a short path and referrer through unchanged', () => {
    expect(notFoundEventParams('/aipac', 'https://example.com/')).toEqual({
      page_path: '/aipac',
      referrer: 'https://example.com/',
    })
  })

  it('labels a direct visit, so it is filterable rather than blank', () => {
    expect(notFoundEventParams('/2000gt', '').referrer).toBe('(none)')
  })

  it('keeps both values within GA4’s 100-character limit', () => {
    const long = '/' + 'x'.repeat(300)
    const params = notFoundEventParams(long, 'https://example.com' + long)
    expect(params.page_path).toHaveLength(100)
    expect(params.referrer).toHaveLength(100)
    expect(params.page_path).toBe(long.slice(0, 100))
  })
})
