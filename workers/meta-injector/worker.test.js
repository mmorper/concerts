import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import worker from './worker.js'
import howItWorks from '../../public/data/how-it-works.json'
import { readFileSync } from 'node:fs'

/**
 * This Worker sits in front of **every request to concerts.morperhaus.org**, so
 * its blast radius is the whole site rather than the feature it implements. The
 * tests here are weighted accordingly: most of them assert that traffic it
 * should not touch passes through untouched, because that is the failure that
 * takes the site down for humans.
 *
 * Meta-tag *content* is deliberately under-tested — it degrades to the generic
 * card, which is a cosmetic problem. Passthrough is not.
 */

const HTML = '<html><head><title>Morperhaus Concert Archives</title></head><body></body></html>'

// The SPA's index.html as Pages serves it for any path with no file: it carries the React root.
const SHELL =
  '<html><head><title>Morperhaus Concert Archives</title></head><body><div id="root"></div></body></html>'

// The real `index.html` head, trimmed to the tags the injector rewrites. `HTML`
// alone carries no <meta>, so the replace would no-op and a description
// assertion against it would pass on an empty match rather than on content.
const PAGE =
  '<html><head><title>Morperhaus Concert Archives</title>' +
  '<link rel="canonical" href="https://concerts.morperhaus.org/" />' +
  '<meta name="description" content="A visual love letter to 5+ decades of live music." />' +
  '<meta property="og:title" content="Morperhaus Concert Archives" />' +
  '<meta property="og:description" content="A visual love letter to 5+ decades of live music." />' +
  '<meta property="og:url" content="https://concerts.morperhaus.org/" />' +
  '<meta property="og:image" content="https://concerts.morperhaus.org/og-image.jpg" />' +
  '<meta property="twitter:url" content="https://concerts.morperhaus.org/" />' +
  '<meta property="twitter:title" content="Morperhaus Concert Archives" />' +
  '<meta property="twitter:description" content="A visual love letter to 5+ decades of live music." />' +
  '<meta property="twitter:image" content="https://concerts.morperhaus.org/og-image.jpg" />' +
  '</head><body></body></html>'

const GOOGLEBOT =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

function htmlResponse(body = HTML, init = {}) {
  // `...init` must come FIRST. Spreading it last overwrote the merged headers
  // with init.headers alone, dropping Content-Type — so the worker saw a
  // non-HTML response and passed it through. The header-preservation test then
  // passed by exercising passthrough rather than the code it names, and a
  // mutation that stopped preserving headers went undetected.
  return new Response(body, {
    ...init,
    status: init.status ?? 200,
    headers: { 'Content-Type': 'text/html;charset=UTF-8', ...(init.headers ?? {}) },
  })
}

function req(path, { ua = GOOGLEBOT, accept = 'text/html' } = {}) {
  return new Request(`https://concerts.morperhaus.org${path}`, {
    headers: { 'User-Agent': ua, Accept: accept },
  })
}

const ctx = { waitUntil: vi.fn() }

