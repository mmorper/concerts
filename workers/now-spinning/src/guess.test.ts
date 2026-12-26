import { describe, expect, it } from "vitest";
import { coverOf, guess, isColored, type Song } from "./guess.js";
import { songKeys } from "./shelf.js";

const song = (title: string): Song => ({ title, keys: songKeys(title) });
const tracks = (titles: string[]) => titles.map((title) => ({ type_: "track", position: "", title }));

interface Fake {
  master?: number;
  title: string;
  act?: string;
  tracks: string[];
  year?: number;
  format?: string[];
  versions?: { id: number; year: string; have: number; color?: string }[];
}

/** An invented Discogs: a search finds a record by any song on it, or by its act. */
function discogs(records: Fake[], perSearch = 100) {
  const asked: string[] = [];
  const act = (r: Fake) => r.act ?? "The Paper Lanterns";
  const get = async (path: string): Promise<Record<string, unknown>> => {
    asked.push(path);
    const url = new URL(path, "https://x");
    if (url.pathname === "/database/search") {
      const track = url.searchParams.get("track");
      const by = url.searchParams.get("artist") ?? url.searchParams.get("q");
      return {
        results: records
          .filter((r) => act(r).includes(by!) && (!track || r.tracks.includes(track)))
          .flatMap((r) => (r.versions ?? []).map((v) => ({ id: v.id, master_id: r.master ?? 0, title: `${act(r)} - ${r.title}`, format: r.format ?? ["Vinyl", "LP", "Album"], community: { have: v.have } })))
          .sort((a, b) => (url.searchParams.get("sort") === "have" ? b.community.have - a.community.have : 0))
          .slice(0, perSearch),
      };
    }
    const [, kind, id, sub] = url.pathname.split("/");
    const r = records.find((x) => (kind === "masters" ? x.master === Number(id) : x.versions?.some((v) => v.id === Number(id))))!;
    if (sub === "versions") {
      return { pagination: { pages: 1 }, versions: (r.versions ?? []).map((v) => ({ id: v.id, released: v.year, stats: { community: { in_collection: v.have } } })) };
    }
    const v = r.versions?.find((x) => x.id === Number(id));
    return { title: r.title, artists: act(r).split(" = ").slice(0, 1).map((name) => ({ name })), year: r.year ?? 0, tracklist: tracks(r.tracks), images: [{ type: "primary", uri: "https://i/x.jpg" }], formats: [{ name: "Vinyl", text: v?.color ?? "" }] };
  };
  return { get, asked };
}

const LP = ["Harbor", "Lamplight", "Tin Roof", "Low Tide", "Ferry", "North"];
const album: Fake = { master: 1, title: "Night Boats", year: 1984, tracks: LP, versions: [{ id: 11, year: "1984", have: 500 }, { id: 12, year: "2016", have: 900 }] };
const hits: Fake = { master: 2, title: "Best Of", year: 1995, format: ["Vinyl", "Compilation"], tracks: ["Harbor", "Ferry", "Snow", "Glass"], versions: [{ id: 21, year: "1995", have: 4000 }] };

