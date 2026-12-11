/**
 * Fact sheet builder (#529) — the deterministic half of the claim verifier.
 */

import { describe, it, expect } from "vitest";
import { buildFactSheet, loadOwnerFacts, type FactSheetSources } from "../../scripts/liner-notes/fact-sheet.ts";
import { buildAliasMap } from "../../scripts/liner-notes/artist-aliases.ts";
import type { Concert } from "../../src/types/concert.ts";

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function concert(over: Partial<Concert> & { date: string; headliner: string }): Concert {
  const [y, m, d] = over.date.split("-").map(Number);
  return {
    id: over.id ?? `c-${over.date}-${slug(over.headliner)}`,
    date: over.date,
    year: y,
    month: m,
    day: d,
    dayOfWeek: "Friday",
    decade: `${Math.floor(y / 10) * 10}s`,
    headliner: over.headliner,
    headlinerNormalized: slug(over.headliner),
    openers: over.openers ?? [],
    genre: "Rock",
    genreNormalized: "rock",
    venue: over.venue ?? "The Venue",
    venueNormalized: over.venueNormalized ?? slug(over.venue ?? "The Venue"),
    city: over.city ?? "Los Angeles",
    state: over.state ?? "California",
    cityState: `${over.city ?? "Los Angeles"}, ${over.state ?? "California"}`,
    reference: "",
    location: { lat: 0, lng: 0 },
  } as Concert;
}

const baseSources: FactSheetSources = {
  concerts: [
    concert({ date: "1990-06-01", headliner: "Test Band" }),
    concert({ date: "1999-06-01", headliner: "Someone Else", openers: ["Test Band"] }),
  ],
  venuesMetadata: {},
  today: "2026-09-12",
};

describe("buildFactSheet", () => {
  it("states today's date up front, for stale-relative-time checks", () => {
    const sheet = buildFactSheet({ artists: [], venues: [] }, baseSources);
    expect(sheet).toContain("TODAY IS 2026-09-12.");
  });

  it("lists every show by an artist, headliner and opener slots both", () => {
    const sheet = buildFactSheet({ artists: ["test-band"], venues: [] }, baseSources);
    expect(sheet).toContain("EVERY SHOW BY Test Band (2 total):");
    expect(sheet).toContain("1990-06-01");
    expect(sheet).toContain("1999-06-01");
    expect(sheet).toMatch(/1999-06-01.*opening for Someone Else/);
  });

  it("reports zero shows for an artist with none, rather than omitting the section", () => {
    const sheet = buildFactSheet({ artists: ["nobody"], venues: [] }, baseSources);
    expect(sheet).toContain("EVERY SHOW BY nobody (0 total):");
    expect(sheet).toContain("(none on record)");
  });

  it("names a venue's closure status when the metadata carries one", () => {
    const sources: FactSheetSources = {
      concerts: [concert({ date: "1990-06-01", headliner: "Test Band", venue: "Gone Arena" })],
      venuesMetadata: {
        "gone-arena": { name: "Gone Arena", status: "demolished", closedDate: "2000-01-01", notes: "Torn down." },
      },
    };
    const sheet = buildFactSheet({ artists: [], venues: ["gone-arena"] }, sources);
    expect(sheet).toContain("EVERY SHOW AT Gone Arena (1 total):");
    expect(sheet).toContain("STATUS: demolished (2000-01-01) — Torn down.");
  });

  it("never states a status line for an open venue", () => {
    const sources: FactSheetSources = {
      concerts: [concert({ date: "1990-06-01", headliner: "Test Band", venue: "Open Club" })],
      venuesMetadata: { "open-club": { name: "Open Club", status: "open" } },
    };
    const sheet = buildFactSheet({ artists: [], venues: ["open-club"] }, sources);
    expect(sheet).not.toContain("STATUS:");
  });

  it("always carries the not-in-the-data disclaimer", () => {
    const sheet = buildFactSheet({ artists: [], venues: [] }, baseSources);
    expect(sheet).toContain("NOT IN THE DATA");
    expect(sheet).toContain("birth year or age at any show");
    expect(sheet).toContain("ticket stubs");
  });

  it("includes owner-confirmed facts when present, so the verifier can stop flagging them", () => {
    const sources: FactSheetSources = {
      ...baseSources,
      ownerFacts: { facts: [{ id: "oc-1992", fact: "I lived in Orange County around 1992." }] },
    };
    const sheet = buildFactSheet({ artists: [], venues: [] }, sources);
    expect(sheet).toContain("OWNER-CONFIRMED PERSONAL FACTS");
    expect(sheet).toContain("I lived in Orange County around 1992.");
  });

  it("omits the owner-facts section entirely when there are none", () => {
    // The fixed disclaimer references "OWNER-CONFIRMED PERSONAL FACTS below" by
    // name regardless, so this checks for the SECTION HEADER specifically.
    const sheet = buildFactSheet({ artists: [], venues: [] }, baseSources);
    expect(sheet).not.toContain("OWNER-CONFIRMED PERSONAL FACTS (true, and safe to state as fact):");
  });

  it("summarizes the archive: first show, total, and shows by state", () => {
    const sheet = buildFactSheet({ artists: [], venues: [] }, baseSources);
    expect(sheet).toContain("ARCHIVE SUMMARY:");
    expect(sheet).toContain("First show on record: 1990-06-01");
    expect(sheet).toContain("2 shows total");
  });
});

