/**
 * The library, on invented records: the real shelf stays out of this repository.
 *
 * It also writes test/fixtures/now-spinning-records.json, one example of GET /library, which the tvOS
 * app's previews and UI tests load. After a deliberate change, regenerate it:
 *   UPDATE_FIXTURES=1 npx vitest run src/library.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLibrary, COVER_SEND_MS, filedAs, shelfRows, showsByAct, type ConcertRow, type ShelfRow, type Shows } from "./library.js";
import { actKey, rulesFingerprint } from "./match.js";
import { SCHEMA } from "./play-log.js";
import { missingArtists, putArtists, putSleeve, putList, putTracks, rematch, SHELF_SCHEMA, type ListedRecord } from "./shelf.js";
import { fakeSql } from "./test-sql.js";

const FILE = join(__dirname, "..", "..", "..", "test", "fixtures", "now-spinning-records.json");
const TODAY = "2027-05-24";

const concerts: ConcertRow[] = [
  { date: "2003-09-20", headliner: "The Paper Lanterns", venue: "Harbor Pavilion", city: "San Bernardino", attendedBy: "both" },
  { date: "2023-05-24", headliner: "The Paper Lanterns", openers: ["Tin Harvest"], venue: "The Orchard", city: "Los Angeles", attendedBy: "both" },
  { date: "2027-06-23", headliner: "Glass Harbor", venue: "The Foundry", city: "Los Angeles", attendedBy: "both" },
  { date: "2019-02-02", headliner: "Ada Quill", venue: "The Foundry", city: "Los Angeles", attendedBy: "wife" },
];
const manifestFor = (names: string[], more: object = {}) => ({
  v: 1, generatedAt: "", rules: rulesFingerprint(), covers: [], ambiguous: [] as string[], problems: [],
  acts: Object.fromEntries(names.map((n) => [actKey(n), actKey(n)])),
  ...more,
});
const shows = showsByAct(manifestFor(["The Paper Lanterns", "Tin Harvest", "Glass Harbor", "Ada Quill"]), concerts)!;

let nextId = 1;
const row = (artist: string, title: string, more: Partial<ShelfRow> = {}): ShelfRow => ({
  id: nextId++, title, artists: [artist], person: null, year: 1984, cover: null, played: null, unsure: false, songs: [], ...more,
});
const build = (rows: ShelfRow[], s: Shows | null = shows, settled = true) => buildLibrary({ rows, settled }, s, { today: TODAY, random: () => 0 });
const reason = (r: ShelfRow, s: Shows | null = shows, settled = true) => build([r], s, settled).picks[0]?.reason;

describe("A to Z", () => {
  it.each([
    ["The Paper Lanterns", null, "Paper Lanterns"],
    ["A Fine Tuesday", null, "Fine Tuesday"],
    ["The", null, "The"],
    ["Ada Quill", true, "Quill Ada"],
    ["Ada Quill (2)", true, "Quill Ada"],
    ["Royal Marsh", false, "Royal Marsh"],
    ["Ada Quill And The Ferns", false, "Quill Ada"],
    ["Marsh & The Ferns", false, "Marsh & The Ferns"],
    ["Booker T. & The Ferns", false, "Booker T."],
    ["Nils van Ostrand", true, "van Ostrand Nils"],
    ["Van Ostrand", true, "Ostrand Van"],
    ["Ed Quill Jr.", true, "Quill Ed Jr."],
    ["Ed Quill, Jr.", true, "Quill Ed Jr."],
    ["DJ Lantern", true, "DJ Lantern"],
    ["Quill", true, "Quill"],
    ["King Marsh And The Fern Wizard", false, "King Marsh"],
    ["My Day With The Quills", false, "My Day With The Quills"],
    ["Quill, The Maker", true, "Quill, The Maker"],
  ])("files %s (person: %s) under %s", (name, person, filed) => expect(filedAs(name, person)).toBe(filed));

  it("sorts by that, then title, with accents and Cyrillic among the letters and the rest last", () => {
    const { records } = build([row("99 Ferns", "Z"), row("Ada Quill", "Two", { person: true }), row("Квартал", "Салют"), row("The Quill", "B"), row("Ada Quill", "One", { person: true }), row("Écrin", "E"), row("Øya", "O"), row("Їжак", "I"), row("灯", "X")]);
    expect(records.map((r) => `${r.letter} ${r.title}`)).toEqual(["E E", "I I", "K Салют", "O O", "Q B", "Q One", "Q Two", "# Z", "# X"]);
  });
});

describe("what the TV's search goes by", () => {
  it("sends a record's songs, and the act's other names", () => {
    const find = (artist: string, title: string, songs: string[] = []) => {
      const { songs: s, also } = build([row(artist, title, { songs })]).records[0];
      return { songs: s, also };
    };
    expect(find("Paper Lanterns", "Harbor", ["Lights", "Boats"])).toEqual({ songs: ["Lights", "Boats"], also: undefined });
    expect(find("The Beat (2)", "One").also).toEqual(["englishbeat"]);
    expect(find("Yaz", "One").also).toEqual(["yazoo"]);
    expect(find("Квартал", "Салют").also).toEqual(["kvartal", "salyut"]);
  });
});

describe("the shows", () => {
  it("lists them newest first, with who was there when it wasn't both", () => {
    expect(build([row("Paper Lanterns", "Harbor")]).records[0].live).toEqual({
      headline: "We've seen them twice",
      nights: [{ dateLabel: "May 24, 2023", text: "The Orchard, Los Angeles" }, { dateLabel: "Sep 20, 2003", text: "Harbor Pavilion, San Bernardino" }],
      moreNights: 0,
    });
    expect(build([row("Tin Harvest", "Rows")]).records[0].live?.nights[0].text).toBe("The Orchard, Los Angeles · opening");
    expect(build([row("Ada Quill", "Ink")]).records[0].live?.headline).toBe("One of us has seen them once");
  });

  it("says never only when it knows", () => {
    expect(build([row("Nobody Yet", "N")]).records[0].live?.headline).toBe("Never seen them live. Yet.");
    expect(build([row("Glass Harbor", "G")]).records[0].live?.headline).toBe("Never seen them live. Seeing them June 23.");
    expect(build([row("Various", "V")]).records[0].live).toBeUndefined();
    expect(build([row("Nobody Yet", "N")], null).records[0].live).toBeUndefined();
    const unclear = showsByAct(manifestFor([], { ambiguous: [actKey("Nobody Yet")] }), concerts);
    expect(build([row("Nobody Yet", "N")], unclear).records[0].live).toBeUndefined();
  });

  it("finds an act whose name on the sleeve is in Cyrillic, and never says never of one it can't find", () => {
    const s = showsByAct(manifestFor(["Bumaga"]), [{ date: "2023-05-24", headliner: "Bumaga", venue: "The Orchard", city: "Los Angeles", attendedBy: "both" }]);
    expect(build([row("Бумага", "Салют")], s).records[0].live?.headline).toBe("We've seen them once");
    expect(build([row("Бумага (2)", "Салют")], s).records[0].live?.headline).toBe("We've seen them once");
    expect(build([row("Лодка", "L")], s).records[0].live).toBeUndefined();
    expect(build([row("灯", "X")], s).records[0].live).toBeUndefined();
    expect(build([row("Лодка (RUS)", "L")], s).records[0].live).toBeUndefined();
  });

  it("links a record to an act the archive has under another name, but not to its namesake", () => {
    const at = (date: string, headliner: string): ConcertRow => ({ date, headliner, venue: "The Orchard", attendedBy: "both" });
    const s = showsByAct(manifestFor(["Yaz", "OMD", "The English Beat", "Adam Ant"]), [at("2020-01-04", "Adam Ant"), at("2020-01-01", "Yaz"), at("2020-01-02", "OMD"), at("2020-01-03", "The English Beat")]);
    const live = (artist: string) => build([row(artist, "T")], s).records[0].live;
    expect(live("Yazoo")?.nights[0].dateLabel).toBe("Jan 1, 2020");
    expect(live("Orchestral Manoeuvres In The Dark")?.nights[0].dateLabel).toBe("Jan 2, 2020");
    expect(live("The Beat (2)")?.nights[0].dateLabel).toBe("Jan 3, 2020");
    for (const name of ["Adam And The Ants", "Adam & The Ants", "Adam Ant"]) expect(live(name)?.nights[0].dateLabel, name).toBe("Jan 4, 2020");
    expect(live("The Beat")).toBeUndefined();
    expect(live("The Beat (3)")).toBeUndefined();
  });

  it("trusts only an archive built with the same rules", () => {
    expect(showsByAct(manifestFor([], { rules: "other" }), concerts)).toBeNull();
    expect(showsByAct(null, concerts)).toBeNull();
    expect(showsByAct(manifestFor([]), undefined)).toBeNull();
  });
});

describe("what to play", () => {
  it("gives a reason the data can back", () => {
    expect(reason(row("The Paper Lanterns", "A"))).toBe("Seen on this day in 2023");
    expect(reason(row("Glass Harbor", "A"))).toBe("Seeing them June 23");
    expect(reason(row("Nobody Yet", "A"))).toBe("No plays logged yet");
    expect(reason(row("Nobody Yet", "A", { played: "2027-05-10" }))).toBe("Not played since May 10");
    expect(reason(row("Nobody Yet", "A", { played: "2026-01-10" }))).toBe("Not played since January 10, 2026");
  });

  it("suggests nothing played this week, and says nothing of plays it can't be sure of", () => {
    expect(reason(row("The Paper Lanterns", "A", { played: "2027-05-20" }))).toBe("");
    expect(reason(row("Nobody Yet", "A", { unsure: true }))).toBe("");
    expect(reason(row("Nobody Yet", "A"), shows, false)).toBe("");
  });

  it("still offers three when there's nothing to say of any", () => {
    const { picks } = build(Array.from({ length: 5 }, (_, i) => row(`Act ${i}`, "A", { played: "2027-05-22" })));
    expect(picks.map((p) => p.reason)).toEqual(["", "", ""]);
    expect(new Set(picks.map((p) => p.id)).size).toBe(3);
    // One that wasn't played this week comes before any that was.
    const rested = row("Act 9", "B", { unsure: true });
    expect(build([row("Act 8", "A", { played: "2027-05-22" }), rested]).picks).toEqual([{ id: rested.id, reason: "" }]);
  });

  it("puts three different reasons together, by three acts, and repeats no record", () => {
    const rows = [
      ...["A", "B", "C"].map((t) => row("The Paper Lanterns", t)),
      ...["D", "E"].map((t) => row("Glass Harbor", t)),
      row("Fern", "F", { played: "2027-01-01" }),
      ...Array.from({ length: 40 }, (_, i) => row(`Act ${String.fromCharCode(97 + (i % 26))}${i}`, `T${i}`)),
    ];
    const { picks } = build(rows);
    expect(picks).toHaveLength(30);
    expect(new Set(picks.map((p) => p.id)).size).toBe(30);
    expect(picks.slice(0, 3).map((p) => p.reason)).toEqual(["Seen on this day in 2023", "Seeing them June 23", "Not played since January 1"]);
    // The day is marked once for each act, not once for each of its records.
    expect(picks.filter((p) => p.reason.startsWith("Seen on this day"))).toHaveLength(1);
    expect(picks.slice(3, 6).map((p) => p.reason)).toContain("We've seen them twice");
  });

  it("fills a small shelf's one screen as far as it can", () => {
    expect(build([row("The Paper Lanterns", "A"), row("The Paper Lanterns", "B")]).picks).toHaveLength(2);
    expect(build([]).picks).toEqual([]);
  });
});

describe("from the shelf's tables", () => {
  const NOW = Date.parse("2027-05-24T20:00:00.000Z");
  const item = (id: number, artistId: number, more: Partial<ListedRecord> = {}): ListedRecord => ({
    id, master: null, title: `R${id}`, artists: [`Act ${id}`], year: 1984, artistId, cover: `https://i.example/${id}.jpg`, ...more,
  });

  it("joins pressings, covers, people and plays, and drops a cover too old to show", () => {
    const sql = fakeSql();
    sql.exec(SCHEMA);
    sql.exec(SHELF_SCHEMA);
    putList(sql, [item(1, 7, { master: 50 }), item(2, 7, { master: 50, artists: ["Act 1"] }), item(3, 8), item(4, 9)], new Date(NOW).toISOString());
    expect(shelfRows(sql, NOW)).toMatchObject({ settled: false, rows: [{ id: 1 }, { id: 3 }, { id: 4 }] });

    putTracks(sql, [1, 2, 3, 4].map((id) => ({ id, tracks: [{ position: "A1", title: `Song ${id === 2 ? 1 : id}`, artists: [] }] })));
    sql.exec("INSERT INTO sessions (started_at, local_date, local_time) VALUES ('2027-05-01T20:00:00.000Z', '2027-05-01', '13:00')");
    for (const [act, title] of [["Act 1", "Song 1"], ["Act 4", "Something Else"]]) {
      sql.exec(
        `INSERT INTO plays (session_id, started_at, local_date, local_time, artist, title, shazam_artist, shazam_title, screen, nights, act_key, song_key)
         VALUES (1, '2027-05-01T20:00:00.000Z', '2027-05-01', '13:00', ?, ?, ?, ?, 'none', 0, 'k', 'k')`,
        act, title, act, title,
      );
    }
    rematch(sql);

    expect(missingArtists(sql, 10)).toEqual([7, 8, 9]);
    putArtists(sql, [{ id: 7, person: true }, { id: 8, person: false }, { id: 9, person: null }]);
    expect(missingArtists(sql, 10)).toEqual([9]);
    for (let i = 0; i < 4; i++) putArtists(sql, [{ id: 9, person: null }]);
    expect(missingArtists(sql, 10)).toEqual([]);

    const { rows, settled } = shelfRows(sql, NOW);
    expect(settled).toBe(true);
    expect(rows).toEqual([
      { id: 1, title: "R1", artists: ["Act 1"], person: true, year: 1984, cover: "https://i.example/1.jpg", played: "2027-05-01", unsure: false, songs: ["Song 1"] },
      expect.objectContaining({ id: 3, person: false, played: null, unsure: false }),
      expect.objectContaining({ id: 4, person: null, unsure: true }),
    ]);
    expect(shelfRows(sql, NOW + COVER_SEND_MS).rows[0].cover).toBeNull();

    // He swaps his copy for another pressing: the album was still played. The artist Discogs couldn't
    // speak for is asked about again.
    putList(sql, [item(5, 7, { master: 50, artists: ["Act 1"] }), item(3, 8), item(4, 9)], new Date(NOW).toISOString());
    putTracks(sql, [{ id: 5, tracks: [{ position: "A1", title: "Song 1", artists: [] }] }]);
    rematch(sql);
    expect(shelfRows(sql, NOW).rows.find((r) => r.id === 5)?.played).toBe("2027-05-01");
    expect(missingArtists(sql, 10)).toEqual([9]);
    // Each cover goes by when it was read itself.
    putSleeve(sql, item(3, 8), new Date(NOW - COVER_SEND_MS).toISOString());
    expect(shelfRows(sql, NOW).rows.map((r) => r.cover === null)).toEqual([true, false, false]);
  });
});

describe("now-spinning-records.json", () => {
  it("matches what the library produces", () => {
    nextId = 1;
    const acts: [string, boolean, ...string[]][] = [
      ["Amber Avenue", false, "Second Story", "Slow Traffic"], ["Ash & Ember", false, "Kindling"], ["The Atlas Room", false, "Meridian"],
      ["Bright Weather", false, "Barometer"], ["Clara Bellweather", true, "Small Hours"], ["Broken Compass Club", false, "True North", "Lost on Purpose"],
      ["Cellar Door", false, "Candlepower"], ["Cobalt Radio", false, "Night Signals"], ["Copper Kettle", false, "Boil"], ["Dial Tone", false, "Hold Please"],
      ["Dove Street", false, "Corner Shop", "Last Bus Home"], ["Tomas Dray", true, "Handwriting"], ["Electric Orchard", false, "Windfall"], ["Fern", false, "Undergrowth"],
      ["Flat Iron Kids", false, "Steam"], ["Glass Harbor", false, "Breakwater", "Low Tide"], ["The Glad Hands", false, "Applause"], ["Hollow Crown", false, "Pretenders"],
      ["Idle Hours", false, "Matinee"], ["Ivory Coastline", false, "Salt"], ["Juniper Lane", false, "Evergreen"], ["Kite Season", false, "String Theory"],
      ["The Lamplighters", false, "Wick", "Gaslight Serenade"], ["Loose Change", false, "Heads"], ["Mercury Falls", false, "Below Zero"], ["Moth & Rust", false, "Attic"],
      ["Neon Parish", false, "Vespers"], ["Night Bus", false, "Upper Deck"], ["Northern Post", false, "Салют"], ["Open Window", false, "Draft"],
      ["The Paper Lanterns", false, "Harbor Lights", "Night Boats", "Weathervane"], ["Pocket Atlas", false, "Fold Here"], ["Ada Quill", true, "Ink", "Marginalia"],
      ["Red Telephone", false, "Wrong Number"], ["The Rosewood Four", false, "Close Harmony"], ["Saint Cloud", false, "Overcast"], ["Silver Thaw", false, "Icicles"],
      ["Slow Elevator", false, "Mezzanine"], ["Static Bloom", false, "White Noise"], ["Tin Harvest", false, "Rows"], ["Tall Order", false, "Short Stack"],
      ["Umbrella Weather", false, "Puddles"], ["Velvet Turnstile", false, "Exact Change"], ["Violet Hour", false, "Dusk"], ["Winter Garden", false, "Glasshouse"],
      ["Wild Post", false, "Undeliverable"], ["Yellow Umbrella", false, "Drizzle"], ["Zephyr", false, "Tailwind"], ["99 Steps", false, "Landing"],
    ];
    const songs: Record<string, string[]> = {
      "Night Boats": ["Harbor", "Don't Wait Up", "The Long Way Round"],
      "Night Signals": ["Harbor Road", "Static"],
    };
    const rows = acts.flatMap(([artist, person, ...titles]) =>
      titles.map((title) => row(artist, title, { person, year: 1978 + (nextId % 15), played: artist === "Fern" ? "2027-04-02" : null, songs: songs[title] ?? [] })),
    );
    const library = buildLibrary({ rows, settled: true }, shows, { today: TODAY, random: () => 0.5 });
    const doc = {
      _comment:
        "An example of GET /api/now-spinning/library, on invented records. Produced by workers/now-spinning/src/library.test.ts; regenerate with UPDATE_FIXTURES=1. The tvOS app's previews and UI tests load it.",
      ...library,
    };
    if (process.env.UPDATE_FIXTURES) writeFileSync(FILE, JSON.stringify(doc, null, 1) + "\n");
    expect(JSON.parse(readFileSync(FILE, "utf-8"))).toEqual(doc);
  });
});
