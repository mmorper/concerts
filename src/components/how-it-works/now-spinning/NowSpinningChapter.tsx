/**
 * /how-it-works/now-spinning: how a record on the turntable ends up on the TV.
 *
 * Written for two readers. The page itself is for friends: one idea a step, one picture at most, in
 * the order things happen. The engineering, with its diagrams, waits in each step's "Under the
 * hood" panel. Facts come from the spec
 * (docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md) and the code; home-network
 * specifics (addresses, hostnames, what else runs on the Pi, how tokens are kept) stay out.
 */
import { motion, MotionConfig } from 'framer-motion'
import { PageNav } from '../../liner-notes/PageNav'
import { ChapterHeader, Hood, MoreChapters, Prose, Section, usePageTitle, Wide } from '../shared'
import { FILM } from './film'
import { FilmPlayer } from './FilmPlayer'
import { RoundTrip } from './RoundTrip'
import { Fingerprint } from './Fingerprint'
import { HonestyLadder, HonestyRules } from './HonestyLadder'
import { Memory } from './Memory'
import { Heartbeat } from './Heartbeat'

/** The real screen in the real room. */
function LivingRoom() {
  return (
    <motion.figure initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay: 0.15 }} className="mt-8">
      <picture>
        <source srcSet="/images/how-it-works/now-spinning-living-room.webp" type="image/webp" />
        <img
          src="/images/how-it-works/now-spinning-living-room.jpg"
          width={1280}
          height={960}
          alt="A turntable and speakers on a sideboard under a wall-mounted TV. The Royal Blood album leans on the centre speaker. On the TV: Now Spinning, “Out of the Black” by Royal Blood. You’ve heard this one live 3 times: May 7, 2022 at the House of Blues Anaheim, and June 6, 2017 and June 10, 2015 at the 9:30 Club."
          className="block w-full h-auto"
          style={{ borderRadius: 16, border: '1px solid var(--hiw-panel-line)' }}
        />
      </picture>
      <figcaption className="hiw-figcaption mt-3 px-1">
        Our turntable and TV, with Royal Blood’s “Out of the Black” playing.
      </figcaption>
    </motion.figure>
  )
}

