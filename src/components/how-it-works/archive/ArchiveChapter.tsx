/**
 * /how-it-works/the-archive: how a row in a spreadsheet becomes the archive.
 *
 * Same shape as the Now Spinning chapter: the story reads straight through, each step has one
 * diagram, and "Under the hood" panels hold the engineering. Facts come from
 * docs/DATA_PIPELINE.md, scripts/ and .github/workflows/data-refresh.yml.
 */
import { MotionConfig } from 'framer-motion'
import { PageNav } from '../../liner-notes/PageNav'
import { ChapterHeader, Hood, MoreChapters, Prose, Section, usePageTitle, Wide } from '../shared'
import { ArchiveHero } from './ArchiveHero'
import { ArchiveJourney } from './ArchiveJourney'
import { ThreeWords } from './ThreeWords'
import { OneName } from './OneName'
import { MapStep } from './MapStep'
import { FaceStep } from './FaceStep'
import { SoundStep } from './SoundStep'
import { SetlistStep } from './SetlistStep'
import { LandsStep } from './LandsStep'
import { AskStep } from './AskStep'
import { ArchiveCount, LedgerAside, StepReceipt, useActiveSection, useFactData, useFollowedLedger } from './Ledger'

const TRACKED = ['journey', 'row', 'names', 'map', 'face', 'sound', 'setlists', 'lands', 'ask']