describe('meta-injector worker', () => {
  beforeEach(() => {
    // mockImplementation, not mockResolvedValue: a Response body can only be read
    // once, so returning the *same* object made every injector hit "body is
    // locked" and pass via its catch block instead of the path under test.
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => htmlResponse()))
    // caches.default — the worker's same-origin JSON cache.
    vi.stubGlobal('caches', {
      default: { match: vi.fn().mockResolvedValue(undefined), put: vi.fn().mockResolvedValue(undefined) },
    })
    ctx.waitUntil.mockClear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // ── Passthrough: the failures that would break the site ────────────────────

  describe('passthrough', () => {
    it('gives a person the same page as a bot', async () => {
      // A page that differs by User-Agent is cloaking to a security crawler (see worker.js).
      const asBot = await (await worker.fetch(req('/?scene=artists&artist=depeche-mode'), {}, ctx)).text()
      const asPerson = await (
        await worker.fetch(req('/?scene=artists&artist=depeche-mode', { ua: CHROME }), {}, ctx)
      ).text()

      expect(asPerson).toBe(asBot)
    })

    it.each([
      '/data/concerts.json',
      '/assets/index-abc123.js',
      '/favicon.ico',
      '/sitemap.xml',
      '/robots.txt',
      '/images/venues/fallback.jpg',
    ])('passes %s through even for a bot', async (path) => {
      // Served AS text/html on purpose. If the response were non-HTML, the
      // content-type check downstream would pass it through anyway and this test
      // would hold even with the asset guard deleted — which is exactly how a
      // mutation removing that guard initially survived.
      vi.mocked(fetch).mockImplementation(async () =>
        htmlResponse('asset-body-not-a-page')
      )

      const res = await worker.fetch(req(path), {}, ctx)

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(await res.text()).toBe('asset-body-not-a-page')
    })

    it('passes through a non-HTML response', async () => {
      vi.mocked(fetch).mockResolvedValue(
        new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      )

      const res = await worker.fetch(req('/liner-notes'), {}, ctx)

      expect(await res.text()).toBe('{"ok":true}')
    })

    it('passes through a non-OK response rather than injecting into an error page', async () => {
      vi.mocked(fetch).mockResolvedValue(
        new Response('not found', { status: 404, headers: { 'Content-Type': 'text/html' } })
      )

      const res = await worker.fetch(req('/liner-notes'), {}, ctx)

      expect(res.status).toBe(404)
      expect(await res.text()).toBe('not found')
    })
  })

  // ── Bot detection ──────────────────────────────────────────────────────────

  describe('bot detection', () => {
    it.each([
      ['Googlebot', GOOGLEBOT],
      ['facebookexternalhit', 'facebookexternalhit/1.1'],
      ['Twitterbot', 'Twitterbot/1.0'],
      ['Slackbot', 'Slackbot-LinkExpanding 1.0'],
      ['ClaudeBot', 'Mozilla/5.0 (compatible; ClaudeBot/1.0)'],
      ['GPTBot', 'Mozilla/5.0 (compatible; GPTBot/1.0)'],
    ])('treats %s as a bot', async (_name, ua) => {
      const res = await worker.fetch(req('/', { ua }), {}, ctx)
      // Only the cache lifetime differs for a bot; the page itself never does.
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600')
    })

    it.each([
      ['an empty User-Agent', ''],
      ['a browser', CHROME],
    ])('does not treat %s as a bot', async (_name, ua) => {
      const res = await worker.fetch(req('/', { ua }), {}, ctx)
      expect(res.headers.get('Cache-Control')).not.toBe('public, max-age=3600')
    })
  })

  // ── Real 404s ──────────────────────────────────────────────────────────────

  describe('a path the app does not have', () => {
    beforeEach(() => {
      vi.mocked(fetch).mockImplementation(async () => htmlResponse(SHELL))
    })

    it.each([
      '/.env',
      '/wp-login.php',
      '/.git/config',
      '/definitely-not-a-page',
      '/.well-known/security.txt',
      '/data/missing.json',
      '/assets/index-gone.js',
    ])('answers %s with a 404 when origin fell back to the app shell', async (path) => {
      for (const ua of [GOOGLEBOT, CHROME]) {
        const res = await worker.fetch(req(path, { ua, accept: '*/*' }), {}, ctx)
        expect(res.status).toBe(404)
        // The app's own not-found page still renders for a person.
        expect(await res.text()).toBe(SHELL)
      }
    })

    it.each([
      '/',
      '/about',
      '/about/',
      '/liner-notes',
      '/liner-notes/some-post',
      '/liner-notes/rss',
      '/how-it-works/the-archive',
      '/dashboard/anything',
      '/ask',
    ])('serves the app route %s with a 200', async (path) => {
      const res = await worker.fetch(req(path), {}, ctx)
      expect(res.status).toBe(200)
    })

    it('leaves a static HTML page at an unrouted path alone', async () => {
      // public/*.html pages carry no React root, so they are real files, not a fallback.
      vi.mocked(fetch).mockImplementation(async () => htmlResponse(HTML))
      const res = await worker.fetch(req('/some-static-page'), {}, ctx)
      expect(res.status).toBe(200)
    })

    it('knows every route src/App.tsx declares', async () => {
      // Guards the copy of the route list in worker.js. A route added to the app and not to the
      // Worker would 404 in production while the app itself renders it.
      const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
      const paths = [...app.matchAll(/<Route path="([^"]+)"/g)]
        .map((m) => m[1])
        .filter((p) => p !== '*' && p !== '/ask-dev') // the not-found route; a dev-only harness
      expect(paths.length).toBeGreaterThan(10)

      for (const path of paths) {
        const concrete = path.replace(/:[^/]+/g, 'x').replace(/\*$/, 'x')
        const res = await worker.fetch(req(concrete), {}, ctx)
        expect(res.status, path).toBe(200)
      }
    })
  })

  // ── Injection actually happens ─────────────────────────────────────────────

  describe('injection', () => {
    /** Serve the page, and real-shaped JSON for whatever the injector asks for. */
    function serveWithData(data) {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/')) {
          return new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return htmlResponse()
      })
    }

    it('rewrites the title for a bot on a liner-note permalink', async () => {
      serveWithData({
        posts: [
          {
            slug: 'my-post',
            headline: 'A Very Specific Headline',
            prose: 'Some prose about the show.',
            image: { url: 'https://cdn.test/x.jpg', alt: 'x', source: 'venue' },
            category: 'personal',
            publishedAt: '2026-07-01T00:00:00.000Z',
          },
        ],
      })

      const res = await worker.fetch(req('/liner-notes/my-post'), {}, ctx)
      const body = await res.text()

      expect(body).toContain('A Very Specific Headline')
      // The generic title must be gone, or the card is still the default one.
      expect(body).not.toMatch(/<title>Morperhaus Concert Archives<\/title>/)
    })

    it('answers at the address of an older note the post replaced, with the new note\'s own card', async () => {
      const data = {
        posts: [
          {
            slug: 'my-post',
            formerSlugs: ['an-older-post'],
            headline: 'A Very Specific Headline',
            prose: 'Some prose about the show.',
            image: { url: 'https://cdn.test/x.jpg', alt: 'x', source: 'venue' },
            category: 'personal',
            publishedAt: '2026-07-01T00:00:00.000Z',
          },
        ],
      }
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/')) return new Response(JSON.stringify(data), { status: 200 })
        return htmlResponse(PAGE)
      })

      const body = await (await worker.fetch(req('/liner-notes/an-older-post'), {}, ctx)).text()

      expect(body).toContain('A Very Specific Headline')
      expect(body).toContain('/og/liner-notes/my-post.png')
      expect(body).not.toContain('/og/liner-notes/an-older-post.png')
    })

    it('gives a person the same permalink head as a bot', async () => {
      const data = {
        posts: [
          {
            slug: 'my-post',
            headline: 'A Very Specific Headline',
            prose: 'Some prose about the show.',
            image: { url: 'https://cdn.test/x.jpg', alt: 'x', source: 'venue' },
            category: 'personal',
            publishedAt: '2026-07-01T00:00:00.000Z',
          },
        ],
      }
      serveWithData(data)
      const asBot = await (await worker.fetch(req('/liner-notes/my-post'), {}, ctx)).text()
      serveWithData(data)
      const asPerson = await (await worker.fetch(req('/liner-notes/my-post', { ua: CHROME }), {}, ctx)).text()

      expect(asPerson).toContain('A Very Specific Headline')
      expect(asPerson).toBe(asBot)
    })
  })

  // ── Artist counts ──────────────────────────────────────────────────────────

  describe('share image for one photo', () => {
    const concerts = {
      concerts: [
        { date: '2026-09-16', headliner: 'Thompson Twins', headlinerNormalized: 'thompson-twins', venue: 'Pavilion Theatre', city: 'Glasgow, UK' },
      ],
    }
    const IMAGE = 'https://concerts.morperhaus.org/og/shows/2026-09-16-thompson-twins-10.jpg'
    const LINK = '/?scene=artists&artist=thompson-twins&show=2026-09-16'

    function serve(shareImageType) {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/og/shows/')) {
          return new Response(null, { status: 200, headers: { 'Content-Type': shareImageType } })
        }
        if (url.includes('/data/concerts.json')) return new Response(JSON.stringify(concerts), { status: 200 })
        if (url.includes('/data/')) return new Response('{}', { status: 200 })
        return htmlResponse(PAGE)
      })
    }

    it('uses the photo as the og and twitter image', async () => {
      serve('image/jpeg')
      const body = await (await worker.fetch(req(`${LINK}&photo=thompson-twins-10`), {}, ctx)).text()
      expect(body).toContain(`<meta property="og:image" content="${IMAGE}" />`)
      expect(body).toContain(`<meta property="twitter:image" content="${IMAGE}" />`)
      expect(body).toContain('A photo from Thompson Twins at Pavilion Theatre')
      expect(body).toContain('&amp;photo=thompson-twins-10')
    })

    it('falls back to the show card when the SPA answers for a file that is not there', async () => {
      serve('text/html')
      const body = await (await worker.fetch(req(`${LINK}&photo=thompson-twins-99`), {}, ctx)).text()
      expect(body).not.toContain('/og/shows/')
      expect(body).toContain('The setlist from Thompson Twins')
    })

    it('calls a clip a video, under its own card', async () => {
      serve('image/jpeg')
      const body = await (await worker.fetch(req(`${LINK}&photo=thompson-twins-01-video`), {}, ctx)).text()
      expect(body).toContain('/og/shows/2026-09-16-thompson-twins-01-video.jpg')
      expect(body).toContain('A video from Thompson Twins at Pavilion Theatre')
      expect(body).toContain('&amp;photo=thompson-twins-01-video')
    })

    it('previews a video with no card as the show', async () => {
      serve('text/html')
      const body = await (await worker.fetch(req(`${LINK}&photo=thompson-twins-01-video`), {}, ctx)).text()
      expect(body).not.toContain('/og/shows/')
      expect(body).not.toContain('A video from')
      expect(body).toContain('The setlist from Thompson Twins')
    })

    // The real strings. Until these were listed, a link shared on either channel got the site card.
    it.each([
      ['Bluesky', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app) Chrome/120.0 Safari/537.36'],
      ['Mastodon', 'Mastodon/4.5.0 (http.rb/5.2.0; +https://mastodon.social/) Bot'],
    ])('gives %s the card', async (_channel, ua) => {
      serve('image/jpeg')
      const body = await (await worker.fetch(req(`${LINK}&photo=thompson-twins-10`, { ua }), {}, ctx)).text()
      expect(body).toContain(`<meta property="og:image" content="${IMAGE}" />`)
    })

    it('never builds a URL from a malformed photo value', async () => {
      serve('image/jpeg')
      const body = await (await worker.fetch(req(`${LINK}&photo=..%2F..%2Fsecret`), {}, ctx)).text()
      expect(body).not.toContain('/og/shows/')
    })
  })

  // A deep link that names the homepage as its real page is invisible to search, and the failure
  // is silent: every other tag on the page looks right.
  describe('canonical', () => {
    const SITE = 'https://concerts.morperhaus.org'
    const concerts = {
      concerts: [
        { date: '2026-09-16', year: 2026, headliner: 'Thompson Twins', headlinerNormalized: 'thompson-twins', venue: 'Pavilion Theatre', venueNormalized: 'pavilion-theatre', city: 'Glasgow', state: 'UK', genreNormalized: 'new-wave' },
      ],
    }
    const artists = { 'thompson-twins': { name: 'Thompson Twins' } }
    const venues = { 'pavilion-theatre': { name: 'Pavilion Theatre', city: 'Glasgow', state: 'UK' } }
    const liner = { posts: [{ slug: 'a-note', headline: 'A Note', prose: 'Short.' }] }

    function serve() {
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = String(input?.url ?? input)
        const json = (body) => new Response(JSON.stringify(body), { status: 200 })
        if (url.includes('/og/shows/')) {
          return new Response(null, { status: 200, headers: { 'Content-Type': init?.method === 'HEAD' ? 'image/jpeg' : 'text/html' } })
        }
        if (url.includes('/data/concerts.json')) return json(concerts)
        if (url.includes('/data/artists-metadata.json')) return json(artists)
        if (url.includes('/data/venues-metadata.json')) return json(venues)
        if (url.includes('/data/liner-notes.json')) return json(liner)
        if (url.includes('/data/how-it-works.json')) return json(howItWorks)
        if (url.includes('/data/')) return json({})
        return htmlResponse(PAGE)
      })
    }

    async function headOf(path) {
      serve()
      return (await worker.fetch(req(path), {}, ctx)).text()
    }
    const canonical = (href) => `<link rel="canonical" href="${href.replaceAll('&', '&amp;')}" />`

    it.each([
      ['an artist', '/?scene=artists&artist=thompson-twins'],
      ['a show', '/?scene=artists&artist=thompson-twins&show=2026-09-16'],
      ['a venue', '/?scene=venues&venue=pavilion-theatre'],
      ['a venue on the map', '/?scene=geography&venue=pavilion-theatre'],
      ['a genre', '/?scene=genres&genre=new-wave'],
      ['a region', '/?scene=geography&region=glasgow'],
      ['a scene', '/?scene=timeline'],
      ['a liner note', '/liner-notes/a-note'],
      ['the liner notes feed', '/liner-notes'],
      ['how it works', '/how-it-works'],
      ['the cascade chapter', '/how-it-works/the-archive'],
      ['the Now Spinning chapter', '/how-it-works/now-spinning'],
      ["what's playing", '/whats-playing'],
      ['the about page', '/about'],
    ])('names %s as its own page', async (_, path) => {
      expect(await headOf(path)).toContain(canonical(`${SITE}${path}`))
    })

    it('gives the Ask scene its own title, not the timeline card', async () => {
      const body = await headOf('/?scene=ask')
      expect(body).toContain('<title>Ask the Archive | Morperhaus Concert Archives</title>')
      expect(body).toContain('property="og:title" content="Ask the Archive | Morperhaus Concert Archives"')
      expect(body).toContain(canonical(`${SITE}/?scene=ask`))
    })

    it('previews the Now Spinning chapter with its own card and the living-room photo', async () => {
      const body = await headOf('/how-it-works/now-spinning')
      expect(body).toContain('<title>How Now Spinning Works | Morperhaus Concert Archives</title>')
      expect(body).toContain(`property="og:image" content="${SITE}/og/how-it-works/now-spinning.jpg"`)
      expect(body).toContain(`property="twitter:image" content="${SITE}/og/how-it-works/now-spinning.jpg"`)
      expect(body).not.toContain('noindex')
    })

    it('describes the How It Works landing page as the section, and the cascade as its chapter', async () => {
      const landing = await headOf('/how-it-works')
      expect(landing).toContain('<title>How It Works | Morperhaus Concert Archives</title>')
      expect(landing).not.toContain('one real row of the spreadsheet')
      const cascade = await headOf('/how-it-works/the-archive')
      expect(cascade).toContain('<title>How the Archive Is Built | Morperhaus Concert Archives</title>')
      expect(cascade).toContain('one real row of the spreadsheet')
    })

    it.each([howItWorks.landing, ...howItWorks.chapters].map((p) => [p.path, p]))(
      'gives %s its own title, description and share card, from public/data/how-it-works.json',
      async (path, page) => {
        const body = await headOf(path)
        expect(body).toContain(`<title>${page.share.title}</title>`)
        expect(body).toContain(`property="og:image" content="${SITE}${page.share.image}"`)
        expect(body).toContain(`property="twitter:image" content="${SITE}${page.share.image}"`)
        expect(body).toContain(`property="twitter:title" content="${page.share.title}"`)
        expect(body).not.toContain('og-image.jpg')
        expect(body).not.toMatch(/\{(concerts|years)\}/)
      },
    )

    // Serve everything as headOf does, except the given data file, then render the page.
    async function headWith(path, file, response) {
      serve()
      const served = vi.mocked(fetch).getMockImplementation()
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input?.url ?? input).includes(file) ? response() : served(input, init),
      )
      return (await worker.fetch(req(path), {}, ctx)).text()
    }

    it.each([
      ['missing', () => new Response('Not found', { status: 404 })],
      ['not JSON', () => new Response('<html>oops</html>', { status: 200 })],
    ])('leaves How It Works on the generic card when the list is %s', async (_, response) => {
      for (const path of ['/how-it-works', '/how-it-works/the-archive']) {
        const body = await headWith(path, '/data/how-it-works.json', response)
        expect(body).toContain('og-image.jpg')
        expect(body).not.toContain('/og/how-it-works/')
      }
    })

    it('leaves the page unchanged when its description needs concerts.json and that fails', async () => {
      const page = howItWorks.chapters.find((c) => /\{(concerts|years)\}/.test(c.share.description))
      expect(page).toBeDefined()
      const body = await headWith(page.path, '/data/concerts.json', () => new Response('down', { status: 500 }))
      expect(body).toContain('og-image.jpg')
      expect(body).not.toContain(page.share.title)
      expect(body).not.toMatch(/\{(concerts|years)\}/)
    })

    it('leaves a How It Works path that is not in the list on the generic card', async () => {
      const body = await headOf('/how-it-works/not-a-chapter')
      expect(body).toContain('og-image.jpg')
      expect(body).not.toContain('/og/how-it-works/')
    })

    it('leaves the homepage canonical on the homepage', async () => {
      expect(await headOf('/')).toContain(canonical(`${SITE}/`))
    })

    it('does not give a path the SPA merely answers a canonical of its own', async () => {
      expect(await headOf('/nothing-here')).toContain(canonical(`${SITE}/`))
    })

    it('points a still at its show, while its share link stays intact', async () => {
      const body = await headOf('/?scene=artists&artist=thompson-twins&show=2026-09-16&photo=thompson-twins-10')
      expect(body).toContain(canonical(`${SITE}/?scene=artists&artist=thompson-twins&show=2026-09-16`))
      expect(body).toContain('property="og:url" content="https://concerts.morperhaus.org/?scene=artists&amp;artist=thompson-twins&amp;show=2026-09-16&amp;photo=thompson-twins-10"')
    })

    it('gives a clip its own canonical', async () => {
      const link = '/?scene=artists&artist=thompson-twins&show=2026-09-16&photo=thompson-twins-01-video'
      expect(await headOf(link)).toContain(canonical(`${SITE}${link}`))
    })

    it('drops campaign parameters from the canonical', async () => {
      const body = await headOf('/?scene=artists&artist=thompson-twins&utm_source=bluesky&utm_medium=social')
      expect(body).toContain(canonical(`${SITE}/?scene=artists&artist=thompson-twins`))
    })

    it('names the show in the twitter tags as well', async () => {
      const body = await headOf('/?scene=artists&artist=thompson-twins&show=2026-09-16')
      expect(body).toContain('<meta property="twitter:title" content="Thompson Twins at Pavilion Theatre')
      expect(body).toContain('<meta property="twitter:url" content="https://concerts.morperhaus.org/?scene=artists&amp;artist=thompson-twins&amp;show=2026-09-16" />')
    })
  })

  describe('pages with no scene of their own', () => {
    const concerts = { concerts: [{ date: '2026-09-16', year: 2026 }, { date: '1984-04-27', year: 1984 }] }

    function serve() {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/concerts.json')) return new Response(JSON.stringify(concerts), { status: 200 })
        return htmlResponse(PAGE)
      })
    }

    it('gives /about its own title, not the timeline card', async () => {
      serve()
      const body = await (await worker.fetch(req('/about'), {}, ctx)).text()
      expect(body).toContain('<title>About | Morperhaus Concert Archives</title>')
      expect(body).toContain('<meta property="twitter:title" content="About | Morperhaus Concert Archives" />')
      expect(body).toContain('<meta property="twitter:url" content="https://concerts.morperhaus.org/about" />')
      expect(body).toContain('The story behind 2 concerts across 42+ years.')
    })

    it.each(['/about-mcp', '/now-spinning'])('leaves the static %s page exactly as it was served', async (path) => {
      serve()
      const body = await (await worker.fetch(req(path), {}, ctx)).text()
      expect(body).toBe(PAGE)
    })
  })

  describe('a night with no frame named', () => {
    const concerts = {
      concerts: [
        { date: '2016-09-03', headliner: 'Howard Jones', headlinerNormalized: 'howard-jones', venue: 'The Hamilton', city: 'Washington' },
      ],
    }
    const LINK = '/?scene=artists&artist=howard-jones&show=2016-09-03'
    const still = { kind: 'image', date: '2016-09-03', url: '/images/shows/a.jpg', subject: 'artist', artistNormalized: 'howard-jones' }
    const clip = { kind: 'video', date: '2016-09-03', url: 'https://media.morperhaus.org/videos/a.mp4', subject: 'artist', artistNormalized: 'howard-jones' }
    const room = { kind: 'image', date: '2016-09-03', url: '/images/shows/b.jpg', subject: 'venue', artistNormalized: null }
    const opener = { ...still, artistNormalized: 'the-opener' }
    const unpublished = { ...clip, url: null }

    async function description(assets, link = LINK) {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/concerts.json')) return new Response(JSON.stringify(concerts), { status: 200 })
        if (url.includes('/data/media-index.json')) return new Response(JSON.stringify({ assets }), { status: 200 })
        if (url.includes('/data/')) return new Response('{}', { status: 200 })
        return htmlResponse(PAGE)
      })
      const body = await (await worker.fetch(req(link), {}, ctx)).text()
      return body.match(/<meta name="description" content="([^"]*)"/)[1]
    }

    it.each([
      ['stills', [still], 'Photos from Howard Jones'],
      ['the room alone', [room], 'Photos from Howard Jones'],
      ['a clip alone', [clip], 'Video from Howard Jones'],
      ['stills and a clip', [still, clip], 'Photos and video from Howard Jones'],
    ])('names what the gatefold holds: %s', async (_, assets, lead) => {
      expect(await description(assets)).toContain(lead)
    })

    it('does not promise another act\'s frames', async () => {
      expect(await description([opener])).toContain('The setlist from')
    })

    it('does not count a clip that was never published', async () => {
      expect(await description([unpublished])).toContain('The setlist from')
    })

    it('keeps the setlist line when the media index will not load', async () => {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/concerts.json')) return new Response(JSON.stringify(concerts), { status: 200 })
        if (url.includes('/data/media-index.json')) return new Response('nope', { status: 200 })
        if (url.includes('/data/')) return new Response('{}', { status: 200 })
        return htmlResponse(PAGE)
      })
      const body = await (await worker.fetch(req(LINK), {}, ctx)).text()
      expect(body).toContain('The setlist from Howard Jones')
    })
  })

  // Wrong credit here is the same failure as a wrong count below: a confident falsehood, this time
  // read by a search engine. An opener's frame credited to the marquee is fabricated attribution.
  describe('structured data', () => {
    const SITE = 'https://concerts.morperhaus.org'
    const concert = {
      date: '2026-09-16',
      headliner: 'Thompson Twins',
      headlinerNormalized: 'thompson-twins',
      openers: ['Blancmange'],
      venue: 'Pavilion Theatre',
      city: 'Glasgow',
      cityState: 'Glasgow, UK',
    }
    const artists = { 'thompson-twins': { name: 'Thompson Twins' } }
    const own = { kind: 'image', date: '2026-09-16', url: '/images/shows/2026-09-16-thompson-twins-10.jpg', subject: 'artist', artist: 'Thompson Twins', artistNormalized: 'thompson-twins' }
    const opener = { ...own, url: '/images/shows/2026-09-16-blancmange-03.jpg', artist: 'Blancmange', artistNormalized: 'blancmange' }
    const room = { kind: 'image', date: '2026-09-16', url: '/images/shows/2026-09-16-venue-01.jpg', subject: 'venue', artist: null, artistNormalized: null }
    const clip = {
      kind: 'video',
      date: '2026-09-16',
      url: 'https://media.morperhaus.org/videos/2026-09-16-thompson-twins-01.mp4?v=abc',
      poster: 'https://media.morperhaus.org/posters/2026-09-16-thompson-twins-01.jpg?v=def',
      subject: 'artist',
      artist: 'Thompson Twins',
      artistNormalized: 'thompson-twins',
      duration: 14.6,
      song: 'Hold Me Now',
      uploadedAt: '2026-11-01T20:47:21.000Z',
    }
    const openerClip = {
      ...clip,
      url: 'https://media.morperhaus.org/videos/2026-09-16-blancmange-01.mp4?v=abc',
      artist: 'Blancmange',
      artistNormalized: 'blancmange',
      song: null,
    }
    const SHOW = '/?scene=artists&artist=thompson-twins&show=2026-09-16'
    const OPENER_SHOW = '/?scene=artists&artist=blancmange&show=2026-09-16'
    const CLIP = `${SHOW}&photo=thompson-twins-01-video`

    function serve({ assets = [], index, shareImage = 'image/jpeg', aliases = { sameAct: [] }, page = PAGE, night = concert } = {}) {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        const json = (body) => new Response(JSON.stringify(body), { status: 200 })
        if (url.includes('/og/shows/')) return new Response(null, { status: 200, headers: { 'Content-Type': shareImage } })
        if (url.includes('/data/media-index.json')) return index ? index() : json({ assets })
        if (url.includes('/data/concerts.json')) return json({ concerts: [night] })
        if (url.includes('/data/artists-metadata.json')) return json(artists)
        if (url.includes('/data/artist-aliases.json')) return json(aliases)
        if (url.includes('/data/')) return json({})
        return htmlResponse(page)
      })
    }

    async function pageFor(link, options) {
      serve(options)
      return (await worker.fetch(req(link), {}, ctx)).text()
    }

    /** Every object in the page's JSON-LD, read the way a crawler does: parse, don't substring. */
    function objectsIn(body) {
      const blocks = [...body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
      return blocks.flatMap(([, json]) => JSON.parse(json)['@graph'])
    }
    const ofType = (body, type) => objectsIn(body).filter((o) => o['@type'] === type)

    describe('a clip', () => {
      it('gets a complete VideoObject', async () => {
        const body = await pageFor(CLIP, { assets: [clip, own, room] })
        expect(objectsIn(body)).toEqual([
          {
            '@type': 'VideoObject',
            name: 'Thompson Twins: Hold Me Now',
            description: 'Thompson Twins playing "Hold Me Now" at Pavilion Theatre, Glasgow, UK on September 16, 2026. Filmed by Mike Morper.',
            thumbnailUrl: clip.poster,
            contentUrl: clip.url,
            duration: 'PT15S',
            uploadDate: '2026-11-01T20:47:21.000Z',
            about: { '@type': 'MusicGroup', name: 'Thompson Twins' },
            creator: { '@type': 'Person', name: 'Mike Morper' },
            creditText: 'Mike Morper',
          },
        ])
      })

      it('credits the act on the clip, never the headliner', async () => {
        const body = await pageFor(`${OPENER_SHOW}&photo=blancmange-01-video`, { assets: [openerClip] })
        const [video] = ofType(body, 'VideoObject')
        expect(video.name).toBe('Blancmange, September 16, 2026')
        expect(video.about).toEqual({ '@type': 'MusicGroup', name: 'Blancmange' })
        expect(JSON.stringify(video)).not.toContain('Thompson Twins')
      })

      it('is not marked up on a gatefold that does not hold it', async () => {
        const body = await pageFor(`${SHOW}&photo=blancmange-01-video`, { assets: [openerClip] })
        expect(objectsIn(body)).toEqual([])
      })

      it('is not marked up without an upload date, rather than borrowing the concert date', async () => {
        const body = await pageFor(CLIP, { assets: [{ ...clip, uploadedAt: null }] })
        expect(objectsIn(body)).toEqual([])
        expect(body).toContain('A video from Thompson Twins')
      })

      it('stays out of a link with no share image, whose canonical is the show', async () => {
        const body = await pageFor(CLIP, { assets: [clip, own], shareImage: 'text/html' })
        expect(ofType(body, 'VideoObject')).toEqual([])
        expect(ofType(body, 'ImageObject')).toHaveLength(1)
      })

      it('adds no og:video or twitter:player', async () => {
        const body = await pageFor(CLIP, { assets: [clip] })
        expect(body).not.toContain('og:video')
        expect(body).not.toContain('twitter:player')
      })

      // A shared link, so a person gets the same head as a bot: a phone builds the link's preview
      // itself, with a browser's User-Agent (isSharedLink in worker.js).
      it.each([CLIP, SHOW])('gives a person the same head as a bot on %s', async (path) => {
        serve({ assets: [clip, own] })
        const asBot = await (await worker.fetch(req(path), {}, ctx)).text()
        serve({ assets: [clip, own] })
        const asPerson = await (await worker.fetch(req(path, { ua: CHROME }), {}, ctx)).text()
        expect(asPerson).not.toBe(PAGE)
        expect(asPerson).toBe(asBot)
      })
    })

    describe('a show page', () => {
      it('lists a still with its full URL and the owner credited', async () => {
        const body = await pageFor(SHOW, { assets: [own] })
        expect(objectsIn(body)).toEqual([
          {
            '@type': 'ImageObject',
            contentUrl: `${SITE}/images/shows/2026-09-16-thompson-twins-10.jpg`,
            name: 'Thompson Twins at Pavilion Theatre, September 16, 2026',
            about: { '@type': 'MusicGroup', name: 'Thompson Twins' },
            creator: { '@type': 'Person', name: 'Mike Morper' },
            creditText: 'Mike Morper',
          },
        ])
      })

      it('offers no license the owner has not decided on', async () => {
        const [image] = ofType(await pageFor(SHOW, { assets: [own] }), 'ImageObject')
        expect(image).not.toHaveProperty('license')
        expect(image).not.toHaveProperty('acquireLicensePage')
      })

      it('gives a still link the same frames as its show page', async () => {
        const assets = [own, room]
        const show = objectsIn(await pageFor(SHOW, { assets }))
        const still = objectsIn(await pageFor(`${SHOW}&photo=thompson-twins-10`, { assets }))
        expect(still).toEqual(show)
        expect(still).toHaveLength(2)
      })

      it('credits the room to the venue and to no act', async () => {
        const [image] = ofType(await pageFor(SHOW, { assets: [room] }), 'ImageObject')
        expect(image.name).toBe('Pavilion Theatre, September 16, 2026')
        expect(image.about).toEqual({ '@type': 'MusicVenue', name: 'Pavilion Theatre' })
        expect(JSON.stringify(image)).not.toContain('Thompson Twins')
      })

      it('keeps an opener in its own gatefold, credited to the opener', async () => {
        const assets = [own, opener, room]
        const urls = (body) => ofType(body, 'ImageObject').map((o) => o.contentUrl.split('/').pop())

        const headliner = await pageFor(SHOW, { assets })
        expect(urls(headliner)).toEqual(['2026-09-16-thompson-twins-10.jpg', '2026-09-16-venue-01.jpg'])

        const openerPage = await pageFor(OPENER_SHOW, { assets })
        expect(urls(openerPage)).toEqual(['2026-09-16-blancmange-03.jpg', '2026-09-16-venue-01.jpg'])
        expect(ofType(openerPage, 'ImageObject')[0].name).toBe('Blancmange at Pavilion Theatre, September 16, 2026')
      })

      it('credits the billing on the frame when an alias opens the gatefold', async () => {
        const body = await pageFor('/?scene=artists&artist=tom-bailey&show=2026-09-16', {
          assets: [own],
          aliases: { sameAct: [{ canonical: 'tom-bailey', name: 'Tom Bailey', billings: ['tom-bailey', 'thompson-twins'] }] },
        })
        expect(ofType(body, 'ImageObject')[0].name).toBe('Thompson Twins at Pavilion Theatre, September 16, 2026')
      })

      it('claims nothing for an act that was not on the bill', async () => {
        expect(objectsIn(await pageFor('/?scene=artists&artist=depeche-mode&show=2026-09-16', { assets: [own, room] }))).toEqual([])
      })

      it('leaves out clips, posters and anything unpublished', async () => {
        const body = await pageFor(SHOW, { assets: [clip, { ...own, url: null }] })
        expect(objectsIn(body)).toEqual([])
      })

      it('leaves out another night', async () => {
        expect(objectsIn(await pageFor(SHOW, { assets: [{ ...own, date: '2024-08-20' }] }))).toEqual([])
      })
    })

    describe('when the media index fails', () => {
      it.each([
        ['an error status', () => new Response('nope', { status: 500 })],
        ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
      ])('keeps the normal meta with no JSON-LD: %s', async (_, index) => {
        const body = await pageFor(SHOW, { index })
        expect(body).not.toContain('application/ld+json')
        expect(body).toContain('The setlist from Thompson Twins at Pavilion Theatre')
        expect(body).toContain(`<link rel="canonical" href="${SITE}/?scene=artists&amp;artist=thompson-twins&amp;show=2026-09-16" />`)
      })

      it('keeps a clip link working too', async () => {
        const body = await pageFor(CLIP, { index: () => { throw new Error('ECONNRESET') } })
        expect(body).not.toContain('application/ld+json')
        expect(body).toContain('A video from Thompson Twins')
      })
    })

    describe('writing it into the page', () => {
      it('lands inside the head, beside the site\'s own JSON-LD', async () => {
        const site = '<script type="application/ld+json">{"@type":"CollectionPage"}</script>'
        const body = await pageFor(SHOW, { assets: [own], page: PAGE.replace('</head>', `${site}</head>`) })
        expect(body).toContain(site)
        expect(body.indexOf('ImageObject')).toBeLessThan(body.indexOf('</head>'))
        expect(body.match(/<\/head>/g)).toHaveLength(1)
      })

      it('cannot be broken out of by a title', async () => {
        const escape = '</script><script>alert(1)</script>'
        const body = await pageFor(CLIP, { assets: [{ ...clip, song: escape }] })
        expect(body).not.toContain(escape)
        expect(ofType(body, 'VideoObject')[0].name).toBe(`Thompson Twins: ${escape}`)
      })

      it('reads a $ in a name as a dollar sign', async () => {
        const body = await pageFor(SHOW, { assets: [{ ...own, artist: "A$AP $& $' Rocky" }] })
        expect(ofType(body, 'ImageObject')[0].name).toContain("A$AP $& $' Rocky")
      })

      it('leaves a page with no head alone', async () => {
        const body = await pageFor(SHOW, { assets: [own], page: '<html><body></body></html>' })
        expect(body).toBe('<html><body></body></html>')
      })
    })
  })

  describe('artist meta counts billings, not headliners', () => {
    // The one exception to the "content is deliberately under-tested" rule at the
    // top of this file. A wrong count is not a card that degrades — it is a card
    // that states a confident falsehood, and it stated one for 150 of the
    // archive's 257 artists. Richard Cheese shared as "0 concerts from various
    // years" under a photo of the night he played.
    const OPENED_ONLY = {
      id: 'concert-55',
      date: '2002-12-21',
      headliner: 'The Brian Setzer Orchestra',
      headlinerNormalized: 'the-brian-setzer-orchestra',
      openers: ['Richard Cheese'],
      venue: 'Universal Amphitheater',
      cityState: 'Los Angeles, California',
      venueNormalized: 'universal-amphitheater',
      year: 2002,
    }

    /** Route each /data/ file the artist injector asks for to its own fixture. */
    function serveArchive({ concerts, artists = {}, aliases = { sameAct: [] } }) {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        const json = (body) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        if (url.includes('/data/concerts.json')) return json({ concerts })
        if (url.includes('/data/artists-metadata.json')) return json(artists)
        if (url.includes('/data/artist-aliases.json')) return json(aliases)
        return htmlResponse(PAGE)
      })
    }

    const descriptionOf = (body) =>
      body.match(/<meta name="description" content="([^"]*)" \/>/)?.[1]

    it('counts a show the artist opened', async () => {
      serveArchive({
        concerts: [OPENED_ONLY],
        artists: { 'richard-cheese': { name: 'Richard Cheese' } },
      })

      const res = await worker.fetch(req('/?scene=artists&artist=richard-cheese'), {}, ctx)
      const body = await res.text()

      expect(descriptionOf(body)).toBe(
        '1 concert from 2002. Explore setlists, tour history, and venue details for Richard Cheese.'
      )
      expect(body).not.toContain('0 concerts')
      expect(body).not.toContain('various years')
    })

    it('counts headlining and opening shows together', async () => {
      // The English Beat headlines five nights and opens five more. Counting
      // only the marquee halved it.
      serveArchive({
        concerts: [
          { headlinerNormalized: 'the-english-beat', headliner: 'The English Beat', openers: [], year: 2003 },
          { headlinerNormalized: 'squeeze', headliner: 'Squeeze', openers: ['The English Beat'], year: 2024 },
        ],
        artists: { 'the-english-beat': { name: 'The English Beat' } },
      })

      const res = await worker.fetch(req('/?scene=artists&artist=the-english-beat'), {}, ctx)

      expect(descriptionOf(await res.text())).toContain('2 concerts from 2003-2024')
    })

    it('says the year once when every show is in the same year', async () => {
      serveArchive({
        concerts: [OPENED_ONLY],
        artists: { 'richard-cheese': { name: 'Richard Cheese' } },
      })

      const body = await (
        await worker.fetch(req('/?scene=artists&artist=richard-cheese'), {}, ctx)
      ).text()

      expect(body).toContain('from 2002.')
      expect(body).not.toContain('2002-2002')
    })

    it('collapses same-act billings and names the merged act', async () => {
      // `?artist=the-brian-setzer-orchestra` is in the sitemap and in published
      // liner notes, so the card it unfurls has to be the merged one (#227).
      serveArchive({
        concerts: [
          { headlinerNormalized: 'the-brian-setzer-orchestra', headliner: 'The Brian Setzer Orchestra', openers: [], year: 1995 },
          { headlinerNormalized: 'brian-setzer', headliner: 'Brian Setzer', openers: [], year: 2024 },
        ],
        artists: { 'the-brian-setzer-orchestra': { name: 'The Brian Setzer Orchestra' } },
        aliases: {
          sameAct: [
            {
              canonical: 'brian-setzer',
              name: 'Brian Setzer',
              billings: ['brian-setzer', 'the-brian-setzer-orchestra'],
            },
          ],
        },
      })

      const body = await (
        await worker.fetch(req('/?scene=artists&artist=the-brian-setzer-orchestra'), {}, ctx)
      ).text()

      expect(descriptionOf(body)).toContain('2 concerts from 1995-2024')
      expect(body).toContain('<title>Brian Setzer | Morperhaus Concert Archives</title>')
    })

    it('keeps a correct billing count when the aliases file is unavailable', async () => {
      // Aliases only ever add knowledge. Losing them must not resurrect the zero.
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/artist-aliases.json')) return new Response('nope', { status: 500 })
        if (url.includes('/data/concerts.json')) {
          return new Response(JSON.stringify({ concerts: [OPENED_ONLY] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (url.includes('/data/artists-metadata.json')) {
          return new Response(JSON.stringify({ 'richard-cheese': { name: 'Richard Cheese' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return htmlResponse(PAGE)
      })

      const body = await (
        await worker.fetch(req('/?scene=artists&artist=richard-cheese'), {}, ctx)
      ).text()

      expect(descriptionOf(body)).toContain('1 concert from 2002')
    })

    it('counts the artists scene roster as everyone who played', async () => {
      // 257 billings, not the 107 distinct headliners — the figure the README,
      // llm.txt and the scene footer all publish (#295).
      serveArchive({
        concerts: [
          { headlinerNormalized: 'squeeze', headliner: 'Squeeze', openers: ['The English Beat', 'Boy George'], venueNormalized: 'the-forum', year: 2024 },
        ],
      })

      const body = await (await worker.fetch(req('/?scene=artists'), {}, ctx)).text()

      expect(body).toContain('<title>3 Artists')
      expect(descriptionOf(body)).toContain('Browse 3 artists')
    })
  })

  // ── Route dispatch ─────────────────────────────────────────────────────────

  describe('route dispatch', () => {
    it('does not treat /liner-notes/rss as a post slug', async () => {
      // The RSS feed lives under the same prefix as post permalinks; treating it
      // as a slug would look up a post that does not exist.
      const res = await worker.fetch(req('/liner-notes/rss'), {}, ctx)
      const body = await res.text()

      expect(body).not.toContain('undefined')
      expect(res.status).toBe(200)
    })

    it('still returns valid HTML when origin JSON is unavailable', async () => {
      // First call = the page itself; subsequent = the JSON the injector wants.
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/')) return new Response('nope', { status: 500 })
        return htmlResponse()
      })

      const res = await worker.fetch(req('/liner-notes/some-post'), {}, ctx)

      expect(res.status).toBe(200)
      expect(await res.text()).toContain('<html>')
    })

    it('degrades to the original HTML when the injector throws', async () => {
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input?.url ?? input)
        if (url.includes('/data/')) throw new Error('ECONNRESET')
        return htmlResponse()
      })

      const res = await worker.fetch(req('/?scene=artists&artist=depeche-mode'), {}, ctx)

      expect(res.status).toBe(200)
      expect(await res.text()).toContain('<html>')
    })
  })

  // ── Response integrity ─────────────────────────────────────────────────────

  describe('response integrity', () => {
    it('preserves origin headers such as CSP and CORS', async () => {
      vi.mocked(fetch).mockResolvedValue(
        htmlResponse(HTML, {
          headers: {
            'Content-Security-Policy': "default-src 'self'",
            'Access-Control-Allow-Origin': '*',
            'X-Frame-Options': 'DENY',
          },
        })
      )

      const res = await worker.fetch(req('/'), {}, ctx)

      expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'self'")
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
      expect(res.headers.get('X-Frame-Options')).toBe('DENY')
    })

    it('returns HTML content-type and a cache header for bots', async () => {
      const res = await worker.fetch(req('/'), {}, ctx)

      expect(res.headers.get('Content-Type')).toContain('text/html')
      expect(res.headers.get('Cache-Control')).toContain('max-age=3600')
    })

    it('never returns an empty body for an HTML route', async () => {
      const res = await worker.fetch(req('/how-it-works'), {}, ctx)
      const body = await res.text()

      expect(body.length).toBeGreaterThan(0)
      expect(body).toContain('</html>')
    })
  })

  // ── Shared Ask answers and song links (Phase 3 of the shareable answers spec) ──

  describe('shared Ask links', () => {
    const ID = 'Ab3dE5fG7hJ9'
    const QUESTION = 'what about that weird band my ex loved'
    const snapshot = {
      v: 1,
      question: QUESTION,
      prose: 'I have seen [The Cure](/?scene=artists&artist=the-cure) **six** times. The first was 1986.',
      exhibit: { kind: 'artist', entity: 'artist', slug: 'the-cure', name: 'The Cure', deepLink: '/?scene=artists&artist=the-cure' },
      answeredOn: '2026-11-02',
      followUp: false,
    }
    const cureStill = {
      kind: 'image', url: '/images/shows/2023-05-24-the-cure-03.jpg', date: '2023-05-24',
      artist: 'The Cure', artistNormalized: 'the-cure', subject: 'artist', order: 3,
    }
    const cureBest = { ...cureStill, url: '/images/shows/2023-05-24-the-cure-01.jpg', order: 1 }
    const songIndex = { songs: [{ name: 'A Forest', act: 'The Cure', slug: 'the-cure', dates: ['2023-05-24', '1986-08-21'] }] }

    /** The origin, by URL: the page, the two data files, and a share image for each frame that has one. */
    function origin(urlOrReq, init) {
      const url = String(urlOrReq?.url ?? urlOrReq)
      if (url.endsWith('/data/media-index.json')) return Response.json({ assets: [cureStill, cureBest] })
      if (url.endsWith('/data/song-index.json')) return Response.json(songIndex)
      if (url.endsWith('/data/artist-aliases.json')) return Response.json({ sameAct: [] })
      if (url.includes('/og/shows/') && init?.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      }
      return htmlResponse(PAGE)
    }

    const askChat = (response) => ({ fetch: vi.fn(async () => response) })
    const tag = (body, property) => body.match(new RegExp(`<meta property="${property}" content="([^"]*)"`))?.[1]

    beforeEach(() => {
      vi.mocked(fetch).mockImplementation(async (u, init) => origin(u, init))
    })

    it('titles a shared answer by its subject, never by the question', async () => {
      const env = { ASK_CHAT: askChat(Response.json(snapshot)) }
      const body = await (await worker.fetch(req(`/?scene=ask&answer=${ID}`), env, ctx)).text()

      expect(tag(body, 'og:title')).toBe('The Cure · Ask the Archive | Morperhaus Concert Archives')
      expect(body).not.toContain(QUESTION)
    })

    it('describes it with the first sentence of the answer, as plain text', async () => {
      const env = { ASK_CHAT: askChat(Response.json(snapshot)) }
      const body = await (await worker.fetch(req(`/?scene=ask&answer=${ID}`), env, ctx)).text()

      expect(tag(body, 'og:description')).toBe('I have seen The Cure six times.')
    })

    it('shows the owner’s lead frame of the act, and asks the binding, not the zone', async () => {
      const env = { ASK_CHAT: askChat(Response.json(snapshot)) }
      const body = await (await worker.fetch(req(`/?scene=ask&answer=${ID}`), env, ctx)).text()

      expect(tag(body, 'og:image')).toBe('https://concerts.morperhaus.org/og/shows/2023-05-24-the-cure-01.jpg')
      expect(String(env.ASK_CHAT.fetch.mock.calls[0][0].url)).toBe(`https://concerts.morperhaus.org/api/ask/share/${ID}`)
    })

    it('is noindex, with the subject’s own page as canonical', async () => {
      const env = { ASK_CHAT: askChat(Response.json(snapshot)) }
      const body = await (await worker.fetch(req(`/?scene=ask&answer=${ID}`), env, ctx)).text()

      expect(body).toContain('<meta name="robots" content="noindex" />')
      expect(body).toContain('<link rel="canonical" href="https://concerts.morperhaus.org/?scene=artists&amp;artist=the-cure" />')
      expect(tag(body, 'og:url')).toBe(`https://concerts.morperhaus.org/?scene=ask&amp;answer=${ID}`)
    })

    it('falls back to the Ask scene’s card for a missing answer, a bad id, or no binding', async () => {
      for (const [path, env] of [
        [`/?scene=ask&answer=${ID}`, { ASK_CHAT: askChat(Response.json({ error: 'not_found' }, { status: 404 })) }],
        ['/?scene=ask&answer=../../etc', { ASK_CHAT: askChat(Response.json(snapshot)) }],
        [`/?scene=ask&answer=${ID}`, {}],
      ]) {
        vi.mocked(fetch).mockImplementation(async (u, init) =>
          String(u?.url ?? u).endsWith('/data/concerts.json') ? Response.json({ concerts: [] }) : origin(u, init)
        )
        const body = await (await worker.fetch(req(path), env, ctx)).text()
        expect(tag(body, 'og:title')).toBe('Ask the Archive | Morperhaus Concert Archives')
        expect(body).not.toContain('noindex')
      }
    })

    it('previews a song link from the song index, with no binding needed', async () => {
      const body = await (await worker.fetch(req('/?scene=ask&artist=the-cure&song=a-forest'), {}, ctx)).text()

      expect(tag(body, 'og:title')).toBe('“A Forest”, by The Cure · Ask the Archive | Morperhaus Concert Archives')
      expect(tag(body, 'og:description')).toBe('I heard The Cure play “A Forest” 2 times, first in 1986 and last in 2023.')
      expect(tag(body, 'og:image')).toBe('https://concerts.morperhaus.org/og/shows/2023-05-24-the-cure-01.jpg')
      expect(body).toContain('<meta name="robots" content="noindex" />')
    })

    // The iOS share sheet builds a link's preview with Safari's own User-Agent, and Messages sends
    // that preview with the link. Bots alone got the subject's card, so an answer shared from an
    // iPhone arrived with the site's default.
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

    it('gives a shared answer its card whoever asks, a phone’s share sheet included', async () => {
      const env = { ASK_CHAT: askChat(Response.json(snapshot)) }
      const body = await (await worker.fetch(req(`/?scene=ask&answer=${ID}`, { ua: IPHONE }), env, ctx)).text()

      expect(tag(body, 'og:image')).toBe('https://concerts.morperhaus.org/og/shows/2023-05-24-the-cure-01.jpg')
    })

    it('previews a song link for a person too', async () => {
      const body = await (await worker.fetch(req('/?scene=ask&artist=the-cure&song=a-forest', { ua: IPHONE }), {}, ctx)).text()

      expect(tag(body, 'og:image')).toBe('https://concerts.morperhaus.org/og/shows/2023-05-24-the-cure-01.jpg')
    })

    it('keeps the origin’s caching for a person, so no browser holds a stale shell', async () => {
      vi.mocked(fetch).mockImplementation(async (u, init) => {
        const res = origin(u, init)
        if (res.headers.get('Content-Type')?.includes('text/html')) res.headers.set('Cache-Control', 'no-cache')
        return res
      })
      const env = { ASK_CHAT: askChat(Response.json(snapshot)) }
      const res = await worker.fetch(req(`/?scene=ask&answer=${ID}`, { ua: IPHONE }), env, ctx)

      expect(res.headers.get('Cache-Control')).toBe('no-cache')
    })

    it.each(['/?scene=ask', '/?scene=artists&artist=the-cure', '/'])('gives a person the same head as a bot on %s', async (path) => {
      const asBot = await (await worker.fetch(req(path), {}, ctx)).text()
      const asPerson = await (await worker.fetch(req(path, { ua: IPHONE }), {}, ctx)).text()

      expect(asPerson).toBe(asBot)
    })
  })
})
