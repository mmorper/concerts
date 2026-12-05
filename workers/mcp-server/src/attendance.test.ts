/**
 * Whose show it was (#762).
 *
 * The archive holds shows the owner was at, shows that were his wife's without
 * him, shows nobody has recorded an attendee for, and shows that have not
 * happened. Only the first kind may ever be counted as "I saw". Every test here
 * puts one row of each of the other kinds next to his and checks that the tool
 * keeps the row, labels it, and leaves it out of the count.
 */
import { describe, it, expect } from "vitest";
import { isMine, standing, standingLabel, standingNote, todayISO } from "./attendance.js";
import { ATTENDANCE_RULE, OWNER_IDENTITY_NOTE, OWNER_IDENTITY_RULE } from "./owner.js";
import {
  archiveInfo,
  artistHistory,
  careerPositionNight,
  careerShape,
  careerShapeData,
  concertSetlist,
  mediaResults,
  mineIds,
  onThisDay,
  queryConcertsJson,
  searchConcerts,
  surpriseMe,
  venueHistory,
} from "./tools.js";
import type { AlbumEras, Concert, ConcertEra, VenuesMetadata } from "./types.js";

const TODAY = "2026-12-05";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

let seq = 0;
function mk(date: string, headliner: string, attendedBy: Concert["attendedBy"], venue = "The Bowl"): Concert {
  const [y, m, d] = date.split("-").map(Number);
  return {
    id: `c${++seq}`,
    date,
    headliner,
    headlinerNormalized: slug(headliner),
    genre: "New Wave",
    genreNormalized: "new-wave",
    openers: [],
    venue,
    venueNormalized: slug(venue),
    city: "Los Angeles",
    state: "California",
    cityState: "Los Angeles, California",
    year: y,
    month: m,
    day: d,
    dayOfWeek: "",
    decade: `${Math.floor(y / 10) * 10}s`,
    location: { lat: 0, lng: 0 },
    ...(attendedBy ? { attendedBy } : {}),
  };
}

// The Band: his twice (once with his wife), hers once, unrecorded once, and one to come.
const mine1 = mk("1990-06-04", "The Band", "me");
const hers = mk("1987-06-04", "The Band", "wife");
const both = mk("2010-06-04", "The Band", "both");
const unknown = mk("2015-06-04", "The Band", undefined);
const future = mk("2027-06-04", "The Band", "me");
// An act only his wife has seen.
const hersOnly = mk("1988-03-04", "Her Act", "wife", "The Club");
const other = mk("2001-02-11", "Other Act", "me", "The Club");
const ALL = [mine1, hers, both, unknown, future, hersOnly, other];

const VENUES: VenuesMetadata = {
  "the-bowl": {
    name: "The Bowl",
    normalizedName: "the-bowl",
    city: "Los Angeles",
    state: "California",
    cityState: "Los Angeles, California",
    status: "active",
    stats: { totalConcerts: 5, firstEvent: "1987-06-04", lastEvent: "2027-06-04", uniqueArtists: 1 },
    concerts: [hers, mine1, both, unknown, future].map((c) => ({ id: c.id, date: c.date, headliner: c.headliner })),
  },
} as VenuesMetadata;

describe("standing", () => {
  it("counts only 'me' and 'both' on a past date as his", () => {
    expect(ALL.map((c) => standing(c, TODAY))).toEqual([
      "mine", "wife", "mine", "unrecorded", "upcoming", "wife", "mine",
    ]);
    expect(ALL.filter((c) => isMine(c, TODAY))).toHaveLength(3);
  });

  it("does not call tonight's show seen, and reads the date in California", () => {
    expect(standing({ date: TODAY, attendedBy: "me" }, TODAY)).toBe("upcoming");
    // 5pm on March 9 in California is already March 10 in UTC.
    expect(todayISO(new Date("2027-03-10T01:00:00Z"))).toBe("2027-03-09");
  });

  it("labels every row that is not his, and no row that is", () => {
    expect(standingLabel(mine1, TODAY)).toBe("");
    expect(standingLabel(hers, TODAY)).toBe(" (my wife's show; I wasn't there)");
    expect(standingLabel(unknown, TODAY)).toBe(" (no record of who went)");
    expect(standingLabel(future, TODAY)).toBe(" (coming up; hasn't happened yet)");
  });

  it("sums a mixed list up in one sentence, and says nothing about a list that is all his", () => {
    expect(standingNote([mine1, hers, both, unknown, future], TODAY)).toBe(
      "Of these 5, 1 was my wife's show without me, 1 has no record of who went, 1 hasn't happened yet. I was at 2.",
    );
    expect(standingNote([hersOnly], TODAY)).toContain("I was at none of them.");
    expect(standingNote([mine1, both], TODAY)).toBe("");
  });
});

