# Morperhaus Concert Archives
_A visual love letter to four decades of live music._

![Morperhaus Concert Archives](/docs/concerts-app.png)

## What is this?

An interactive web app for exploring personal concert history. Six scenes—Timeline, Venues, Geography, Genres, Artists, Ask the Archive—each offering a different lens on 186 shows spanning 1984 to today. Click through decades, trace connections between venues and artists, see where the music happened on a map. All enriched with artist photos, venue imagery, and setlist data.

**Live at [concerts.morperhaus.org](https://concerts.morperhaus.org)** • 186 shows • 261 artists • 80 venues • 5+ decades

## What's new

**v7.1.0** 📺 The night, on the big screen. When a record plays a song I heard live, my photos from that night are there to look through from the couch. Move along them with the remote, press one, and it fills the screen, with the band, the venue, the date and where the song came in the set beside it. When nothing is playing, the TV asks what we should play and offers three records with a reason for each, or opens the whole shelf, A to Z. And if a record isn't in my collection yet, it works out which one it looks like and offers to add it. Each month's records also get a short recap, lined up on the TV like episodes of a show. Elsewhere, the liner notes were edited back to what the archive can back up. [How Now Spinning works](https://concerts.morperhaus.org/how-it-works/now-spinning).

**v7.0.0** 🎶 Now Spinning. Put a record on at home and the archive answers. The turntable feeds a small listener that recognises the song, and within about twenty seconds the TV shows it with its album, every night I heard it live, and my photos from those nights. Drop the needle on Depeche Mode's "Everything Counts" and the screen says I've heard it five times; play something I've never seen and it says so: *Not in the archive. Yet.* Nothing is kept: the screen shows what's playing now and lets it go when the record stops. Most-played songs on the site now count what the opening acts played too, so the site and the TV agree.

**v6.3.0** 📸 The whole night. Open a show in the gatefold and my photos from it slide out beside the setlist, full bleed, along with the clips I filmed, sound on: 150 photos and 22 clips from 46 nights so far. Ask the Archive is rebuilt around search, so a band, a venue or a song turns up as you type. Tap a photo or a clip in an answer and it plays right there, the rest of the night a swipe away. And any answer can be shared, with the photo from the night as its preview. [Ask the archive](https://concerts.morperhaus.org/?scene=ask).

**v6.2.0** 💿 Ask the archive which album "Blind Vision" came off and it used to answer with a sentence. Now it hands you the record — *Mange Tout*, Blancmange's second — and the night in Glasgow I heard it, with the other songs off that album marked in the set. Ask about a band and my own photograph from the night leads the answer, framed the way I cropped it and credited to whoever is actually in it. Ask what they played and you see everyone on the bill; ask about a room and you see the room. [Ask the archive](https://concerts.morperhaus.org/?scene=ask).

**v6.1.0** 📣 The archive posts itself. One liner note a day, and on the anniversary of a night I was there, a post about that night — on Bluesky at [@concerts.morperhaus.org](https://bsky.app/profile/concerts.morperhaus.org) and on Mastodon at [@concertsmorperhaus@mastodon.social](https://mastodon.social/@concertsmorperhaus). Every line is fact-checked against the archive before it leaves, more of them carry my own photographs from the night, and Ask the Archive can now tell you which record a song came off. [Read the liner notes](https://concerts.morperhaus.org/liner-notes).

**v6.0.0** 🎸 The Cure played the Hollywood Bowl in May 2023 and put five songs from *Songs of a Lost World* into the set — a record that was still seventeen months away. The archive has now worked out which album almost every song I've watched came off, so a setlist reads as a shape rather than a list: what the night leaned on, what was brand new, and what hadn't arrived yet. [Hear the arc](https://concerts.morperhaus.org/?scene=artists&artist=the-cure).

**v5.3.0** 🎭 One man, four marquees. Brian Setzer has played here seven times since 1995 — as himself, as the Orchestra, as the Nashvillians, once as a '68 Comeback Special — and the archive had him down as four different artists. It knows better now. It also learned to read setlists properly, so it can spot a song coming back years later or a guest who was never on the ticket, and a few photographs that had quietly stopped loading are back where they belong. [See the mosaic](https://concerts.morperhaus.org/?scene=artists&artist=brian-setzer).

**v5.2.0** 🎲 Every story gets a turn. The archive writes its own liner notes, and it had fallen into a rut — of fifteen kinds of story it can tell, the same five kept coming up and five had never appeared once. They weren't worse; they just couldn't score as highly, and the highest score won every week. Now they take turns, and twenty posts link straight through to what was played that night. [Read the liner notes](https://concerts.morperhaus.org/liner-notes).

**v5.0.0** 🎙️ Ask the Archive — right here. Forty years of shows are now a conversation: ask on the site (the journey ends in a chat — or press ⌘K from anywhere), or bring it into Claude. It answers in the archive’s own voice, always true to the shows that really happened. [Ask the archive](https://concerts.morperhaus.org/?scene=ask).

**v4.6.0** ✨ How It Works! Ever wonder how a spreadsheet row becomes a richly connected concert record? Now you can watch it happen. The new [How It Works](https://concerts.morperhaus.org/how-it-works) page walks you through every enrichment tier—from raw artist name and venue to geographic coordinates, artist photos, audio previews, and song-by-song setlists—as an animated cascade in real time.

**v4.4.0** 📖 Liner Notes! Forty-two years of concerts, now with stories. The archive analyzes your history and writes original essays—personal milestones, cultural context, and deep cuts drawn straight from the data. Browse the feed at [/liner-notes](https://concerts.morperhaus.org/liner-notes), filter by category, and subscribe via RSS. App release notes have moved to [What's Playing](https://concerts.morperhaus.org/whats-playing).

Want the full story? Explore recent updates in [What's Playing](https://concerts.morperhaus.org/whats-playing).

## The backstory

I've been going to concerts since 1984. My wife and I have been going together since we started dating in the '90s. From packed arena tours to sweaty club shows, from bands we grew up worshipping to ones we discovered opening for someone else entirely.

During the pandemic, we thought it would be fun to see if we could list every concert we'd ever attended in a Google Sheet. It was a good project to keep us busy during that not-so-great time. Of course, I feature-creeped it almost immediately—adding opening acts, venues, genres, who attended which show, reference links. What started as a simple list became a proper database.

For a while I had it hooked up to a Google Looker Studio dashboard. It was... fine. Functional. But it didn't *feel* like anything. It was data, not memories.

This project is my attempt to turn that data into something that actually captures what it feels like to flip through ticket stubs.

## Features

Six interactive scenes, each one a different lens on the same history:

**[The Timeline](https://concerts.morperhaus.org/?scene=timeline)** — Every concert laid out chronologically. Scroll through four decades, see the density of shows ebb and flow. Hover over any year to preview artist imagery and concert counts with subtle parallax effects.

**[The Venues](https://concerts.morperhaus.org/?scene=venues)** — A network graph connecting venues to the artists who played them. Turns out [we've been to Irvine Meadows](https://concerts.morperhaus.org/?scene=venues&venue=irvine-meadows) a *lot*. Click any venue to see photos, stats, and concert history.

**[The Geography](https://concerts.morperhaus.org/?scene=geography)** — A map of everywhere we've seen live music. Filter by region, click a venue marker to see photos and details of where the shows happened. Legacy badges mark closed or demolished venues.

**[The Genres](https://concerts.morperhaus.org/?scene=genres)** — A sunburst chart breaking down our musical diet. Click into a genre to see every artist.

**[The Artists](https://concerts.morperhaus.org/?scene=artists)** — Browse everyone we've seen, from headliners to openers. [Gatefold album art vibes](https://concerts.morperhaus.org/?scene=artists&artist=depeche-mode) with artist photos, concert histories, setlist integration, live tour dates with ticket links, and my own photos and clips from the nights I was there.

**[Ask the Archive](https://concerts.morperhaus.org/?scene=ask)** — Forty years of shows, as a search box that talks back. Type a band, a venue or a song and it finds it as you type; ask in plain language—which venue we've been to most, who we saw twice in one year—and get answers grounded in shows that actually happened, led by a photo from the night rather than a wall of text. Photos and clips play right in the answer, and any answer can be shared. Press ⌘K from anywhere.

## Where the data comes from

All concert data starts in a **Google Sheet** I've been maintaining since the pandemic—date, headliner, openers, venue, city, who attended, reference links. That's the single source of truth.

But raw data isn't enough. The app enriches everything at build time:

- **Artist photos and metadata** from [TheAudioDB](https://www.theaudiodb.com/), then [Deezer](https://www.deezer.com/) when TheAudioDB has no match
- **Artist discography** from [MusicBrainz](https://musicbrainz.org/) and Cover Art Archive
- **Venue photos** from Google Places API (96% of venues have images)
- **Geocoding** for every venue location via Google Maps Geocoding API
- **Audio preview player** with 30-second track clips from [iTunes/Apple Music](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/) (primary) and [Deezer](https://developers.deezer.com/) (fallback) for 252 artists
- **Setlists** from [setlist.fm](https://setlist.fm/) when available (pre-fetched at build time)
- **Upcoming tour dates** from [Ticketmaster Discovery API](https://developer.ticketmaster.com/) (client-side)

The build-time pipeline fetches, validates, enriches, and generates static JSON files. Runtime features like tour dates load client-side with smart caching. Zero backend servers. Zero monthly costs (beyond the domain).

Want the technical details? See [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md) for the complete data pipeline documentation, or [docs/WORKFLOW.md](docs/WORKFLOW.md) for how this whole thing gets built and maintained.

## How it's built

Honestly? I did this to learn.

I wanted to see if I could build a real [Jamstack](https://jamstack.org/what-is-jamstack/) app from scratch. No backend servers, just static files, APIs for data enrichment, and modern frontend tooling. I'd never done it before.

I also wanted to see what was possible using [Claude Code](https://www.anthropic.com/claude-code) as a collaborator—treating AI as a pair programmer rather than just a search engine. Every feature in here was planned, spec'd, and built through that workflow. The `docs/` folder is basically a paper trail of that experiment.

The result is an app that pulls concert data from a Google Sheet, enriches it with artist images and venue photos from APIs, geocodes every venue, and renders it all as a smooth, animated single-page app. Zero runtime cost. Zero monthly bills (well, except for my Cloudflare Pages domain).

**The stack:** Vite, React, TypeScript, and Tailwind CSS. D3.js handles the timeline and genre visualizations. Leaflet powers the map. Framer Motion makes everything feel good to scroll through.

If you care about that sort of thing, see [docs/ROADMAP.md](docs/ROADMAP.md) for what's coming next and [docs/WORKFLOW.md](docs/WORKFLOW.md) for technical details.

## Running it yourself

### Quick Start (Using Example Data)

Want to see how it works first? Just run it:

```bash
git clone https://github.com/yourusername/concerts.git
cd concerts
npm install
npm run dev
```

The app includes my concert data as static JSON—no setup required. Browse 186 shows to see how it works.

### Using Your Own Concert Data

Ready to build your own concert archive? Follow these steps:

**1. Clone the repository**

```bash
git clone https://github.com/yourusername/concerts.git
cd concerts
npm install
```

**2. Prepare your concert data**

Create a Google Sheet with your concerts using the required format:
- See [data/example-concert-data.csv](data/example-concert-data.csv) for the template
- Read [data/README.md](data/README.md) for column requirements

**Required columns**: Date, Headliner, Venue, City, State
**Optional columns**: Opener_1 through Opener_15, Reference

**3. Set up API credentials**

Configure the APIs needed for the data pipeline:
- Google Sheets API (to fetch your data)
- Google Maps/Places APIs (for geocoding and venue photos)
- setlist.fm API (for concert setlists)

Follow the complete setup guide: [docs/api-setup.md](docs/api-setup.md)

**4. Run the data pipeline**

```bash
npm run build-data  # Fetches from Google Sheets and enriches data
npm run dev         # Starts the dev server
```

For details on the data pipeline and enrichment process, see [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md).

## What's Next

A few things I'm thinking about (whenever I get around to them):

**New Capabilities**
The Artist Scene gains a full discography view ([#5](https://github.com/mmorper/concerts/issues/5)), bringing every artist's catalogue alongside the shows I saw—now that the archive knows which record each song came from, those two halves can finally meet. Audio previews come to setlists ([#22](https://github.com/mmorper/concerts/issues/22)), so you can hear any song from a night with a single click. And the archive's posts head to more places: Instagram ([#334](https://github.com/mmorper/concerts/issues/334)) and others, as part of [Social Syndication](https://github.com/mmorper/concerts/issues/323).

**Enhancements**
Smaller refinements that make the archive easier to roam. Jump straight from a venue's artist network into the Artists scene ([#9](https://github.com/mmorper/concerts/issues/9)) to trace who I saw where, and see renamed venues at a glance on the map ([#8](https://github.com/mmorper/concerts/issues/8)).

**Fixes**
Foundational work that keeps everything honest and quick: richer genre coverage for opening acts ([#69](https://github.com/mmorper/concerts/issues/69)) so the data tells the whole story, trimming a payload the page never needed ([#115](https://github.com/mmorper/concerts/issues/115)) for faster loads, and tidying a dead link left behind by an artist rename ([#300](https://github.com/mmorper/concerts/issues/300)).

And always: more shows to add to the list.

_Built with ❤️ for live music._