export function NowSpinningChapter() {
  usePageTitle('How Now Spinning Works | Morperhaus Concert Archives')

  return (
    <MotionConfig reducedMotion="user">
    <main className="hiw h-screen overflow-y-auto">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-12 pt-10">
        <PageNav current="how-it-works" theme="dark" />
      </div>

      <article className="px-4 sm:px-6">
        <div style={{ maxWidth: 720, margin: '0 auto' }}>
          <ChapterHeader id="now-spinning" dek="Play a record, and the TV shows the concerts in my archive where that song was played." />

          <div className="mt-8">
            <Prose>
              <p>
                We play records at home. I also keep an archive of our concerts, going back to 1984, with the songs
                played at many of them. Now Spinning connects the two: put a record on, and the TV tells us whether
                we’ve heard that song live, and on which nights.
              </p>
              <p>This short video shows the idea. It follows one song from the turntable to the answer on the TV.</p>
            </Prose>
          </div>

          <FilmPlayer film={FILM} />

          <div className="mt-12">
            <Prose>
              <p>
                The video is animated, but the setup is real. Here it is in our living room, with a Royal Blood record
                playing. The TV has named the song and found the three nights we heard them play it.
              </p>
            </Prose>
          </div>

          <LivingRoom />

          <Section id="round-trip" title="From the record to the TV">
            <Prose>
              <p>
                So how does the TV know? The song makes a short trip, and nobody has to touch a phone or a remote. Press <em>Play a record</em> to
                follow one song all the way through.
              </p>
            </Prose>
            <Wide>
              <RoundTrip />
            </Wide>
            <Prose>
              <p>
                Now each part in plain words, in the order it happens. If you’d like the engineering, open <em>Under the hood</em>.
              </p>
            </Prose>
          </Section>

          <Section id="ear" step="Step 1" title="Listening">
            <Prose>
              <p>
                A Raspberry Pi, a computer about the size of a deck of cards, is connected to our stereo by a cable.
                There’s no microphone, so it hears the record and nothing else in the room. When a song starts, it
                takes 12 seconds of the sound.
              </p>
            </Prose>
            <div className="mt-6">
              <Hood chapter="now-spinning" id="ear" title="How the Pi listens">
                <ul>
                  <li>
                    <strong>The connection.</strong> The receiver’s second-room output (“Zone 2”) goes into a USB
                    audio interface, a Mackie Onyx Blackjack, plugged into the Pi.
                  </li>
                  <li>
                    <strong>Only when the turntable is on.</strong> Every 5 seconds the Pi asks the receiver over the
                    home network which input it is using. It listens when the receiver is on and set to the turntable.
                  </li>
                  <li>
                    <strong>Spotting a new song.</strong> Four seconds of silence is the gap between two songs. The Pi
                    also checks again every 30 seconds. If a check names a different song mid-music, a second one must agree, so the screen never flips between guesses.
                  </li>
                </ul>
              </Hood>
            </div>
          </Section>

          <Section id="name" step="Step 2" title="Naming the song">
            <Prose>
              <p>
                The Pi asks Shazam, the same service as the phone app, what’s playing. It doesn’t send the music. It
                sends a fingerprint: a pattern made from the loudest moments in those 12 seconds. Shazam finds the
                song with the same pattern and sends back its name.
              </p>
            </Prose>
            <Wide>
              <Fingerprint />
            </Wide>
            <Hood chapter="now-spinning" id="name" title="What gets sent, and how well it works">
              <ul>
                <li>
                  <strong>The software.</strong> <code>shazamio</code>, an unofficial Python library for Shazam, makes
                  the fingerprint on the Pi. The request holds the fingerprint, the clip’s length, a time zone and a
                  timestamp, and no audio. I checked the library’s source code to confirm this. If Shazam changes how it works, recognition stops until the library catches up.
                </li>
                <li>
                  <strong>Nothing is saved.</strong> Each 12-second clip stays in memory just long enough to make the
                  fingerprint, and is never written to disk.
                </li>
                <li>
                  <strong>Tested first.</strong> Before writing any code, I played nine records through the Pi. Shazam
                  named every song in its catalogue on the first try. The only misses were songs it doesn’t have: a
                  1971 soundtrack and a rare Devo live album.
                </li>
              </ul>
            </Hood>
          </Section>

          <Section id="memory" step="Step 3" title="Checking the archive">
            <Prose>
              <p>
                Now that the song has a name, the Pi asks my concert archive: have we heard this one live? The archive
                looks through the setlists from our concerts, opening acts included, for every night with that song
                on the list.
              </p>
            </Prose>
            <div className="mt-6">
              <Hood chapter="now-spinning" id="memory" title="How the lookup works">
                <p>
                  Shazam might say “Everything Counts (Remastered 2006)” where the setlist says “Everything Counts”, so
                  the archive tidies both names the same way before comparing them. This runs the real lookup:
                </p>
                <div className="my-4 -mx-3 sm:mx-0">
                  <Memory />
                </div>
                <ul>
                  <li>
                    <strong>Where it runs.</strong> A Cloudflare Worker, a small program on Cloudflare’s servers,
                    receives the song from the Pi and does the lookup. Only the Pi can send it songs.
                  </li>
                  <li>
                    <strong>Prepared ahead of time.</strong> Publishing the website also builds an index, with one small
                    file per band. A lookup reads three files at most and takes 4–10 milliseconds.
                  </li>
                  <li>
                    <strong>Strict and loose matches.</strong> The screen says we heard a song only on a strict match. A
                    loose match does one thing: it stops the screen from saying “never heard this one live” when a
                    similar title is on a setlist.
                  </li>
                </ul>
              </Hood>
            </div>
          </Section>

          <Section id="screen" step="Step 4" title="What the TV says">
            <Prose>
              <p>
                The TV shows the song, the album and the nights we heard it, with my photos from those nights when I
                have some. Some of our concerts have no setlist, so it never claims more than it knows. When only one of us was there, it says that too. Pick a record to get its answer live from the archive.
              </p>
            </Prose>
            <Wide>
              <HonestyLadder />
            </Wide>
            <Hood chapter="now-spinning" id="screen" title="How it chooses its words, and the app">
              <p>The archive asks these questions in order and stops at the first one that’s true:</p>
              <HonestyRules />
              <ul className="mt-4">
                <li>
                  <strong>The app.</strong> A tvOS app written in SwiftUI. It keeps a live connection (a WebSocket) open
                  to the Worker, so answers arrive instantly. The Worker writes every sentence, and the app only
                  arranges it on the screen.
                </li>
                <li>
                  <strong>Turning things on.</strong> When a record starts, the Pi wakes the Apple TV and opens the app
                  using <code>pyatv</code>, a library for controlling Apple TVs. It turns on the TV itself with
                  Wake-on-LAN, a standard “wake up” network message.
                </li>
              </ul>
            </Hood>
          </Section>

          <Section id="heartbeat" step="Step 5" title="When the record ends">
            <Prose>
              <p>
                After three minutes of silence, the song leaves the screen. If no other record goes on, the Pi later
                switches the stereo back to the Apple TV, ready for a movie.
              </p>
            </Prose>
            <div className="mt-6">
              <Hood chapter="now-spinning" id="heartbeat" title="How it knows the music has stopped">
                <p>
                  The Pi checks in with the archive every minute while a record plays. If it stops checking in, because
                  it lost power for example, the archive clears the screen itself after three minutes.
                </p>
                <div className="my-4 -mx-3 sm:mx-0">
                  <Heartbeat />
                </div>
                <ul>
                  <li>
                    <strong>Switching back.</strong> The Pi waits 15 minutes if the needle was lifted, long enough to
                    find the next record, or an hour if it was left on the record. It can tell which by the sound: a
                    needle in the silent groove at the end of a side is louder than no needle at all. To watch TV sooner, we switch the receiver by hand.
                  </li>
                </ul>
              </Hood>
            </div>
          </Section>

          <Section id="limits" title="Good to know">
            <ul className="hiw-prose mt-4" style={{ listStyle: 'disc', paddingLeft: 22 }}>
              <li>
                <strong>It needs the internet.</strong> Without it, the record still plays and the TV shows nothing.
              </li>
              <li className="mt-2">
                <strong>It depends on Shazam.</strong> If Shazam doesn’t know a record, the screen just says
                “Listening…”.
              </li>
              <li className="mt-2">
                <strong>It remembers what we play.</strong> Now Spinning keeps a log of the songs so it can make us a
                recap. The song-by-song log is private.
              </li>
            </ul>
          </Section>
        </div>
      </article>

      <MoreChapters current="now-spinning" />
    </main>
    </MotionConfig>
  )
}
