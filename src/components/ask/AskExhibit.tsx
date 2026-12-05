// Exhibit rendering (#140, media #593). One composed card per kind, hydrated from local archive
// data via the slugs/ids in the thin envelope. Streaming UX: a stable frame scaffolds immediately,
// prose streams into it, and the kind-specific atoms (photo, genre spine, chips, map, stats)
// resolve when the `exhibit` event lands. Containers/positioning are #141.
//
// Every image follows one ladder — my photo, then a sourced image, then the derived genre tile —
// and falls a rung at runtime if a file fails to load. See ./media.ts for the rules.

import type { ReactNode } from 'react'
import './ask.css'
import { VenueMiniMap } from './VenueMiniMap'
import { getGenreColor, DEFAULT_GENRE_COLOR } from '@/constants/colors'
import { analytics } from '@/services/analytics'
import type { Exchange } from '@/hooks/useAskArchive'
import type { ArchiveLookups } from './types'
import type { ArtistExhibit, VenueExhibit, ListExhibit, SerendipityExhibit, DisambiguationExhibit, Exhibit } from '@/types/exhibit'
import { CameraMark, DerivedArt, FramedPhoto, LadderImage } from './AskMedia'
import { ChipLink, DeepLink, Frame, PhotoButton, Portrait, Prose, captionLookups, useFrameOpener, trackDeepLink, trackPhotoOpened } from './AskCardParts'
import { setlistDeepLink } from '@/utils/deepLinks'
import { AlbumCard, DiscographyCard, ShowCard, SongCard } from './AskRecordCards'
import { GalleryCard } from './AskGalleryCard'
import { ActsCard, EraCard, ShapeCard, SongsCard } from './AskCareerCards'
import {
  BANNER_ASPECT,
  actClips,
  actPhotosOnNight,
  fmtDate,
  frameLink,
  heroLayout,
  leadPhoto,
  nightMediaLabel,
  nightPhoto,
  nightPhotoCount,
  photoCaption,
  venuePhotosOnNight,
  venueSourcedPhoto,
  type Photo,
} from './media'

// ---------- the cards ----------

// An act across its nights (Phase 6): the picture beside every night I saw them. My photo leads when
// I have one, at the size that outranks any sourced image; a never-photographed act gets its sourced
// image, smaller and unbylined. Thumbnails and counts sit only on the nights that have media.
function ArtistCard({ exhibit, archive }: { exhibit: ArtistExhibit; archive: ArchiveLookups }) {
  const f = archive.artistFacts(exhibit.slug)
  const genre = f.primaryGenre ?? f.meta?.genres?.[0]
  const color = genre ? getGenreColor(genre) : DEFAULT_GENRE_COLOR

  const all = archive.media.byArtist.get(exhibit.slug) ?? []
  const clips = actClips(archive.media, exhibit.slug)
  const lead = leadPhoto(archive.media, exhibit.slug)
  const lookups = captionLookups(archive)
  const caption = (p: Photo) => photoCaption(p, { aboutAct: exhibit.slug, ...lookups })
  const viewer = useFrameOpener(archive, trackPhotoOpened('artist'))
  const portrait = <Portrait name={exhibit.name} image={f.meta?.image} color={color} className="ask-act-sourced" />
  // Today in California, as YYYY-MM-DD: the same line the Workers draw for "has happened".
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())

  return (
    <Frame>
      <div className={`ask-act ${lead ? 'mine' : 'sourced'}`}>
        {lead ? (
          <PhotoButton className="ask-act-photo" onOpen={() => viewer.open(all, all.indexOf(lead))} label={caption(lead)}>
            <FramedPhoto photo={lead} aspect={0.8} alt={caption(lead)} fallback={portrait} eager />
            {all.length > 1 && <span className="ask-hero-count">{all.length} photos</span>}
            <span className="ask-hero-cap">
              <CameraMark size={12} /> {caption(lead)}
            </span>
          </PhotoButton>
        ) : (
          portrait
        )}
        <div className="ask-nights-list">
          {f.shows.map((c) => {
            const photos = actPhotosOnNight(archive.media, c.date, exhibit.slug)
            const nightClips = clips.filter((k) => k.date === c.date)
            const media = nightMediaLabel(photos.length, nightClips.length)
            const thumb = photos[0] ?? null
            const poster = nightClips[0]?.poster
            const opening = c.headlinerNormalized !== exhibit.slug ? `opening for ${c.headliner}` : ''
            // The list holds every night on record; say which were not mine (#762).
            const whose = c.date >= today ? 'coming up' : c.attendedBy === 'wife' ? "my wife's show" : ''
            const href = setlistDeepLink(exhibit.slug, c.date)
            return (
              <a key={c.id} className="ask-act-night" href={href} onClick={() => trackDeepLink('artist', href)}>
                <span className="d">{fmtDate(c.date)}</span>
                <span className="v">
                  <span className="n">{c.venue}</span>
                  <span className="c">{[c.city, opening, whose].filter(Boolean).join(' · ')}</span>
                </span>
                {media && (
                  <span className="m">
                    <span className="t">{media}</span>
                    {thumb ? (
                      <FramedPhoto photo={thumb} aspect={1} alt="" className="th" fallback={<DerivedArt name={exhibit.name} color={color} />} />
                    ) : (
                      <LadderImage sources={[poster]} alt="" className="th" fallback={<DerivedArt name={exhibit.name} color={color} />} />
                    )}
                  </span>
                )}
              </a>
            )
          })}
        </div>
      </div>
      <div className="ask-links">
        {clips[0] && (
          <DeepLink href={frameLink(clips[0], exhibit.slug)} kind="artist">
            {clips.length === 1 ? `Watch “${clips[0].song ?? 'the clip'}”` : `Watch ${clips.length} clips`} in the gatefold
          </DeepLink>
        )}
        <DeepLink href={exhibit.deepLink} kind="artist">
          See all {f.count || ''} {exhibit.name} shows on the site
        </DeepLink>
      </div>
    </Frame>
  )
}