export function ArchiveChapter() {
  usePageTitle('How the Archive Is Built | Morperhaus Concert Archives')
  const data = useFactData()
  const ledger = useFollowedLedger(data)
  const active = useActiveSection(TRACKED)

  return (
    <MotionConfig reducedMotion="user">
      <main className="hiw h-screen overflow-y-auto">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-12 pt-10">
          <PageNav current="how-it-works" theme="dark" />
        </div>

        <article className="px-4 sm:px-6">
          <div style={{ maxWidth: 720, margin: '0 auto' }}>
            <ChapterHeader id="the-archive" dek="A few words in a spreadsheet become forty years of live music." />
          </div>

          <div style={{ maxWidth: 1000, margin: '36px auto 0' }}>
            <ArchiveHero />
          </div>

          <div style={{ maxWidth: 720, margin: '0 auto' }}>
            <div className="mt-12">
              <Prose>
                <p>
                  I’ve been going to concerts since 1984, and my wife and I have been going together since our early
                  twenties. During the pandemic we decided to write down every show either of us had been to. That
                  took real digging: research, old ticket stubs, concert shirts. The result was a Google Sheet with one
                  row per show and a few facts in each: the date, the bands, the genre, the venue, the city and who
                  went.
                </p>
                <p>
                  For a while the sheet fed a Looker Studio dashboard, which was functional and not much more. Then it
                  just sat there for a few years, until I picked it back up because I wanted to learn whether I could
                  build a website from data with Claude’s help. The spreadsheet is still where every show starts. The maps, band photos, song previews and
                  setlists on this site were all looked up from what’s in it.
                </p>
                <p>
                  Each fact in a row can be used to look up more. Give a band’s name to a music service and it sends
                  back a photo. Give a venue and a city to Google and it sends back an address. Give a band and a date
                  to setlist.fm and it sends back the songs played that night.
                </p>
                <p>
                  Each answer is saved with the show, so a row of a few words grows into dozens of facts, and the site
                  is built from those. The coordinates put the show on the map. The setlist shows what the band played
                  that night and adds to the count of which songs have been played most. The photos and previews go on
                  the band’s page.
                </p>
                <p>
                  The picture above shows one real row, Social Distortion at The Belasco in December 2024, and what it
                  becomes. The rest of this page follows that row one step at a time and keeps count of the facts as
                  they add up.
                </p>
              </Prose>
            </div>

            <Section id="journey" title="The weekly update">
              <Prose>
                <p>
                  The looking-up happens once a week, in an automatic update. It reads my spreadsheet, asks other
                  services about each band, venue and night, and saves what they send back. When you visit the site,
                  you’re reading those saved answers.
                </p>
                <p>
                  Press <em>Play</em> to follow one week, step by step. Switch to <em>Under the hood</em> to see the real
                  names of each part.
                </p>
              </Prose>
              <Wide>
                <ArchiveJourney />
              </Wide>
            </Section>

            <Section id="row" step="Step 1" title="A row in a spreadsheet">
              <Prose>
                <p>
                  The spreadsheet is a Google Sheet. Each concert is one row: the date, the headliner, the genre, any
                  opening acts, the venue and the city. It also has a column for who went and one for a reference
                  link, which this page leaves out of its count.
                </p>
                <p>
                  Some things can be worked out from the row alone, with no outside help: the day of the week, the decade,
                  and a simple version of each name, all lowercase with hyphens. The site uses those simple names to link
                  pages together.
                </p>
              </Prose>
              <Wide>
                <ThreeWords />
              </Wide>
              <StepReceipt ledger={ledger} step="row" />
              <Hood chapter="the-archive" id="row" title="Reading the sheet">
                <ul>
                  <li>
                    <strong>The reader.</strong> <code>scripts/fetch-google-sheet.ts</code> reads the sheet through the
                    Google Sheets API and writes <code>public/data/concerts.json</code>. A row with no headliner is
                    skipped. A row with no venue is kept, with a warning.
                  </li>
                  <li>
                    <strong>Simple names.</strong> Lowercase, with anything that isn’t a letter or a number turned into a
                    hyphen: “Depeche Mode” becomes <code>depeche-mode</code>. They appear in every link on the site, for
                    example <code>/?scene=artists&amp;artist=depeche-mode</code>.
                  </li>
                  <li>
                    <strong>A safety check.</strong> Before the weekly update saves anything, it counts the concerts. If
                    more than two have disappeared, it saves nothing and reports a failure instead.
                  </li>
                </ul>
              </Hood>
            </Section>

            <Section id="names" step="Step 2" title="Names that mean the same band">
              <Prose>
                <p>
                  Social Distortion appear in the sheet under one name, so for this row the step adds one fact: a link
                  to the band’s page, which lists every night I’ve seen them.
                </p>
                <p>
                  Brian Setzer appears under four: his own name, The Brian Setzer Orchestra, the ’68 Comeback Special
                  and the Nashvillians. A short list I keep tells the site that all four are the same person, so his
                  page shows those shows together.
                </p>
                <p>
                  The same list records that Stray Cats are a different band, even though he’s in it, so the site keeps
                  them apart.
                </p>
              </Prose>
              <Wide>
                <OneName />
              </Wide>
              <StepReceipt ledger={ledger} step="names" />
              <Hood chapter="the-archive" id="names" title="The list of names">
                <ul>
                  <li>
                    <strong>Kept by hand.</strong> I edit <code>data/artist-aliases.json</code> myself. The update copies
                    it to <code>public/data/</code>, where the site and the Claude connector both read it.
                  </li>
                  <li>
                    <strong>Two kinds of entry.</strong> <code>sameAct</code> joins several names into one artist.{' '}
                    <code>sharesMember</code> links two bands that share a member, without joining them.
                  </li>
                </ul>
              </Hood>
            </Section>

            <Section id="map" step="Step 3" title="Putting it on the map">
              <Prose>
                <p>
                  A venue name and a city aren’t enough to place a pin, so the update asks Google where each venue is.
                  Google sends back the street address, the coordinates and a photo of the venue.
                </p>
                <p>
                  Pick a venue below to see what comes back, and where it sits among the other venues in the archive.
                </p>
              </Prose>
              <Wide>
                <MapStep />
              </Wide>
              <StepReceipt ledger={ledger} step="map" />
              <Hood chapter="the-archive" id="map" title="Locations and photos">
                <ul>
                  <li>
                    <strong>Locations</strong> come from Google’s geocoding service. Each venue’s location is saved, so
                    it’s looked up only once.
                  </li>
                  <li>
                    <strong>Addresses and photos</strong> come from Google Places (<code>scripts/enrich-venues.ts</code>)
                    and are saved in <code>venues-metadata.json</code>. Google’s photo links can stop working, so each
                    weekly update checks that every photo still loads and asks for a new one if it doesn’t.
                  </li>
                  <li>
                    <strong>Closed venues stay.</strong> Irvine Meadows closed in 2016 and was torn down. It’s still on
                    the map where it stood, marked as demolished.
                  </li>
                </ul>
              </Hood>
            </Section>

            <Section id="face" step="Step 4" title="Finding each band’s photo">
              <Prose>
                <p>
                  For each band’s photo, the update asks one service first and, if that one has nothing, a second. If
                  neither has a photo, the site shows a plain tile with the band’s initials.
                </p>
                <p>
                  Two acts can share a name. On the second service, “Heart” leads to another act’s single and “James”
                  to a Dutch rapper. I keep a list of names like these, and for them the update skips that service. If
                  the first service has no photo either, the band gets the tile.
                </p>
              </Prose>
              <Wide>
                <FaceStep />
              </Wide>
              <StepReceipt ledger={ledger} step="face" />
              <Hood chapter="the-archive" id="face" title="Who is asked, and in what order">
                <ul>
                  <li>
                    <strong>TheAudioDB first,</strong> for a photo, a short biography and genres. Then{' '}
                    <strong>Deezer</strong>, for a photo only (<code>scripts/enrich-artists.ts</code>).
                  </li>
                  <li>
                    <strong>Shorter names are tried too.</strong> If “Brian Setzer and the Nashvillians” finds nothing,
                    the update tries “Brian Setzer”. A leading “DJ” is also dropped.
                  </li>
                  <li>
                    <strong>Two exception lists</strong> keep certain bands away from Deezer. One is for names Deezer
                    gives to a different act. The other is for acts Deezer has a wrong picture of: its Sting photo is a
                    record cover.
                  </li>
                  <li>
                    <strong>Answers are kept for 30 days,</strong> so most weeks only new bands are looked up.
                  </li>
                </ul>
              </Hood>
            </Section>

            <Section id="sound" step="Step 5" title="The sound">
              <Prose>
                <p>
                  For each band, the update finds up to five of its best-known songs, as 30-second previews with their
                  album covers. These are the previews that play on the artist pages. Try one below.
                </p>
              </Prose>
              <Wide>
                <SoundStep />
              </Wide>
              <StepReceipt ledger={ledger} step="sound" />
              <Hood chapter="the-archive" id="sound" title="Where the previews come from">
                <ul>
                  <li>
                    <strong>Apple Music</strong> (<code>scripts/enrich-top-tracks.ts</code>). The previews play from
                    Apple’s servers. The archive stores only the links.
                  </li>
                  <li>
                    <strong>Checked every 30 days.</strong> The links rarely change, so there’s no need to ask more often.
                  </li>
                </ul>
              </Hood>
            </Section>

            <Section id="setlists" step="Step 6" title="The setlists">
              <Prose>
                <p>
                  My favourite part of the archive is knowing what was played. For each band on each night, the update
                  asks setlist.fm, a website where fans write down setlists. Then it matches each song to the album it
                  comes from.
                </p>
                <p>
                  A cover keeps both credits. That night Social Distortion played “Ring of Fire”, which they didn’t
                  write. setlist.fm marks it as a cover, and the archive lists it under <em>Social Distortion</em>,
                  their 1990 album, where they recorded their own version.
                </p>
              </Prose>
              <Wide>
                <SetlistStep />
              </Wide>
              <StepReceipt ledger={ledger} step="setlists" />
              <Hood chapter="the-archive" id="setlists" title="Setlists and albums">
                <ul>
                  <li>
                    <strong>setlist.fm</strong> is asked about each band on each night
                    (<code>scripts/prefetch-setlists.ts</code>). A setlist with songs is saved for good. A night with no
                    setlist yet is asked about again later, because fans sometimes add one weeks after the show.
                  </li>
                  <li>
                    <strong>Albums</strong> come from MusicBrainz. Songs are matched to albums by title, with strict rules:
                    no match is better than a wrong one (<code>scripts/resolve-song-albums.ts</code>).
                  </li>
                  <li>
                    <strong>Album covers</strong> come from Apple’s catalogue: one request per band, saved for 90 days.
                  </li>
                </ul>
              </Hood>
            </Section>

            <Section id="lands" title="Where it all lands">
              <Prose>
                <p>
                  Search for any concert in the archive to see where its row ends up on the site: on the timeline, on
                  the map, on the band’s page and in its setlist.
                </p>
              </Prose>
              <Wide>
                <LandsStep data={data} />
              </Wide>
            </Section>

            <Section id="ask" title="Facts you can ask about">
              <Prose>
                <p>
                  Because every night is stored as labeled facts, a question about the archive can be answered by
                  looking the facts up. Ask the Archive, the chat built into this site, reads the same files the weekly
                  update writes. So does Claude, Anthropic’s AI assistant, through a connector I built.
                </p>
                <p>
                  Both answer from the facts this page has been counting. Here are three questions, each with the fact
                  that answers it and a button to ask it for real.
                </p>
              </Prose>
              <Wide>
                <AskStep ledger={ledger} />
              </Wide>
            </Section>

            <Section id="behind" title="Behind the scenes">
              <h3 className="font-sans mt-0 mb-3" style={{ fontSize: 21, fontWeight: 600, color: 'var(--hiw-ink)' }}>
                Keeping it up to date
              </h3>
              <Prose>
                <p>
                  The update runs every Monday morning. I can also start it by hand after adding a show.
                </p>
                <p>
                  Most answers are saved from earlier weeks, so a normal week asks few new questions. The update asks
                  about new bands, new venues and new nights. It also re-checks a few things that change: venue photos,
                  and nights that don’t have a setlist yet.
                </p>
                <p>
                  Before saving anything, the update checks that no concerts have gone missing. If more than two have
                  disappeared, it stops and saves nothing. That covers a week when the spreadsheet can’t be read
                  properly.
                </p>
              </Prose>
              <h3 className="font-sans mt-10 mb-3" style={{ fontSize: 21, fontWeight: 600, color: 'var(--hiw-ink)' }}>
                The trade-offs
              </h3>
              <Prose>
                <p>Doing it this way has costs.</p>
              </Prose>
              <ul className="hiw-prose mt-4" style={{ listStyle: 'disc', paddingLeft: 22 }}>
                <li>
                  <strong>Up to a week behind.</strong> A new show appears after the next update, which can be a week
                  away unless I start one by hand. In return the site is fast, because almost nothing is looked up
                  while you browse.
                </li>
                <li className="mt-2">
                  <strong>Gaps.</strong> Some bands have no photo, some songs have no album and some nights have no
                  setlist. Where an answer is missing or doubtful, the site leaves it out.
                </li>
                <li className="mt-2">
                  <strong>Borrowed information.</strong> The photos, previews, albums and setlists come from outside
                  services. If one of them has a mistake, it can appear here until it’s fixed.
                </li>
                <li className="mt-2">
                  <strong>Tour dates are live.</strong> Upcoming tour dates are looked up from Ticketmaster while you
                  browse, so they’re current, but they only appear when Ticketmaster answers.
                </li>
              </ul>
            </Section>

            <Section id="close" title="The whole archive, counted">
              <Prose>
                <p>
                  That was one row. The spreadsheet is still a list with one row for each show, and counting every
                  past show the same way gives this:
                </p>
              </Prose>
              <ArchiveCount data={data} />
            </Section>
          </div>
        </article>
        <LedgerAside ledger={ledger} active={active} />

        <MoreChapters current="the-archive" />
      </main>
    </MotionConfig>
  )
}