describe("buildFactSheet — show numbers and walk-ons", () => {
  const sources: FactSheetSources = {
    concerts: [
      concert({ date: "1998-08-08", headliner: "Host Band" }),
      concert({ date: "1984-01-01", headliner: "First Band" }),
      concert({ date: "2022-08-01", headliner: "Late Band" }),
    ],
    venuesMetadata: {},
    setlists: new Map([
      ["1998-08-08::host-band", [{ name: "Big Song" }, { name: "Duet", with: { name: "Guest Singer" } }]],
    ]),
  };

  it("numbers each show by its place in the archive, so a milestone claim is checkable", () => {
    const sheet = buildFactSheet({ artists: ["late-band"], venues: ["the-venue"] }, sources);
    expect(sheet).toContain("2022-08-01 (Friday, show #3)");
    expect(sheet).toContain("1984-01-01 (Friday, show #1)");
    expect(sheet).toContain('"show #N" above is that show\'s place in the archive');
  });

  it("lists a guest's walk-on even when they have no billed shows", () => {
    const sheet = buildFactSheet({ artists: ["host-band", "guest-singer"], venues: [] }, sources);
    expect(sheet).toContain("EVERY SHOW BY Guest Singer (0 total):");
    expect(sheet).toContain("GUEST APPEARANCES BY Guest Singer");
    expect(sheet).toContain('1998-08-08 — The Venue, Los Angeles, California: joined Host Band on "Duet"');
  });

  it("lists shows by an act the guest also fronts, so 'I saw her with that band' is checkable", () => {
    const withBand: FactSheetSources = {
      ...sources,
      concerts: [...sources.concerts, concert({ date: "1988-03-04", headliner: "Her Band", venue: "Disneyland" })],
      aliases: buildAliasMap({ sharesMember: [{ acts: ["her-band", "guest-singer"], who: "Guest Singer" }] }),
    };
    const sheet = buildFactSheet({ artists: ["host-band", "guest-singer"], venues: [] }, withBand);
    expect(sheet).toContain("SHARES A MEMBER WITH Her Band (Guest Singer) — a different act, shows by Her Band (1 total):");
    expect(sheet).toContain("1988-03-04 (Friday, show #2) — Disneyland, Los Angeles, California");
    // Still a different act: the guest's own billed count stays at zero.
    expect(sheet).toContain("EVERY SHOW BY Guest Singer (0 total):");
  });

  it("names the guest on the host's setlist line, alongside any cover credit", () => {
    const sheet = buildFactSheet({ artists: ["host-band"], venues: [] }, sources);
    expect(sheet).toContain("1998-08-08: Big Song, Duet (with Guest Singer)");

    const withCover: FactSheetSources = {
      ...sources,
      setlists: new Map([
        ["1998-08-08::host-band", [{ name: "Duet", cover: { name: "Old Act" }, with: { name: "Guest Singer" } }]],
      ]),
    };
    expect(buildFactSheet({ artists: ["host-band"], venues: [] }, withCover)).toContain(
      "1998-08-08: Duet (Old Act cover, with Guest Singer)"
    );
  });
});