function VenueCard({ exhibit, archive }: { exhibit: VenueExhibit; archive: ArchiveLookups }) {
  const f = archive.venueFacts(exhibit.slug)
  const color = f.primaryGenre ? getGenreColor(f.primaryGenre) : DEFAULT_GENRE_COLOR
  const lookups = captionLookups(archive)
  const newestFirst = [...f.shows].reverse()

  // Hero ladder: my venue shot (newest night first) → the sourced venue photo → the map.
  const mine = newestFirst.map((c) => venuePhotosOnNight(archive.media, c.date)[0]).find((p): p is Photo => !!p)
  const sourced = venueSourcedPhoto(f.meta)
  // One frame per night I was there, oldest first, at most four.
  const picks = newestFirst
    .map((c) => ({ c, pick: nightPhoto(archive.media, c) }))
    .filter((x): x is { c: (typeof x)['c']; pick: NonNullable<(typeof x)['pick']> } => !!x.pick)
    .slice(0, 4)
    .reverse()
  const stripPhotos = picks.map((x) => x.pick.photo)
  const viewerPhotos = mine && !stripPhotos.includes(mine) ? [mine, ...stripPhotos] : stripPhotos
  const caption = (p: Photo) => photoCaption(p, lookups)
  const viewer = useFrameOpener(archive, trackPhotoOpened('venue'))

  const capText = [exhibit.name, f.cityState].filter(Boolean).join(' · ')
  const mapHero = (
    <div className="ask-map-wrap">
      {f.location ? (
        <VenueMiniMap lat={f.location.lat} lng={f.location.lng} label={exhibit.name} />
      ) : (
        <div className="ask-map-fallback">
          <div className="pin" />
        </div>
      )}
      <div className="cap">{capText}</div>
    </div>
  )
  const inset = f.location ? (
    <div className="ask-map-inset" aria-hidden="true">
      <VenueMiniMap lat={f.location.lat} lng={f.location.lng} label={exhibit.name} />
    </div>
  ) : null

  let hero: ReactNode
  if (mine) {
    const cap = caption(mine)
    const open = () => viewer.open(viewerPhotos, viewerPhotos.indexOf(mine))
    const derived = <DerivedArt name={exhibit.name} color={color} className="ask-hero-derived" />
    hero =
      heroLayout(mine) === 'banner' ? (
        <div className="ask-venue-hero">
          <PhotoButton className="ask-hero banner" onOpen={open} label={cap}>
            <FramedPhoto photo={mine} aspect={BANNER_ASPECT} alt={cap} fallback={derived} eager />
            <span className="ask-hero-cap">
              <CameraMark /> {cap}
            </span>
          </PhotoButton>
          {inset}
        </div>
      ) : (
        <div className="ask-venue-duo">
          <PhotoButton className="ask-hero portrait" onOpen={open} label={cap}>
            <FramedPhoto photo={mine} alt={cap} fallback={derived} eager />
          </PhotoButton>
          <div className="ask-venue-duo-side">
            {mapHero}
            <p className="ask-cap">
              <CameraMark /> {cap}
            </p>
          </div>
        </div>
      )
  } else if (sourced) {
    hero = (
      <LadderImage
        sources={[sourced]}
        alt={exhibit.name}
        className="ask-venue-sourced"
        fallback={mapHero}
        eager
        wrap={(img) => (
          <div className="ask-venue-hero">
            <div className="ask-hero banner">
              {img}
              <span className="ask-hero-cap">{capText}</span>
            </div>
            {inset}
          </div>
        )}
      />
    )
  } else {
    hero = mapHero
  }

  return (
    <Frame>
      {hero}
      <div className="stats">
        {f.count > 0 && <div className="stat"><div className="v">{f.count}</div><div className="k">Shows</div></div>}
        {f.firstYear && <div className="stat"><div className="v">{f.firstYear}</div><div className="k">First</div></div>}
        {f.lastYear && <div className="stat"><div className="v">{`'${String(f.lastYear).slice(2)}`}</div><div className="k">Latest</div></div>}
      </div>
      {picks.length > 1 && (
        <div className="ask-nights">
          <div className="ask-strip-head">One frame from each night</div>
          <div className="ask-nights-row">
            {picks.map(({ c, pick }) => {
              const cap = caption(pick.photo)
              const sub =
                pick.relation === 'venue' ? 'The venue' : pick.relation === 'other-act' ? `Photo: ${pick.photo.artist}, same bill` : null
              return (
                <PhotoButton key={c.id} className="ask-night" onOpen={() => viewer.open(viewerPhotos, viewerPhotos.indexOf(pick.photo))} label={cap}>
                  <FramedPhoto photo={pick.photo} aspect={1} alt={cap} fallback={<DerivedArt name={c.headliner} color={getGenreColor(c.genre)} />} />
                  <span className="y">
                    {c.year} · {c.headliner}
                  </span>
                  {sub && <span className="w">{sub}</span>}
                </PhotoButton>
              )
            })}
          </div>
        </div>
      )}
      <DeepLink href={exhibit.deepLink} kind="venue">Open {exhibit.name} on the site</DeepLink>
    </Frame>
  )
}

