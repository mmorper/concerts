/**
 * NotFoundPage — the catch-all for any path the router doesn't know.
 *
 * Cloudflare Pages serves index.html for every path, so before this an unknown URL rendered a
 * blank page with a 200 status, and GA counted it as an ordinary landing page. Most of that
 * traffic is crawlers working through wordlists (/aipac, /2000gt, …). The `page_not_found` event
 * gives those visits one name to filter on in GA, and the noindex tag keeps them out of search.
 * A visitor who mistypes a URL gets a way back instead of a blank screen.
 */

import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { PageHeader } from '../PageHeader'
import { PageNav } from '../liner-notes/PageNav'
import { analytics } from '../../services/analytics'

/** GA4 caps event parameter values at 100 characters. */
const GA_PARAM_MAX = 100

/** Parameters for the `page_not_found` event: the path asked for, and where the visit came from. */
export function notFoundEventParams(pathname: string, referrer: string) {
  return {
    page_path: pathname.slice(0, GA_PARAM_MAX),
    referrer: referrer.slice(0, GA_PARAM_MAX) || '(none)',
  }
}

export function NotFoundPage() {
  const { pathname } = useLocation()
  const headerRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    analytics.trackEvent('page_not_found', notFoundEventParams(pathname, document.referrer))
  }, [pathname])

  // Tab title and noindex while this page is showing; both restored on the way out.
  useEffect(() => {
    const beforeTitle = document.title
    document.title = 'Page not found · Morperhaus Concert Archives'
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex'
    document.head.appendChild(robots)
    const focus = setTimeout(() => headerRef.current?.focus(), 100)
    return () => {
      clearTimeout(focus)
      document.title = beforeTitle
      robots.remove()
    }
  }, [])

  return (
    <main className="h-screen overflow-y-auto" style={{ background: '#fafaf9' }}>
      <div className="max-w-5xl mx-auto px-6 lg:px-12 py-10">
        <PageNav theme="light" />

        <PageHeader
          ref={headerRef}
          title="Page not found"
          subtitle="Nothing's playing at this address. The show you're after is probably back in the archive."
          className="mb-8"
        />

        <Link
          to="/"
          className="inline-flex items-center font-sans text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors rounded-lg px-4 py-2"
        >
          Back to the archive
        </Link>
      </div>
    </main>
  )
}