describe("buildFactSheet — shows by year", () => {
  const at = (date: string, state: string, attendedBy: string) =>
    ({ ...concert({ date, headliner: `Act ${date}`, state }), attendedBy }) as Concert;
  const sheet = buildFactSheet(
    { artists: [], venues: [] },
    {
      ...baseSources,
      concerts: [
        at("2012-03-01", "District of Columbia", "both"),
        at("2012-05-01", "Maryland", "me"),
        at("2012-07-01", "District of Columbia", "me"),
        at("2012-09-01", "Virginia", "wife"),
        at("2014-02-01", "California", "both"),
        // baseSources says today is 2026-09-12: this one has not happened.
        at("2027-03-10", "California", "both"),
      ],
    },
  );

  it("counts the owner's shows in each year, by state, so a claim about a stretch of years can be checked", () => {
    expect(sheet).toContain("2012: District of Columbia 2, Maryland 1 (3)");
    expect(sheet).toContain("2014: California 1 (1)");
  });

  it("leaves out a show his wife went to without him, a show still to come, and a year with no show", () => {
    const byYear = sheet.split("\n").filter((line) => /^\s+\d{4}: /.test(line));
    expect(byYear).toHaveLength(2);
    expect(sheet).not.toContain("2027:");
    expect(byYear.join("\n")).not.toContain("Virginia");
  });
});

describe("buildFactSheet — runs of shows away from home", () => {
  const at = (date: string, state: string, venue: string, attendedBy = "both") =>
    ({ ...concert({ date, headliner: `Act ${date}`, state, venue }), attendedBy }) as Concert;
  const home = ["2001", "2002", "2003", "2004", "2005", "2006", "2007"].map((y) => at(`${y}-01-01`, "California", "Home Hall"));
  const away = [
    at("2010-02-01", "District of Columbia", "The Club"),
    at("2011-02-01", "Maryland", "The Hall"),
    at("2012-02-01", "District of Columbia", "The Club"),
    at("2013-02-01", "Virginia", "The Barn"),
    at("2014-02-01", "District of Columbia", "The Club"),
  ];
  const sheetFor = (concerts: Concert[]) => buildFactSheet({ artists: [], venues: [] }, { ...baseSources, concerts });

  it("gives the run's dates, its count, and the count by state and by venue", () => {
    const sheet = sheetFor([
      ...home,
      ...away,
      // A show she went to without him in the middle of the run does not break it or add to it.
      at("2012-06-01", "California", "Home Hall", "wife"),
      at("2015-01-01", "California", "Home Hall"),
      // A visit back after the run ended is not part of it.
      at("2016-01-01", "District of Columbia", "The Club"),
    ]);
    expect(sheet).toContain("with none in California");
    expect(sheet).toContain("2010-02-01 to 2014-02-01: 5 shows in a row. By state: District of Columbia 3, Maryland 1, Virginia 1");
    expect(sheet).toContain("By venue in that run: The Club 3, The Barn 1, The Hall 1");
  });

  it("reports a run still going at the end of the record, and leaves a show still to come out of it", () => {
    // baseSources says today is 2026-09-12: the 2027 show has not happened.
    const sheet = sheetFor([...home, ...away, at("2027-03-10", "District of Columbia", "The Club")]);
    expect(sheet).toContain("2010-02-01 to 2014-02-01: 5 shows in a row.");
    expect(sheet).not.toContain("6 shows in a row");
  });

  it("says nothing about a short trip", () => {
    expect(sheetFor([...home, ...away.slice(0, 4), at("2015-01-01", "California", "Home Hall")])).not.toContain("in a row");
  });
});

describe("loadOwnerFacts", () => {
  it("parses a well-formed file", () => {
    const parsed = loadOwnerFacts({ facts: [{ id: "a", fact: "True thing." }] });
    expect(parsed.facts).toHaveLength(1);
    expect(parsed.facts[0].fact).toBe("True thing.");
  });

  it("reads absent or malformed input as empty — never an error", () => {
    expect(loadOwnerFacts(undefined).facts).toEqual([]);
    expect(loadOwnerFacts({}).facts).toEqual([]);
    expect(loadOwnerFacts({ facts: "not an array" }).facts).toEqual([]);
    expect(loadOwnerFacts({ facts: [{ id: "bad" }] }).facts).toEqual([]);
  });
});