describe("get_archive_info", () => {
  const text = archiveInfo(ALL, null, undefined, TODAY);

  it("counts his shows only", () => {
    expect(text).toContain("I've been to 3 concerts");
    expect(text).toContain("The Band (2)");
    expect(text).not.toContain("Her Act");
  });

  it("says how many rows are not his, by kind", () => {
    expect(text).toContain("1 more show is on the calendar.");
    expect(text).toContain("2 more shows in here were my wife's, without me.");
    expect(text).toContain("1 more has no record of who went");
  });

  it("no longer claims he was at every show", () => {
    expect(text).not.toMatch(/every show in me/);
  });

  it("ignores the site-wide genre fact once any row is not his", () => {
    const facts = { facts: [{ id: "top-genre", headline: "Punk: 99 shows" }] } as never;
    expect(archiveInfo(ALL, facts, undefined, TODAY)).toContain("More New Wave than anything else — 3 shows.");
    expect(archiveInfo([mine1, both], facts, undefined, TODAY)).toContain("More Punk than anything else — 99 shows.");
  });
});

describe("get_artist_history", () => {
  it("counts his nights and lists the rest apart, labelled", () => {
    const text = artistHistory(ALL, "The Band", {}, {}, null, undefined, null, TODAY);
    expect(text).toContain("2 times, across 20 years (1990–2010)");
    const [counted, rest] = text.split("Also in the archive, and not counted above:");
    expect(counted).toContain("1. June 4, 1990");
    expect(counted).toContain("2. June 4, 2010");
    expect(counted).not.toContain("1987");
    expect(rest).toContain("June 4, 1987");
    expect(rest).toContain("(my wife's show; I wasn't there)");
    expect(rest).toContain("(no record of who went)");
    expect(rest).toContain("(coming up; hasn't happened yet)");
  });

  it("says so when he has never seen the act", () => {
    const text = artistHistory(ALL, "Her Act", {}, {}, null, undefined, null, TODAY);
    expect(text).toContain("I haven't seen");
    expect(text).toContain("(my wife's show; I wasn't there)");
    expect(text).not.toMatch(/I've seen|Seen \d|A single show/);
  });

  it("drops narration written over every row when some rows are not his", () => {
    const narration = { context: "CONTEXT", closingArc: "Five nights in all." };
    expect(artistHistory(ALL, "The Band", {}, {}, narration, undefined, null, TODAY)).not.toContain("Five nights");
    expect(artistHistory(ALL, "Other Act", {}, {}, narration, undefined, null, TODAY)).toContain("Five nights");
  });
});

describe("get_venue_history", () => {
  const text = venueHistory(VENUES, ALL, "The Bowl", { closingArc: "Five visits." }, TODAY);

  it("gives the archive's total and his own, and labels each row that is not his", () => {
    expect(text).toContain("5 shows in the archive, 2 of them mine.");
    expect(text).toContain("June 4, 1987 — [The Band]");
    expect(text.match(/\(my wife's show; I wasn't there\)/g)).toHaveLength(1);
    expect(text.match(/\(coming up; hasn't happened yet\)/g)).toHaveLength(1);
    expect(text).toContain("Visited 2 times, 1990 to 2010.");
    expect(text).not.toContain("Five visits.");
  });

  it("says he has not been when no show there was his", () => {
    const venues = {
      "the-club": { ...VENUES["the-bowl"], name: "The Club", normalizedName: "the-club", stats: undefined, concerts: [{ id: hersOnly.id, date: hersOnly.date, headliner: hersOnly.headliner }] },
    } as unknown as VenuesMetadata;
    const club = venueHistory(venues, ALL, "The Club", null, TODAY);
    expect(club).toContain("1 show in the archive, none of them mine.");
    expect(club).toContain("I haven't been here myself.");
  });
});

describe("search_concerts and on_this_day", () => {
  it("search keeps every row, labels the ones that are not his and sums them up", () => {
    const { text, matches } = searchConcerts(ALL, { artist: "The Band" }, null, TODAY);
    expect(matches).toHaveLength(5);
    expect(text).toContain("(Jun 1987) [c2] (my wife's show; I wasn't there)");
    expect(text).toContain("I was at 2.");
  });

  it("search adds no note when every match is his", () => {
    expect(searchConcerts(ALL, { artist: "Other Act" }, null, TODAY).text).not.toContain("Of these");
  });

  it("on this day labels the rows that are not his", () => {
    const { text } = onThisDay(ALL, 6, 4, null, TODAY);
    expect(text).toMatch(/1987: .*\(my wife's show; I wasn't there\)/);
    expect(text).toMatch(/1990: .*\[c1\]$/m);
  });
});

describe("tools that only speak as 'I'", () => {
  it("surprise_me never picks a show that was not his", () => {
    for (let i = 0; i < 3; i++) {
      const r = surpriseMe(ALL, () => i, null, {}, {}, TODAY);
      expect(isMine(r.concert, TODAY)).toBe(true);
    }
    // "The only time Other Act appears" must not be thrown off by his wife's rows.
    expect(surpriseMe(ALL, () => 2, null, {}, {}, TODAY).concert.id).toBe(other.id);
  });

  it("get_concert_setlist labels the night when it was not his", () => {
    expect(concertSetlist(ALL, null, { concertId: hers.id }, {}, null, null, {}, null, TODAY)).toContain(
      "[c2] (my wife's show; I wasn't there).",
    );
    expect(concertSetlist(ALL, null, { concertId: mine1.id }, {}, null, null, {}, null, TODAY)).not.toContain("my wife");
  });

  it("get_concert_setlist, asked which night, counts his nights and labels the rest", () => {
    const band = concertSetlist(ALL, null, { artist: "The Band" }, {}, null, null, {}, null, TODAY);
    expect(band).toContain("I've seen The Band 2 times, and the archive has 5 of their shows — which night?");
    expect(band).toContain("[c2] (my wife's show; I wasn't there)");
    expect(band).toContain("[c5] (coming up; hasn't happened yet)");
    expect(band).toMatch(/\[c1\]$/m);
    const hersTwice = [...ALL, mk("1989-03-04", "Her Act", "wife", "The Club")];
    const herAct = concertSetlist(hersTwice, null, { artist: "Her Act" }, {}, null, null, {}, null, TODAY);
    expect(herAct).toContain("I haven't seen Her Act myself; the archive has 2 of their shows — which night?");
    expect(herAct).not.toContain("I've seen");
  });

  it("get_media, with nothing to show, labels the nights it names", () => {
    const media = { assets: [] } as never;
    const { text } = mediaResults(ALL, media, { artist: "The Band" }, null, undefined, TODAY);
    expect(text).toContain("The Bowl (my wife's show; I wasn't there)");
    expect(text).not.toContain("2027");
  });

  it("get_career_position defaults to his most recent night, not a later one that was not his", () => {
    const night = careerPositionNight(ALL, { artist: "The Band" }, undefined, TODAY);
    expect("concert" in night && night.concert.id).toBe(both.id);
    // A night asked for by date is still found, whoever went.
    const asked = careerPositionNight(ALL, { artist: "The Band", date: "1987" }, undefined, TODAY);
    expect("concert" in asked && asked.concert.id).toBe(hers.id);
  });
});

describe("get_career_shape", () => {
  const era = (c: Concert, title: string): ConcertEra =>
    ({
      concertId: c.id,
      artistKey: c.headlinerNormalized,
      date: c.date,
      currentAlbum: { mbid: title, title, releaseDate: "1980-01-01", coverAvailable: true },
      daysSinceRelease: 100,
      cycleBucket: "current",
      albumsBefore: 1,
      albumsAfter: 1,
      isDebutEra: false,
      definingAlbum: null,
      definingAlbumAhead: false,
      definingAlbumMonthsAway: null,
    }) as unknown as ConcertEra;
  const eras = {
    version: "1",
    generatedAt: "",
    concerts: Object.fromEntries([mine1, hers, both].map((c, i) => [c.id, era(c, `Album ${i}`)])),
    artists: {
      "the-band": {
        artistKey: "the-band",
        displayName: "The Band",
        erasSeen: [
          { albumSlug: "a", title: "Album A", showCount: 1, dates: [hers.date] },
          { albumSlug: "b", title: "Album B", showCount: 1, dates: [mine1.date] },
        ],
      },
    },
  } as unknown as AlbumEras;

  it("places only his nights", () => {
    expect(careerShapeData(eras)!.placed).toBe(3);
    expect(careerShapeData(eras, mineIds(ALL, TODAY))!.placed).toBe(2);
    expect(careerShape(ALL, eras, TODAY)).toContain("I can place 2 of my 3 nights");
  });

  it("does not count an era he only has through his wife's show", () => {
    expect(careerShapeData(eras)!.multiEra).toHaveLength(1);
    expect(careerShapeData(eras, mineIds(ALL, TODAY))!.multiEra).toHaveLength(0);
  });
});

describe("what the model is told", () => {
  it("query receives who went, so it can leave the other rows out", () => {
    expect(queryConcertsJson([hers])).toContain('"attendedBy":"wife"');
  });

  it("the identity text no longer says every show is his, and says how the others are marked", () => {
    for (const text of [OWNER_IDENTITY_RULE, OWNER_IDENTITY_NOTE]) {
      expect(text).not.toMatch(/(?<!Not )every (show|concert)[^.]*(he|Mike) went to/i);
      expect(text).toMatch(/wife/);
    }
    expect(OWNER_IDENTITY_RULE).toContain(ATTENDANCE_RULE);
    expect(ATTENDANCE_RULE).toContain("(my wife's show; I wasn't there)");
  });
});
