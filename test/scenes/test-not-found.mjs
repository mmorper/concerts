/**
 * Not-found page — the catch-all route (src/components/not-found/NotFoundPage.tsx).
 *
 * Cloudflare Pages serves index.html for every path, so any URL reaches the router. Before
 * the catch-all, an unknown path rendered a blank page. This checks, in a real browser:
 *   - an unknown path renders the not-found page, with the noindex tag and its tab title
 *   - leaving it through the in-app link removes noindex and restores the title (SPA
 *     navigation keeps the document, so a leaked tag would de-index the real page)
 *   - every real route still renders its own page, not the catch-all
 *
 * The page_not_found event's parameters are unit-tested in test/utils/not-found-event.test.ts.
 * The event itself can't be observed here: the test build has no GA measurement ID.
 */

import { setupBrowser, CONFIG, delay } from '../utils/helpers.mjs'

const NOT_FOUND_TITLE = 'Page not found'

/** Routes in src/App.tsx that must never fall through to the catch-all. */
const REAL_ROUTES = [
  '/',
  '/about',
  '/liner-notes',
  '/whats-playing',
  '/how-it-works',
  '/how-it-works/the-archive',
  '/how-it-works/now-spinning',
  '/changelog',
  '/ask',
  '/cascade'
]

const state = page =>
  page.evaluate(() => ({
    path: location.pathname,
    title: document.title,
    h1: document.querySelector('h1')?.innerText.trim() ?? null,
    noindex: document.querySelectorAll('meta[name="robots"][content="noindex"]').length
  }))

async function runNotFoundTest() {
  console.log('🧪 Not-found page\n')

  const { browser, page } = await setupBrowser({ headless: true })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const failures = []
  const check = (ok, label) => {
    console.log(`  ${ok ? '✓' : '✗'} ${label}`)
    if (!ok) failures.push(label)
  }

  try {
    // 1. An unknown path
    await page.goto(`${CONFIG.BASE_URL}/aipac`, { waitUntil: 'networkidle2', timeout: CONFIG.TIMEOUTS.navigation })
    await page.waitForSelector('h1', { timeout: CONFIG.TIMEOUTS.navigation })
    await delay(300)
    const unknown = await state(page)
    console.log('Unknown path (/aipac):')
    check(unknown.h1 === NOT_FOUND_TITLE, `renders "${NOT_FOUND_TITLE}" (got ${JSON.stringify(unknown.h1)})`)
    check(unknown.noindex === 1, `exactly one noindex tag (got ${unknown.noindex})`)
    check(unknown.title.startsWith(NOT_FOUND_TITLE), `tab title set (got ${JSON.stringify(unknown.title)})`)

    // 2. Leaving through the in-app link
    const [link] = await page.$$('xpath/.//a[normalize-space()="Back to the archive"]')
    if (!link) {
      check(false, '"Back to the archive" link present')
    } else {
      await link.click()
      await delay(CONFIG.TIMEOUTS.interaction)
      const after = await state(page)
      console.log('\nAfter "Back to the archive":')
      check(after.path === '/', `lands on / (got ${after.path})`)
      check(after.noindex === 0, `noindex removed (got ${after.noindex})`)
      check(!after.title.startsWith(NOT_FOUND_TITLE), `tab title restored (got ${JSON.stringify(after.title)})`)
    }

    // 3. Real routes never fall through
    console.log('\nReal routes:')
    for (const route of REAL_ROUTES) {
      await page.goto(`${CONFIG.BASE_URL}${route}`, { waitUntil: 'networkidle2', timeout: CONFIG.TIMEOUTS.navigation })
      await delay(500)
      const s = await state(page)
      check(s.h1 !== NOT_FOUND_TITLE && s.noindex === 0, `${route} is not the not-found page`)
    }

    if (pageErrors.length > 0) {
      failures.push(`${pageErrors.length} uncaught page error(s):\n    - ${pageErrors.join('\n    - ')}`)
    }

    if (failures.length > 0) {
      console.error('\n❌ Not-found test failed:\n')
      for (const failure of failures) console.error(`  • ${failure}`)
      throw new Error(`${failures.length} not-found check(s) failed`)
    }

    console.log('\n✅ Not-found page renders, cleans up after itself, and leaves real routes alone')
  } finally {
    await browser.close()
  }
}

runNotFoundTest().catch(error => {
  console.error(`\n💥 ${error.message}`)
  process.exit(1)
})
