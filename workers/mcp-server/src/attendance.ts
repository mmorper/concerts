/**
 * Which shows the tools may call "mine" (#762).
 *
 * concerts.json is everything on the owner's sheet: shows he went to, shows his
 * wife went to without him, shows on the calendar that have not happened, and
 * rows whose "who" cell could not be read. The site shows all of it. These
 * Workers speak in his first person ("I've seen Depeche Mode four times"), so
 * every tool sees only the shows he attended that are over, and the data files
 * derived from the whole sheet are cut down to the same shows here.
 *
 * The rule mirrors scripts/utils/attendance.ts and scripts/liner-notes/leads.ts:
 * `attendedBy` of `me` or `both`, and dated before today in California. Unknown
 * attendance is not a yes. A show dated today is not over until tomorrow.
 */
import type { MediaIndexFile } from "./media.js";
import type { AlbumEras, Concert, VenuesMetadata } from "./types.js";

/** The owner's time zone. The UTC date is a day ahead every evening there. */
export const OWNER_TIME_ZONE = "America/Los_Angeles";

export function todayIn(timeZone = OWNER_TIME_ZONE, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function ownerAttended(attendedBy: Concert["attendedBy"]): boolean {
  return attendedBy === "me" || attendedBy === "both";
}

/**
 * `attended`: shows he went to that are over, the only ones a tool may count.
 * `upcoming`: shows he is down for that have not happened, for "on the calendar".
 * Everything else (his wife's shows, unreadable rows) is in neither.
 */
export function splitByAttendance(
  concerts: Concert[],
  today: string,
): { attended: Concert[]; upcoming: Concert[] } {
  const attended: Concert[] = [];
  const upcoming: Concert[] = [];
  for (const c of concerts) {
    if (!ownerAttended(c.attendedBy)) continue;
    (c.date < today ? attended : upcoming).push(c);
  }
  return { attended, upcoming };
}

/**
 * Each venue's show list and stats recomputed over the attended shows. A venue
 * with none left is dropped, so it reads as "not in the archive" rather than
 * "0 shows".
 */
export function attendedVenues(venues: VenuesMetadata, attended: Concert[]): VenuesMetadata {
  const ids = new Set(attended.map((c) => c.id));
  const out: VenuesMetadata = {};
  for (const [key, v] of Object.entries(venues)) {
    const shows = (v.concerts ?? []).filter((r) => ids.has(r.id)).sort((a, b) => a.date.localeCompare(b.date));
    if (!shows.length) continue;
    out[key] = {
      ...v,
      concerts: shows,
      stats: {
        totalConcerts: shows.length,
        firstEvent: shows[0].date,
        lastEvent: shows[shows.length - 1].date,
        uniqueArtists: new Set(shows.map((r) => r.headliner)).size,
      },
    };
  }
  return out;
}

/** Album-cycle data for the attended shows only, including each artist's eras seen. */
export function attendedEras(eras: AlbumEras, attended: Concert[]): AlbumEras {
  const ids = new Set(attended.map((c) => c.id));
  const dates = new Set(attended.map((c) => c.date));
  const concerts = Object.fromEntries(Object.entries(eras.concerts).filter(([id]) => ids.has(id)));
  const artists = Object.fromEntries(
    Object.entries(eras.artists).map(([key, a]) => {
      const erasSeen = a.erasSeen
        .map((e) => {
          const kept = e.dates.filter((d) => dates.has(d));
          return { ...e, dates: kept, showCount: kept.length };
        })
        .filter((e) => e.dates.length > 0);
      return [key, { ...a, erasSeen }];
    }),
  );
  return { ...eras, concerts, artists };
}

/** Media from attended shows only. */
export function attendedMedia(media: MediaIndexFile, attended: Concert[]): MediaIndexFile {
  const dates = new Set(attended.map((c) => c.date));
  return { ...media, assets: media.assets.filter((a) => dates.has(a.date)) };
}