describe("guess", () => {
  it("picks the record that holds the most of the songs, with the version most people own", async () => {
    const g = await guess(discogs([hits, album]).get, "The Paper Lanterns", LP.slice(0, 5).map(song));
    expect(g?.choices.map((c) => [c.title, c.release, c.note])).toEqual([["Night Boats", 12, "Album, 1984"], ["Best Of", 21, "Compilation, 1995"]]);
    expect(g?.choices[0]).toMatchObject({ artist: "The Paper Lanterns", cover: "https://i/x.jpg", master: 1 });
    expect(g?.choices[0].keys).toContain("north");
  });

  it("tells two records with the same songs apart by their order", async () => {
    const songs = LP.slice(0, 5);
    const shuffled: Fake = { master: 8, title: "Shuffled", tracks: ["Ferry", "Harbor", "Low Tide", "Lamplight", "Tin Roof", "North"], versions: [{ id: 81, year: "1990", have: 900 }] };
    const g = await guess(discogs([shuffled, album]).get, "The Paper Lanterns", songs.map(song));
    expect(g?.choices.map((c) => c.title)).toEqual(["Night Boats", "Shuffled"]);
  });

  it("finds an album behind more singles than a search returns", async () => {
    const singles: Fake[] = Array.from({ length: 12 }, (_, i) => ({ master: 100 + i, title: `Single ${i}`, format: ["Vinyl", '7"', "Single"], tracks: [LP[i % 6]], versions: [{ id: 1000 + i, year: "1984", have: 99 }] }));
    const few = discogs([...singles, album], 2);
    expect((await guess(few.get, "The Paper Lanterns", LP.map(song)))?.choices[0].title).toBe("Night Boats");
  });

  it("finds an EP or a 12-inch single by an act with many albums, its first song misheard", async () => {
    const albums: Fake[] = Array.from({ length: 9 }, (_, i) => ({ master: 200 + i, title: `Album ${i}`, tracks: ["Snow"], versions: [{ id: 2000 + i, year: "1984", have: 9999 }] }));
    for (const format of [["Vinyl", "EP"], ["Vinyl", '12"', "Single"]])
      expect((await guess(discogs([...albums, { ...album, format }]).get, "The Paper Lanterns", ["Garbled", ...LP.slice(0, 4)].map(song)))?.choices[0].title).toBe("Night Boats");
  });

  it("goes by the new songs alone when there are enough, unless one of his own holds half of it all", async () => {
    const songs = [...["Snow", "Glass", "Frost"].map((t) => ({ ...song(t), stray: true })), ...LP.slice(0, 4).map(song)];
    expect((await guess(discogs([album]).get, "The Paper Lanterns", songs))?.choices[0].title).toBe("Night Boats");
    const his: Fake = { master: 9, title: "His", tracks: ["Snow", "Glass", "Frost", "Harbor"], versions: [{ id: 91, year: "1984", have: 90000 }] };
    expect(await guess(discogs([album, his]).get, "The Paper Lanterns", songs, [9])).toBeNull();
  });

  it("gives strays only to a record that holds nearly everything", async () => {
    const songs = LP.slice(0, 5).map((t, i) => ({ ...song(t), stray: i > 1 }));
    const some: Fake = { ...album, tracks: LP.slice(0, 3) };
    expect(await guess(discogs([some]).get, "The Paper Lanterns", songs)).toBeNull();
    expect((await guess(discogs([album, some]).get, "The Paper Lanterns", songs))?.choices[0].title).toBe("Night Boats");
  });

  it("asks how old the copy is when both originals and reissues are out there", async () => {
    const g = await guess(discogs([album]).get, "The Paper Lanterns", LP.map(song));
    expect(g?.question?.text).toBe("How old is your copy?");
    expect(g?.question?.options.map((o) => [o.label, o.release])).toEqual([["From the 1980s", 11], ["A newer reissue", 12], ["Not sure", 12]]);
  });

  it("asks for the colour when age doesn't tell them apart, and nothing when neither does", async () => {
    const one = { ...album, versions: [{ id: 11, year: "1984", have: 9 }, { id: 12, year: "1985", have: 5, color: "Translucent Blue" }] };
    const g = await guess(discogs([one]).get, "The Paper Lanterns", LP.map(song));
    expect(g?.question?.options.map((o) => o.release)).toEqual([11, 12, 11]);
    const same = { ...album, versions: [{ id: 11, year: "1984", have: 9 }, { id: 12, year: "1985", have: 5 }] };
    expect((await guess(discogs([same]).get, "The Paper Lanterns", LP.map(song)))?.question).toBeNull();
  });

  it("prefers the famous record when a rare one holds only one song more", async () => {
    const common = { ...album, tracks: LP.slice(1), versions: [{ id: 11, year: "1984", have: 90000 }] };
    const box = { master: 3, title: "Everything, Boxed", tracks: [...LP, ...Array.from({ length: 60 }, (_, i) => `Outtake ${i}`)], versions: [{ id: 31, year: "2014", have: 300 }] };
    const g = await guess(discogs([box, common]).get, "The Paper Lanterns", LP.map(song));
    expect(g?.choices.map((c) => c.title)).toEqual(["Night Boats", "Everything, Boxed"]);
  });

  it("says nothing when too few songs fit, when it's a record he owns, or when he has said it isn't that", async () => {
    const d = discogs([album]);
    expect(await guess(d.get, "The Paper Lanterns", [song("Harbor"), song("Ferry")])).toBeNull();
    expect(await guess(d.get, "The Paper Lanterns", [...LP.slice(0, 3), "A", "B", "C", "D"].map(song))).toBeNull();
    expect(await guess(d.get, "The Paper Lanterns", LP.map(song), [1])).toBeNull();
    expect(await guess(d.get, "The Paper Lanterns", LP.map(song), [], [1])).toBeNull();
    expect(await guess(discogs([]).get, "The Paper Lanterns", LP.map(song))).toBeNull();
  });

  it("offers a release Discogs hasn't grouped, and never a bootleg", async () => {
    const single = { ...album, master: undefined, versions: [{ id: 11, year: "1984", have: 9 }] };
    const g = await guess(discogs([single]).get, "The Paper Lanterns", LP.map(song));
    expect(g?.choices).toMatchObject([{ release: 11, master: null }]);
    expect(await guess(discogs([single]).get, "The Paper Lanterns", LP.map(song), [-11])).toBeNull();
    expect(await guess(discogs([{ ...album, format: ["Vinyl", "LP", "Unofficial Release"] }]).get, "The Paper Lanterns", LP.map(song))).toBeNull();
  });

  it("never mixes in another act's record of the same name", async () => {
    const mine: Fake = { title: "Live Tapes", tracks: LP, versions: [{ id: 11, year: "1984", have: 10 }] };
    const theirs: Fake = { title: "Live Tapes", act: "A Stranger, The Paper Lanterns Tribute", tracks: ["Harbor"], versions: [{ id: 99, year: "1984", have: 500 }] };
    const d = discogs([mine, theirs]);
    // The search finds both by a shared song.
    const get = (path: string) => d.get(path.replace(/artist=[^&]*/, "artist="));
    const g = await guess(get, "The Paper Lanterns", LP.map(song));
    expect(g?.choices.map((c) => c.release)).toEqual([11]);
    expect(await guess(d.get, "The Paper Lanterns", LP.map(song), [], [-11])).toBeNull();
  });

  it("tells acts of one name apart, and never merges compilations by various acts", async () => {
    for (const [mine, theirs] of [["The Paper Lanterns", "The Paper Lanterns (2)"], ["Various", "Various"]]) {
      const d = discogs([
        { title: "Live Tapes", act: mine, tracks: LP, versions: [{ id: 11, year: "1984", have: 10 }] },
        { title: "Live Tapes", act: theirs, tracks: ["Harbor"], versions: [{ id: 99, year: "1984", have: 500 }] },
      ]);
      const get = (path: string) => d.get(path.replace(/artist=[^&]*/, "artist="));
      expect((await guess(get, "The Paper Lanterns", LP.map(song)))?.choices[0]).toMatchObject({ release: 11, versions: [11] });
    }
  });

  it("names every ungrouped pressing of a record, so that none of them is offered after a no", async () => {
    const pressing = (id: number, have: number): Fake => ({ title: "Live Tapes", tracks: LP, versions: [{ id, year: "1984", have }] });
    const d = discogs([pressing(11, 10), pressing(12, 20)]);
    const g = await guess(d.get, "The Paper Lanterns", LP.map(song));
    expect(g?.choices.map((c) => c.versions)).toEqual([[12, 11]]);
    expect(await guess(d.get, "The Paper Lanterns", LP.map(song), [], [-12, -11])).toBeNull();
  });

  it("finds an act whose sleeve is in another script, and shows the name it was played under", async () => {
    const cyr: Fake = { master: 5, title: "Лодки = Lodki", act: "Бумага = The Paper Lanterns", year: 2018, tracks: ["Lodka", "Zima", "More"], versions: [{ id: 51, year: "2018", have: 9 }] };
    const g = await guess(discogs([cyr]).get, "The Paper Lanterns", ["Лодка", "Зима", "Море"].map(song));
    expect(g?.choices[0]).toMatchObject({ title: "Лодки", artist: "The Paper Lanterns", artists: ["Бумага"] });
  });

  it("asks Discogs for no more than one run can pace", async () => {
    const many = Array.from({ length: 30 }, (_, i): Fake => ({ master: i + 1, title: `Night Boats ${i}`, year: 1984, tracks: LP, versions: [{ id: 100 + i, year: "1984", have: i }] }));
    const d = discogs(many);
    await guess(d.get, "The Paper Lanterns", LP.map(song));
    expect(d.asked.length).toBeLessThanOrEqual(25);
  });
});

describe("reading a release", () => {
  it("tells colour from the format's own text", () => {
    expect(isColored({ formats: [{ name: "Vinyl", text: "Clear With Red Splatter", descriptions: ["LP"] }] })).toBe(true);
    expect(isColored({ formats: [{ name: "Vinyl", text: "180 Gram", descriptions: ["LP", "Album", "Reissue"] }] })).toBe(false);
    expect(isColored({})).toBe(false);
  });

  it("takes only an https cover", () => {
    expect(coverOf({ images: [{ type: "secondary", uri: "https://i/b.jpg" }, { type: "primary", uri: "https://i/a.jpg" }] })).toBe("https://i/a.jpg");
    expect(coverOf({ images: [{ type: "primary", uri: "http://i/a.jpg" }] })).toBeNull();
    expect(coverOf({})).toBeNull();
  });
});