function ListCard({ exhibit, archive }: { exhibit: ListExhibit; archive: ArchiveLookups }) {
  const lookups = captionLookups(archive)
  return (
    <Frame>
      <div className="ask-list-title">{exhibit.title}</div>
      {exhibit.rows.map((r) => {
        const c = archive.concertById(r.concertId)
        const pick = c ? nightPhoto(archive.media, c) : null
        const color = c ? getGenreColor(c.genre) : DEFAULT_GENRE_COLOR
        const meta = archive.artistFacts(r.artist.slug).meta
        const count = nightPhotoCount(archive.media, r.date)
        return (
          <a key={r.concertId} className="ask-row" href={pick ? frameLink(pick.photo, r.artist.slug) : r.artist.deepLink} onClick={() => analytics.trackEvent('ask_deeplink_clicked', { kind: 'list', target_scene: 'artists' })}>
            <span className="yr">{r.date.slice(0, 4)}</span>
            <span className="th">
              {pick ? (
                <>
                  <FramedPhoto
                    photo={pick.photo}
                    aspect={1}
                    alt={photoCaption(pick.photo, { aboutAct: r.artist.slug, ...lookups })}
                    className="mine"
                    fallback={<DerivedArt name={r.artist.name} color={color} />}
                  />
                  {count > 1 && <span className="b">{count}</span>}
                </>
              ) : (
                <Portrait name={r.artist.name} image={meta?.image} color={color} className="src" round />
              )}
            </span>
            <span className="who">
              {r.artist.name}
              {pick?.relation === 'venue' && <span className="vtag">venue</span>}
              {pick?.relation === 'other-act' && <span className="vtag">photo: {pick.photo.artist}</span>}
            </span>
            <span className="where">{r.venue.name}</span>
          </a>
        )
      })}
    </Frame>
  )
}

function SerendipityCard({ exhibit, archive }: { exhibit: SerendipityExhibit; archive: ArchiveLookups }) {
  const c = archive.concertById(exhibit.concertId)
  const af = archive.artistFacts(exhibit.artist.slug)
  const color = c ? getGenreColor(c.genre) : DEFAULT_GENRE_COLOR
  const lookups = captionLookups(archive)
  // This night's frame; else my photo of them from another night (the caption says so).
  const photo = (c && nightPhoto(archive.media, c)?.photo) || leadPhoto(archive.media, exhibit.artist.slug)
  const caption = (p: Photo) => photoCaption(p, { aboutAct: exhibit.artist.slug, aboutDate: c?.date, ...lookups })
  const nightPhotos = photo ? (archive.media.byDate.get(photo.date) ?? [photo]) : []
  const viewer = useFrameOpener(archive, trackPhotoOpened('serendipity'))
  return (
    <Frame>
      <div className="ex-head">
        {photo ? (
          <PhotoButton className="ex-photo-btn" onOpen={() => viewer.open(nightPhotos, nightPhotos.indexOf(photo))} label={caption(photo)}>
            <FramedPhoto photo={photo} aspect={1} alt={caption(photo)} className="ex-photo" fallback={<Portrait name={exhibit.artist.name} image={af.meta?.image} color={color} className="ex-photo" />} />
          </PhotoButton>
        ) : (
          <Portrait name={exhibit.artist.name} image={af.meta?.image} color={color} className="ex-photo" />
        )}
        <div className="ex-title">
          <div className="n">{exhibit.artist.name}</div>
          {c && (
            <div className="meta">
              <span className="gd" style={{ background: color }} />
              {[c.venue, c.cityState, fmtDate(c.date)].filter(Boolean).join(' · ')}
            </div>
          )}
          {photo && (
            <div className="ask-cap small">
              <CameraMark size={12} /> {caption(photo)}
            </div>
          )}
        </div>
      </div>
      <DeepLink href={exhibit.artist.deepLink} kind="serendipity">See {exhibit.artist.name} on the site</DeepLink>
    </Frame>
  )
}

function DisambiguationCard({ exhibit, archive }: { exhibit: DisambiguationExhibit; archive: ArchiveLookups }) {
  return (
    <Frame>
      <div className="chips">
        {exhibit.candidates.map((c) => {
          if (c.entity !== 'artist') return <ChipLink key={c.slug} entity={c} kind="disambiguation" />
          // A face to choose by (#593): my photo of them, else the portrait, else the genre tile.
          const f = archive.artistFacts(c.slug)
          const genre = f.primaryGenre ?? f.meta?.genres?.[0]
          const color = genre ? getGenreColor(genre) : DEFAULT_GENRE_COLOR
          const mine = leadPhoto(archive.media, c.slug)
          const portrait = <Portrait name={c.name} image={f.meta?.image} color={color} className="chip-av" round />
          const avatar = mine ? <FramedPhoto photo={mine} aspect={1} alt="" className="chip-av" fallback={portrait} /> : portrait
          return <ChipLink key={c.slug} entity={c} kind="disambiguation" avatar={avatar} />
        })}
      </div>
    </Frame>
  )
}

function RefusalCard({ ex }: { ex: Exchange }) {
  return (
    <div className="ask-answer">
      <p className="ex-prose ask-refusal">{ex.message || ex.prose}</p>
    </div>
  )
}

// ---------- entry point ----------

export function AskExhibit({ exchange, archive }: { exchange: Exchange; archive: ArchiveLookups }) {
  const { exhibit, status } = exchange

  // Refusal/error: one quiet line regardless of any partial exhibit.
  if (status === 'refused' || status === 'error' || exhibit?.kind === 'refusal') return <RefusalCard ex={exchange} />

  // Hold the answer back until it is composed: rather than paint an empty frame (which
  // reads as "broken") and a churn of "consulting…" text, the box shows the question and its
  // thinking dots, and the real exhibit hydrates here once the `exhibit` event lands.
  if (!exhibit) return null

  // A sentence or two first, then the exhibit as the largest thing on screen (Phase 6).
  return (
    <div className="ask-answer">
      <Prose ex={exchange} />
      <ExhibitCard exhibit={exhibit} archive={archive} />
    </div>
  )
}

function ExhibitCard({ exhibit, archive }: { exhibit: Exhibit; archive: ArchiveLookups }) {
  switch (exhibit.kind) {
    case 'artist':
      return <ArtistCard exhibit={exhibit} archive={archive} />
    case 'venue':
      return <VenueCard exhibit={exhibit} archive={archive} />
    case 'list':
      return <ListCard exhibit={exhibit} archive={archive} />
    case 'serendipity':
      return <SerendipityCard exhibit={exhibit} archive={archive} />
    case 'album':
      return <AlbumCard exhibit={exhibit} archive={archive} />
    case 'discography':
      return <DiscographyCard exhibit={exhibit} archive={archive} />
    case 'show':
      return <ShowCard exhibit={exhibit} archive={archive} />
    case 'era':
      return <EraCard exhibit={exhibit} archive={archive} />
    case 'shape':
      return <ShapeCard exhibit={exhibit} archive={archive} />
    case 'songs':
      return <SongsCard exhibit={exhibit} archive={archive} />
    case 'acts':
      return <ActsCard exhibit={exhibit} archive={archive} />
    case 'gallery':
      return <GalleryCard exhibit={exhibit} archive={archive} />
    case 'song':
      return <SongCard exhibit={exhibit} archive={archive} />
    case 'disambiguation':
      return <DisambiguationCard exhibit={exhibit} archive={archive} />
    default:
      // Plain, or an unknown kind from a newer worker than this bundle: the prose above is all.
      return null
  }
}
