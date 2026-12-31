/**
 * The spec's fixture table, run against a small frozen index cut from the real archive
 * (test/fixtures/index/, see test-loader.ts). Exact expectations, so they live here and not
 * against live data, which moves.
 *
 * Spec: docs/specs/implemented/global-now-spinning/global-now-spinning-spec.md §Testing Strategy
 */
import { describe, expect, it } from "vitest";
import { describe as describeTrack, localDate, lookup } from "./identify.js";
import { nearKeys, rulesFingerprint, titleKeys } from "./match.js";
import { alteredLoader, fixtureLoader } from "./test-loader.js";
import type { ActFile, CoverRow, Who } from "./types.js";

const look = (artist: string, title: string, album?: string) => lookup({ artist, title, album }, fixtureLoader);

describe("the frozen fixture", () => {
  it("was built with the current matching rules (if not, regenerate it: see test-loader.ts)", async () => {
    const manifest = (await fixtureLoader("manifest.json")) as { rules: string };
    expect(manifest.rules).toBe(rulesFingerprint());
  });
});

describe("heard", () => {
  it("strips Shazam's version marker and counts every night", async () => {
    const r = await look("Depeche Mode", "Everything Counts (Remastered 2006)");
    expect(r).toMatchObject({ screen: "heard", title: "Everything Counts", count: { n: 5, times: true } });
    expect(r.headline).toBe("We've heard this one live 5 times.");
    // One night together, three his alone, one hers alone; no names are set here.
    expect(r.lines[0]).toBe("1 together, 4 just one of us.");
    expect(r.lines[1]).toBe("First in 1985 · most recent Mar 28, 2023");
    expect(r.album?.title).toBe("Construction Time Again");
    expect(r.nights).toHaveLength(4);
    expect(r.moreNights).toBe(1);
  });

  it("finds a song an opening act played", async () => {
    const r = await look("Blancmange", "Blind Vision - Single Version");
    expect(r).toMatchObject({ screen: "heard", title: "Blind Vision", count: { n: 1, times: true } });
    expect(r.headline).toBe("We heard this one live, once.");
    expect(r.nights[0].text).toMatch(/· opening$/);
  });

  it.each([
    ["Echo & the Bunnymen", "The Killing Moon"],
    ["Echo and the Bunnymen", "Lips Like Sugar"],
    ["Joan Jett & The Blackhearts", "I Love Rock 'N Roll"],
    ["Depeche Mode feat. X", "Enjoy the Silence"],
  ])("resolves %s to the act", async (artist, title) => {
    expect((await look(artist, title)).screen).toBe("heard");
  });

  it("merges every billing of one act (Brian Setzer has four)", async () => {
    const r = await look("Brian Setzer", "Rock This Town");
    expect(r).toMatchObject({ screen: "heard", count: { n: 3 } });
  });

  it("matches a medley only as a whole when the slash isn't spaced", async () => {
    for (const t of ["Smart Patrol / Mr. DNA", "Smart Patrol/Mr. DNA"]) {
      expect(await look("Devo", t)).toMatchObject({ screen: "heard", count: { n: 2 } });
    }
  });

  it("flags a night heard only inside a medley", async () => {
    const r = await look("Tears for Fears", "Head Over Heels");
    expect(r).toMatchObject({ screen: "heard", count: { n: 1 } });
    expect(r.nights[0].text).toContain("in a medley");
  });

  it("strips '(Live)'", async () => {
    expect(await look("Depeche Mode", "Enjoy the Silence (Live)")).toMatchObject({ screen: "heard", count: { n: 3 } });
  });

  it("keeps two 'with' songs apart (#689)", async () => {
    expect(await look("Billy Idol", "Dancing With Myself")).toMatchObject({ screen: "heard", count: { n: 1 } });
    expect((await look("Billy Idol", "Dancing With Tears in My Eyes")).screen).not.toBe("heard");
  });

  it("matches a title the setlist writes all in brackets", async () => {
    expect((await look("The Twilight Sad", "10 Good Reasons for Modern Drugs")).screen).toBe("heard");
    expect((await look("Foals", "Summer Sky")).screen).toBe("heard");
  });

  it("doesn't let '(Intro)' match a bracketed title", async () => {
    expect((await look("Foals", "(Intro)")).screen).not.toBe("heard");
  });
});

describe("seen-cover", () => {
  it("Wham!: heard from George Michael", async () => {
    const r = await look("Wham!", "I'm Your Man");
    expect(r).toMatchObject({ screen: "seen-cover", count: { n: 1, times: true } });
    // Both nights were the same one person's.
    expect(r.headline).toBe("One of us has seen Wham! once, and heard George Michael play this one.");
    expect(r.lines).toEqual(["Wham! didn't play it the night one of us saw them."]);
  });

  it("Oingo Boingo: heard from Danny Elfman, twice; mentions the missing setlist", async () => {
    const r = await look("Oingo Boingo", "Only a Lad");
    expect(r).toMatchObject({ screen: "seen-cover", count: { n: 2 } });
    expect(r.headline).toContain("Danny Elfman play this one 2 times");
    expect(r.lines[0]).toMatch(/no setlist/);
  });

  it("Run-D.M.C.: the act's unusual hyphen still resolves", async () => {
    expect((await look("Run-D.M.C.", "Jam-Master Jay")).screen).toBe("seen-cover");
  });
});

describe("seen", () => {
  it("says 'never heard' only when every night has a setlist", async () => {
    const r = await look("Depeche Mode", "Barrel of a Gun");
    expect(r).toMatchObject({ screen: "seen", count: { n: 5, times: true } });
    expect(r.headline).toBe("We've seen Depeche Mode 5 times, but never heard this one live.");
  });

  it("says 'maybe' when some nights have no setlist", async () => {
    const r = await look("Tears for Fears", "A Song Nobody Has Written");
    expect(r.screen).toBe("seen");
    expect(r.headline).not.toContain("never heard");
    expect(r.lines.some((l) => /no setlist/.test(l))).toBe(true);
  });

  it("says something close is on a setlist, never 'never heard'", async () => {
    const r = await look("Devo", "Mr. DNA");
    expect(r.screen).toBe("seen");
    expect(r.headline).not.toContain("never heard");
    expect(r.lines).toContain("Something close to it is on 2 of those setlists: “Smart Patrol/Mr. DNA”.");
  });

  it("never says 'never heard' for a title it couldn't compare", async () => {
    for (const title of ["!!!", ""]) {
      const r = await look("Depeche Mode", title);
      expect(r).toMatchObject({ screen: "seen", headline: "We've seen Depeche Mode 5 times.", lines: ["1 together, 4 just one of us."] });
    }
  });

  it("doesn't count a part under four letters as close", async () => {
    expect((await look("The Twilight Sad", "Let")).headline).toContain("never heard");
  });

  it("passes Shazam's album through when the archive has none", async () => {
    const r = await look("Depeche Mode", "Barrel of a Gun", "Ultra");
    expect(r.album).toEqual({ title: "Ultra" });
  });
});

describe("never seen the act", () => {
  it("cover-of-this: Bowie, via Heaven 17 and Nile Rodgers", async () => {
    const r = await look("David Bowie", "Let's Dance - 2018 Remaster");
    expect(r).toMatchObject({ screen: "cover-of-this", title: "Let's Dance", count: { n: 2 } });
    expect(r.headline).toBe("We've never seen David Bowie. But we've heard this one live, played by Heaven 17 and Nile Rodgers.");
  });

  it("cover-of-this: shows 'Queen & David Bowie' whole", async () => {
    expect(await look("Queen & David Bowie", "Under Pressure")).toMatchObject({ screen: "cover-of-this", artist: "Queen & David Bowie" });
  });

  it("covers: shows 'Kool & the Gang' whole", async () => {
    const r = await look("Kool & the Gang", "Celebration");
    expect(r).toMatchObject({ screen: "covers", artist: "Kool & the Gang", count: { n: 1, times: false } });
  });

  it("covers: the Rolling Stones", async () => {
    expect((await look("The Rolling Stones", "Paint It Black")).screen).toBe("covers");
  });

  it("none: Fleetwood Mac, with Shazam's album", async () => {
    const r = await look("Fleetwood Mac", "Dreams", "Rumours");
    expect(r).toMatchObject({ screen: "none", headline: "Never seen them live. Yet.", album: { title: "Rumours" } });
    expect(r.count).toBeUndefined();
  });

  it("keeps a real parenthetical in the displayed title", async () => {
    expect((await look("Blue Öyster Cult", "(Don't Fear) The Reaper")).title).toBe("(Don't Fear) The Reaper");
  });
});

describe("never a false 'none'", () => {
  const input = { artist: "Depeche Mode", title: "Enjoy the Silence" };

  it.each([
    ["the manifest is missing", alteredLoader({ "manifest.json": () => null })],
    ["the manifest isn't the index (the site's HTML)", alteredLoader({ "manifest.json": () => "<!DOCTYPE html>" })],
    ["the version is unknown", alteredLoader({ "manifest.json": (m) => ({ ...m, v: 2 }) })],
    ["the rules fingerprint differs", alteredLoader({ "manifest.json": (m) => ({ ...m, rules: "00000000" }) })],
    ["a listed act file won't load", alteredLoader({ "acts/depeche-mode.json": () => null })],
    ["a listed covers file won't load", alteredLoader({ "covers/depechemode.json": () => null })],
    ["the manifest's acts aren't an object", alteredLoader({ "manifest.json": (m) => ({ ...m, acts: null }) })],
    ["the manifest has no ambiguous list", alteredLoader({ "manifest.json": ({ ambiguous: _a, ...m }) => m })],
  ])("answers unknown when %s", async (_why, loader) => {
    const r = await lookup(input, loader);
    expect(r.screen).toBe("unknown");
    expect(r.headline).toBe("The archive isn't answering right now.");
    expect(r.nights).toEqual([]);
  });

  // "The The" folds to no key at all, so the act can't be found: that's unknown, not "none".
  it.each(["The The", "!!!", "", "   "])("answers unknown for an artist with no key: %j", async (artist) => {
    const r = await look(artist, "This Is the Day");
    expect(r.screen).toBe("unknown");
    expect(r.headline).toBe("Can't match this artist to the archive.");
  });

  it("answers unknown when the act's key is ambiguous", async () => {
    const r = await lookup(input, alteredLoader({ "manifest.json": (m) => ({ ...m, ambiguous: ["depechemode"] }) }));
    expect(r.screen).toBe("unknown");
    expect(r.headline).toBe("Can't match this artist to the archive.");
    expect(r.nights).toEqual([]);
  });

  it("finds an act by its name in Cyrillic, and shows the archive's spelling", async () => {
    const inCyrillic = await look("Дево", "Whip It");
    expect(inCyrillic).toEqual(await look("Devo", "Whip It"));
    expect(inCyrillic.artist).toBe("Devo");
    expect(inCyrillic.nights.length).toBeGreaterThan(0);
    expect(await look("Дево feat. Лодка", "Whip It")).toEqual(inCyrillic);
  });

  // It may be filed under another spelling, so "never seen them" would be a guess.
  it.each(["Бумажные Фонари", "紙灯籠", "Лодка (RUS)", "Лодка 2000", "紙灯籠 (Japan)"])("never says never of a name in another script that it can't find: %s", async (artist) => {
    const r = await look(artist, "Гавань");
    expect(r.screen).toBe("unknown");
    expect(r.headline).toBe("Can't match this artist to the archive.");
  });
});

describe("photos", () => {
  it("are absolute, newest night first, and every caption names its night", async () => {
    const r = await look("Brian Setzer", "Rock This Town");
    expect(r.photos.length).toBeGreaterThan(0);
    for (const p of r.photos) {
      expect(p.url).toMatch(/^https:\/\/concerts\.morperhaus\.org\//);
      expect(p.caption).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4} · /);
    }
    expect(r.photos.length).toBeLessThanOrEqual(24);
  });

  it("never repeat a photo when one night supplies several covered songs", async () => {
    // Nile Rodgers played two Bowie songs on 2026-07-31; each cover row carries that night's
    // photos. Before the fix the strip showed them twice (A B C A B), as it did for
    // Alison Moyet's four Yazoo songs at the Hollywood Bowl.
    const r = await look("David Bowie", "Ashes to Ashes");
    expect(r.screen).toBe("covers");
    const urls = r.photos.map((p) => p.url);
    expect(urls.length).toBeGreaterThan(3);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("say who is in them, where, and where this song came in the set", async () => {
    // Oingo Boingo's song, in Danny Elfman's hands: the photos are of Danny Elfman.
    const cover = await look("Oingo Boingo", "Only a Lad");
    expect(cover.photos.length).toBeGreaterThan(5);
    for (const p of cover.photos) {
      expect(p.artist).toBe("Danny Elfman");
      expect(p.city).toMatch(p.caption.includes("Hollywood Bowl") ? /^Hollywood$/ : /^Silver Spring$/);
      expect(p.song).toMatch(/^Song \d+ of \d+ that night$/);
    }
    // One act under several names: each night has the name it was billed as.
    const own = await look("Brian Setzer", "Rock This Town");
    expect(new Set(own.photos.map((p) => p.artist)).size).toBeGreaterThan(1);
  });

  it("claim no place in the set for a song that wasn't played that night", async () => {
    for (const [artist, title] of [["Depeche Mode", "Barrel of a Gun"], ["David Bowie", "Ashes to Ashes"]]) {
      const r = await look(artist, title);
      expect(r.photos.length).toBeGreaterThan(0);
      for (const p of r.photos) expect(p.song).toBeUndefined();
    }
  });

  it("still come from an index built before places in the set", async () => {
    const loader = alteredLoader({
      "acts/brian-setzer.json": (a) => ({ ...a, songs: a.songs.map(({ at: _, ...s }: { at?: unknown }) => s) }),
    });
    const r = await lookup({ artist: "Brian Setzer", title: "Rock This Town" }, loader);
    expect(r.photos.length).toBeGreaterThan(0);
    for (const p of r.photos) expect(p.song).toBeUndefined();
  });

  it("stop at 24, keeping the newest", () => {
    const act = actWith(["both", "both"]);
    act.nights.forEach((n, i) => (n.photos = Array.from({ length: 20 }, (_, j) => ({ u: `/${i}-${j}.jpg`, fx: 0.5, fy: 0.5 }))));
    const r = describeTrack({ artist: "The Band", title: "The Song" }, act, [], { today: TODAY });
    expect(r.photos).toHaveLength(24);
    expect(r.photos.filter((p) => p.url.includes("/1-"))).toHaveLength(20);
  });

  it("carry the index's 4:5 thumbnail box as `thumb`", async () => {
    const r = await look("Brian Setzer", "Rock This Town");
    for (const p of r.photos) {
      expect(p.thumb, p.url).toBeDefined();
      const { x, y, w, h } = p.thumb!;
      expect(x + w).toBeLessThanOrEqual(1.001);
      expect(y + h).toBeLessThanOrEqual(1.001);
    }
  });

  it.each([
    ["missing", undefined],
    ["the wrong length", [0, 0, 1]],
    ["not numbers", ["0", 0, 1, 1]],
    ["past the image's edge", [0.5, 0, 0.6, 1]],
    ["empty", [0, 0, 0, 1]],
  ])("leave out a thumbnail box that is %s, and keep the photo", async (_, t) => {
    const loader = alteredLoader({
      "acts/brian-setzer.json": (a) => ({
        ...a,
        nights: a.nights.map((n: { photos: { t?: unknown }[] }) => ({ ...n, photos: n.photos.map((p) => ({ ...p, t })) })),
      }),
    });
    const r = await lookup({ artist: "Brian Setzer", title: "Rock This Town" }, loader);
    expect(r.photos.length).toBeGreaterThan(0);
    for (const p of r.photos) expect(p.thumb).toBeUndefined();
  });
});

// ── Who was there ──────────────────────────────────────────────────────────────
// Synthetic acts, so every mix of attendance is covered. "Him" and "Her" stand in for the two
// display names, which are Worker secrets and never in the repo.

const NAMES = { me: "Him", wife: "Her" };
const TODAY = "2026-12-05";

function actWith(whos: (Who | undefined)[], dates?: string[]): ActFile {
  const nights = whos.map((who, i) => ({
    d: dates?.[i] ?? `${2000 + i}-06-01`,
    ...(who ? { who } : {}),
    billing: "the-band",
    venue: `Hall ${i + 1}`,
    city: "Townsville",
    role: "h" as const,
    setlist: true,
    photos: [],
  }));
  return {
    slug: "the-band",
    name: "The Band",
    names: ["The Band"],
    nights,
    songs: [{ n: "The Song", k: ["the song"], nk: ["thesong"], on: nights.map((_, i) => i), album: null }],
  };
}
const heardBy = (whos: (Who | undefined)[], names = {}, dates?: string[]) =>
  describeTrack({ artist: "The Band", title: "The Song" }, actWith(whos, dates), [], { names, today: TODAY });
const seenBy = (whos: (Who | undefined)[], names = {}) =>
  describeTrack({ artist: "The Band", title: "Another Song" }, actWith(whos), [], { names, today: TODAY });
const coverRow = (who: Who | undefined, d: string): CoverRow => ({
  n: "The Song", ...(who ? { who } : {}), k: ["the song"], by: "Someone Else", bySlug: "someone-else", d, venue: "Club", city: "Townsville", photos: [],
});

describe("a remix or reissue of a setlist song", () => {
  it("counts as heard, not 'something close'", () => {
    const act = actWith(["both"]);
    act.songs = [{ n: "Sub-Culture", k: ["sub culture"], nk: ["subculture"], on: [0], album: null }];
    const r = describeTrack(
      { artist: "The Band", title: "Sub-culture (John Robie Remix) [Substance Edit] [2023 Digital Master]" },
      act, [], { today: TODAY },
    );
    expect(r).toMatchObject({ screen: "heard", title: "Sub-Culture", count: { n: 1, times: true } });
    expect(r.lines.some((l) => l.startsWith("Something close"))).toBe(false);
  });
});

describe("who was there: heard", () => {
  it("says 'we' and nothing more when every night was both of them", () => {
    expect(heardBy(["both", "both", "both"], NAMES)).toMatchObject({
      headline: "We've heard this one live 3 times.",
      lines: ["First in 2000 · most recent Jun 1, 2002"],
    });
    expect(heardBy(["both"], NAMES)).toMatchObject({ headline: "We heard this one live, once.", lines: [] });
  });

  it("counts every night and says which were only one of them", () => {
    const r = heardBy(["both", "wife", "both", "me", "both"], NAMES);
    expect(r.count).toEqual({ n: 5, times: true });
    expect(r.headline).toBe("We've heard this one live 5 times.");
    expect(r.lines[0]).toBe("3 together, 1 just Him, 1 just Her.");
    // Newest first, four at most. A solo night's tag takes the city's place.
    expect(r.nights.map((n) => n.text)).toEqual(["Hall 5, Townsville", "Hall 4 · just Him", "Hall 3, Townsville", "Hall 2 · just Her"]);
  });

  it("never says 'we' for a song only one of them heard", () => {
    expect(heardBy(["me", "me"], NAMES).headline).toBe("Him has heard this one live 2 times.");
    expect(heardBy(["wife"], NAMES).headline).toBe("Her heard this one live, once.");
    for (const r of [heardBy(["me", "me"], NAMES), heardBy(["wife"], NAMES)]) {
      expect(r.lines.join(" ")).not.toMatch(/together|just/);
      expect(r.nights.map((n) => n.text).join(" ")).not.toMatch(/just/);
    }
  });

  it("says 'we' when each of them heard it alone, on different nights", () => {
    expect(heardBy(["me", "wife"], NAMES)).toMatchObject({
      headline: "We've heard this one live 2 times.",
      lines: ["1 just Him, 1 just Her.", "First in 2000 · most recent Jun 1, 2001"],
    });
  });

  it("reads correctly with no names set", () => {
    expect(heardBy(["both", "both", "me"]).lines[0]).toBe("2 together, 1 just one of us.");
    expect(heardBy(["both", "me", "wife"]).lines[0]).toBe("1 together, 2 just one of us.");
    expect(heardBy(["me", "wife"]).lines[0]).toBe("2 just one of us.");
    expect(heardBy(["me", "me"]).headline).toBe("One of us has heard this one live 2 times.");
    expect(heardBy(["wife"]).headline).toBe("One of us heard this one live, once.");
    expect(heardBy(["both", "wife"]).nights[0].text).toBe("Hall 2 · just one of us");
  });

  it("uses a name only where it has one", () => {
    expect(heardBy(["both", "me"], { me: "Him" }).lines[0]).toBe("1 together, 1 just Him.");
    expect(heardBy(["both", "wife"], { me: "Him" }).lines[0]).toBe("1 together, 1 just one of us.");
    // Two solo counts need both names; one name alone would read as if the other were unknown.
    expect(heardBy(["both", "me", "wife"], { me: "Him" }).lines[0]).toBe("1 together, 2 just one of us.");
    expect(heardBy(["wife", "wife"], { me: "Him" }).headline).toBe("One of us has heard this one live 2 times.");
  });

  it("tidies a configured name, and ignores an empty one", () => {
    expect(heardBy(["me"], { me: "  Him\n" }).headline).toBe("Him heard this one live, once.");
    expect(heardBy(["me"], { me: "   " }).headline).toBe("One of us heard this one live, once.");
    expect(heardBy(["me"], { me: "x".repeat(80) }).headline).toBe(`${"x".repeat(24)} heard this one live, once.`);
  });

  it("makes no split when a night has no record of who went", () => {
    const r = heardBy(["both", undefined, "me"], NAMES);
    expect(r.headline).toBe("We've heard this one live 3 times.");
    expect(r.lines).toEqual(["First in 2000 · most recent Jun 1, 2002"]);
    // An index built before `who` existed: the same.
    expect(heardBy([undefined, undefined], NAMES).headline).toBe("We've heard this one live 2 times.");
  });

  it("keeps the medley note and the opening note beside the tag", () => {
    const act = actWith(["both", "wife"]);
    act.nights[1].role = "o";
    act.songs = [{ n: "The Song / Other Song", k: ["the song / other song", "the song", "other song"], nk: [], on: [0, 1], album: null }];
    const r = describeTrack({ artist: "The Band", title: "The Song" }, act, [], { names: NAMES, today: TODAY });
    expect(r.nights[0].text).toBe("Hall 2 · in a medley · just Her · opening");
    expect(r.nights[1].text).toBe("Hall 1 · in a medley");
  });
});

describe("who was there: the other screens", () => {
  it("seen: the same voice and the same split", () => {
    expect(seenBy(["both", "both"], NAMES)).toMatchObject({
      headline: "We've seen The Band 2 times, but never heard this one live.",
      lines: ["It isn't on any of the setlists from those nights."],
    });
    expect(seenBy(["both", "wife"], NAMES).lines).toEqual(["1 together, 1 just Her.", "It isn't on any of the setlists from those nights."]);
    expect(seenBy(["wife", "wife"], NAMES).headline).toBe("Her has seen The Band 2 times, but never heard this one live.");
    expect(seenBy(["me"]).headline).toBe("One of us has seen The Band once, but never heard this one live.");
  });

  it("seen, no setlist: 'maybe' is about whoever was there", () => {
    const maybe = (whos: Who[], names = {}) => {
      const act = actWith(whos);
      for (const n of act.nights) n.setlist = false;
      act.songs = [];
      return describeTrack({ artist: "The Band", title: "The Song" }, act, [], { names, today: TODAY }).lines.at(-1);
    };
    expect(maybe(["both"])).toBe("There's no setlist from that night, so maybe we did.");
    expect(maybe(["wife"], NAMES)).toBe("There's no setlist from that night, so maybe Her did.");
    expect(maybe(["me"])).toBe("There's no setlist from that night, so maybe one of us did.");
  });

  it("seen-cover: each half speaks for the nights it is about", () => {
    const sc = (seen: Who[], cover: Who[], names = {}) =>
      describeTrack({ artist: "The Band", title: "Another Song" }, actWith(seen), cover.map((w, i) => ({ ...coverRow(w, `201${i}-01-01`), n: "Another Song", k: ["another song"] })), { names, today: TODAY });
    expect(sc(["both"], ["both"], NAMES).headline).toBe("We've seen The Band once, and we heard Someone Else play this one.");
    expect(sc(["me"], ["both"], NAMES)).toMatchObject({
      headline: "Him has seen The Band once, and we heard Someone Else play this one.",
      lines: ["The Band didn't play it the night Him saw them."],
    });
    expect(sc(["both"], ["wife"], NAMES).headline).toBe("We've seen The Band once, and Her heard Someone Else play this one.");
    expect(sc(["me"], ["me"], NAMES).headline).toBe("Him has seen The Band once, and heard Someone Else play this one.");
    expect(sc(["me"], ["wife"], NAMES).headline).toBe("Him has seen The Band once, and Her heard Someone Else play this one.");
    expect(sc(["me"], ["wife"]).headline).toBe("One of us has seen The Band once, and the other heard Someone Else play this one.");
    expect(sc(["both"], ["wife"]).headline).toBe("We've seen The Band once, and one of us heard Someone Else play this one.");
    // The act's own nights were mixed: the split says which count it belongs to.
    const mixed = sc(["both", "wife"], ["both", "me"], NAMES);
    expect(mixed.lines).toEqual(["The Band didn't play it on the nights we saw them.", "The Band: 1 together, 1 just Her."]);
    expect(mixed.nights.map((n) => n.text)).toEqual(["Someone Else · Club · just Him", "Someone Else · Club"]);
  });

  it("cover-of-this and covers: nobody has seen the act, so 'we've never seen'; the rest follows the nights", () => {
    const cot = (whos: Who[], names = {}) =>
      describeTrack({ artist: "Nobody Seen", title: "The Song" }, null, whos.map((w, i) => coverRow(w, `201${i}-01-01`)), { names, today: TODAY });
    expect(cot(["both"]).headline).toBe("We've never seen Nobody Seen. But we've heard this one live, played by Someone Else.");
    expect(cot(["wife"], NAMES).headline).toBe("We've never seen Nobody Seen. But Her has heard this one live, played by Someone Else.");
    expect(cot(["both", "me"], NAMES).lines).toEqual(["1 together, 1 just Him.", "They're not in the concert archive yet. This song is, though."]);
    const covers = (whos: Who[], names = {}) =>
      describeTrack({ artist: "Nobody Seen", title: "A Different Song" }, null, whos.map((w, i) => coverRow(w, `201${i}-01-01`)), { names, today: TODAY });
    expect(covers(["both"]).headline).toBe("We've never seen Nobody Seen, but we've heard one of their songs live, in other hands.");
    expect(covers(["me"]).headline).toBe("We've never seen Nobody Seen, but one of us has heard one of their songs live, in other hands.");
    expect(covers(["both", "wife"], NAMES).nights[0].text).toBe("“The Song” · Someone Else · Club · just Her");
  });
});

describe("an act's own singer: Alison Moyet on a Yaz record", () => {
  const yaz = (whos: Who[], dates?: string[]) => Object.assign(actWith(whos, dates), { slug: "yaz", name: "Yaz" });
  const moyet = (d: string, who: Who = "both"): CoverRow => ({ ...coverRow(who, d), by: "Alison Moyet", bySlug: "alison-moyet" });
  const play = (act: ActFile, covers: CoverRow[], names = {}) => describeTrack({ artist: "Yazoo", title: "The Song" }, act, covers, { names, today: TODAY });

  it("counts her nights, and says whose each one was", () => {
    const r = play(yaz(["both"], ["2008-07-24"]), [moyet("2017-09-11"), moyet("2026-06-04")]);
    expect(r).toMatchObject({ screen: "heard", artist: "Yaz", count: { n: 3, times: true }, headline: "We've heard this one live 3 times.", moreNights: 0 });
    expect(r.lines).toEqual(["First in 2008 · most recent Jun 4, 2026", "Yaz once, Alison Moyet 2 times."]);
    expect(r.nights.map((n) => `${n.date} ${n.text}`)).toEqual(["2026-06-04 Alison Moyet · Club", "2017-09-11 Alison Moyet · Club", "2008-07-24 Yaz · Hall 1"]);
  });

  it("shows the photos from her nights, newest first, each with who is in it and her place in the set", () => {
    const photo = (u: string) => [{ u, fx: 0.5, fy: 0.5 }];
    const own = yaz(["both"], ["2008-07-24"]);
    own.nights[0].photos = photo("/yaz.jpg");
    const r = play(own, [{ ...moyet("2017-09-11"), at: [6, 24], photos: photo("/a.jpg") }, { ...moyet("2026-06-04"), photos: photo("/b.jpg") }]);
    expect(r.photos.map((p) => [p.url.split("/").pop(), p.artist, p.song])).toEqual([
      ["b.jpg", "Alison Moyet", undefined],
      ["a.jpg", "Alison Moyet", "Song 6 of 24 that night"],
      ["yaz.jpg", "Yaz", undefined],
    ]);
  });

  it("counts the nights past four on either side", () => {
    const r = play(yaz(Array(5).fill("both"), [1, 2, 3, 4, 5].map((n) => `200${n}-01-01`)), [1, 2, 3, 4, 5, 6].map((n) => moyet(`201${n}-01-01`)));
    expect(r).toMatchObject({ count: { n: 11 }, moreNights: 7 });
    expect(r.nights.map((n) => n.date)).toEqual(["2016-01-01", "2015-01-01", "2014-01-01", "2013-01-01"]);
  });

  it("splits the household over all the nights, and keeps to three lines", () => {
    const r = play(yaz(["both"], ["2008-07-24"]), [moyet("2017-09-11", "wife"), coverRow("both", "2018-01-01")], NAMES);
    expect(r.count?.n).toBe(2);
    expect(r.lines).toEqual(["1 together, 1 just Her.", "First in 2008 · most recent Sep 11, 2017", "Yaz once, Alison Moyet once. Someone Else played it too."]);
    expect(r.nights[0].text).toBe("Alison Moyet · Club · just Her");
  });

  it("counts a night once, leaves out one still to come, and lists the newest four", () => {
    const own = yaz(["both", "both", "both"], ["2001-01-01", "2002-01-01", "2020-01-01"]);
    const r = play(own, [moyet("2002-01-01"), moyet("2010-01-01"), { ...moyet("2010-01-01"), n: "The Song / Other" }, moyet("2015-01-01"), moyet("2027-01-01")]);
    expect(r.count?.n).toBe(5);
    expect(r.nights.map((n) => n.date)).toEqual(["2020-01-01", "2015-01-01", "2010-01-01", "2002-01-01"]);
    expect(r.moreNights).toBe(1);
  });

  it("is only for that pair: anyone else 'played it too'", () => {
    const erasure = { ...moyet("2017-09-11"), by: "Erasure", bySlug: "erasure" };
    expect(play(yaz(["both"]), [erasure])).toMatchObject({ count: { n: 1 }, lines: ["Erasure played it too."] });
    expect(play(actWith(["both"]), [moyet("2017-09-11")])).toMatchObject({ count: { n: 1 }, lines: ["Alison Moyet played it too."] });
  });
});

describe("Adam and the Ants, on Adam Ant's nights", () => {
  const act = (songs: boolean): ActFile => {
    const a = Object.assign(actWith(["me", "both"], ["1984-04-27", "1993-02-26"]), { slug: "adam-ant", name: "Adam Ant", names: ["Adam Ant"] });
    if (!songs) for (const n of a.nights) n.setlist = false;
    return songs ? a : { ...a, songs: [] };
  };
  const manifest = { v: 1, generatedAt: "", rules: rulesFingerprint(), acts: { adamant: "adam-ant" }, covers: [], ambiguous: [], problems: [] };
  const play = (artist: string, songs = false) =>
    lookup({ artist, title: "The Song" }, async (p) => (p === "manifest.json" ? manifest : p === "acts/adam-ant.json" ? act(songs) : null), { today: TODAY });

  it("says they've seen Adam Ant, under the band's own name", async () => {
    for (const artist of ["Adam & The Ants", "Adam and the Ants"]) {
      const r = await play(artist);
      expect(r).toMatchObject({ screen: "seen", artist, count: { n: 2, times: true }, headline: "We've seen Adam Ant 2 times." });
      expect(r.lines).toEqual(["1 together, 1 just one of us.", "There's no setlist from those nights, so maybe we did."]);
      expect(r.nights.map((n) => n.date)).toEqual(["1993-02-26", "1984-04-27"]);
    }
    expect((await play("Adam Ant")).artist).toBe("Adam Ant");
  });

  it("counts a song on his setlists as heard", async () => {
    expect(await play("Adam & The Ants", true)).toMatchObject({ screen: "heard", artist: "Adam & The Ants", count: { n: 2 } });
  });
});

describe("The Beat, as Shazam names The English Beat", () => {
  it("finds their nights, under the archive's name", async () => {
    const act = Object.assign(actWith(["both", "both"], ["2008-09-06", "2023-03-03"]), { slug: "the-english-beat", name: "The English Beat", names: ["The English Beat"], songs: [] });
    for (const n of act.nights) n.setlist = false; // no setlist for any of their shows, 2026-12-30
    const manifest = { v: 1, generatedAt: "", rules: rulesFingerprint(), acts: { englishbeat: "the-english-beat" }, covers: [], ambiguous: [], problems: [] };
    const r = await lookup({ artist: "The Beat", title: "Ranking Full Stop (John Peel Session)" }, async (p) => (p === "manifest.json" ? manifest : p === "acts/the-english-beat.json" ? act : null), { today: TODAY });
    expect(r).toMatchObject({ screen: "seen", artist: "The English Beat", count: { n: 2, times: true }, headline: "We've seen The English Beat 2 times." });
    expect(r.lines).toEqual(["There's no setlist from those nights, so maybe we did."]);
  });
});

describe("shows that haven't happened yet", () => {
  it("are not counted as heard or seen, today's included", () => {
    const dates = ["2020-01-01", TODAY, "2027-03-10"];
    const act = actWith(["both", "both", "both"], dates);
    const heard = describeTrack({ artist: "The Band", title: "The Song" }, act, [], { today: TODAY });
    expect(heard).toMatchObject({ count: { n: 1 }, headline: "We heard this one live, once." });
    expect(heard.nights.map((n) => n.date)).toEqual(["2020-01-01"]);
    const seen = describeTrack({ artist: "The Band", title: "Another Song" }, act, [], { today: TODAY });
    expect(seen).toMatchObject({ screen: "seen", count: { n: 1 }, headline: "We've seen The Band once, but never heard this one live." });
    // The day after, tonight's show counts.
    expect(describeTrack({ artist: "The Band", title: "The Song" }, act, [], { today: "2026-12-06" }).count?.n).toBe(2);
  });

  it("an act whose only show is still to come is not 'seen', and isn't said to have no show", () => {
    const act = actWith(["both"], ["2027-03-10"]);
    act.nights[0].setlist = false;
    act.songs = [];
    const r = describeTrack({ artist: "The Band", title: "The Song" }, act, [], { today: TODAY });
    expect(r.screen).toBe("none");
    expect(r.count).toBeUndefined();
    expect(r.lines).toEqual(["The first The Band show on the books is Mar 10, 2027, and nobody we've seen has played one of their songs."]);
    const cover = describeTrack({ artist: "The Band", title: "The Song" }, act, [coverRow("both", "2015-01-01")], { today: TODAY });
    expect(cover).toMatchObject({ screen: "cover-of-this", lines: ["The first The Band show on the books is Mar 10, 2027."] });
  });

  it("a cover at a show still to come is not counted", () => {
    const r = describeTrack({ artist: "Nobody Seen", title: "The Song" }, null, [coverRow("both", "2027-01-01")], { today: TODAY });
    expect(r.screen).toBe("none");
  });

  it("a near miss on a setlist dated in the future softens nothing", () => {
    const act = actWith(["both", "both"], ["2020-01-01", "2027-03-10"]);
    act.songs = [{ n: "The Song (Reprise)", k: ["the song reprise"], nk: ["thesong"], on: [1], album: null }];
    const r = describeTrack({ artist: "The Band", title: "The Song" }, act, [], { today: TODAY });
    expect(r.headline).toBe("We've seen The Band once, but never heard this one live.");
  });
});

describe("localDate", () => {
  it("gives the date at home, not in UTC", () => {
    const ms = Date.parse("2026-12-06T03:30:00Z"); // 7:30 PM on Dec 5 in Los Angeles
    expect(localDate(ms, "America/Los_Angeles")).toBe("2026-12-05");
    expect(localDate(ms, "UTC")).toBe("2026-12-06");
  });
  it("falls back to UTC for a zone it doesn't know", () => {
    expect(localDate(Date.parse("2026-12-06T03:30:00Z"), "Not/AZone")).toBe("2026-12-06");
  });
});

describe("CPU on a cold isolate", () => {
  // The free tier allows 10 ms of CPU per request. The first localeCompare in a fresh isolate loads
  // ICU collation (~8 ms), which put the deployed lookup at 9-10 ms (#692). Dates are ISO strings
  // and sort correctly as plain strings, so the lookup never needs it.
  it("the lookup uses no locale-aware comparison", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    // A path string, not `new URL(...)`: the global URL here is the Workers one, which
    // @types/node 26 no longer accepts where it expects its own (#710).
    const src = readFileSync(join(__dirname, "identify.ts"), "utf8");
    expect(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")).not.toMatch(/localeCompare|Intl\.Collator/);
  });
});

describe("a song title in Cyrillic", () => {
  const song = (n: string, on = [0]) => ({ n, k: titleKeys(n), nk: nearKeys(n), on, at: on.map(() => [1, 9] as [number, number]), album: null });
  const act: ActFile = {
    slug: "bumaga", name: "Bumaga", names: ["Bumaga"],
    nights: [{ d: "2023-05-24", who: "both", billing: "bumaga", venue: "The Orchard", city: "Los Angeles", role: "h", setlist: true, photos: [] }],
    songs: [song("Tsvety"), song("More / Lodka"), song("Zima (Kolybel)")],
  };
  const at = (title: string) => describeTrack({ artist: "Bumaga", title }, act, [], { today: "2027-01-01" });

  it("is found on a setlist in a–z, and shown as the record has it", () => {
    expect(at("Цветы")).toMatchObject({ screen: "heard", title: "Цветы", headline: "We heard this one live, once." });
    expect(at("Лодка").nights[0].text).toBe("The Orchard · in a medley");
  });

  it("says only that the act was seen when it isn't found: it may be spelled another way", () => {
    expect(at("Дискотека")).toMatchObject({ screen: "seen", headline: "We've seen Bumaga once.", lines: [] });
    expect(at("Diskoteka").headline).toBe("We've seen Bumaga once, but never heard this one live.");
  });

  it("is found among covers, without saying the act didn't play it", () => {
    const cover: CoverRow = { n: "Tsirk", who: "both", k: titleKeys("Tsirk"), by: "Tin Harvest", bySlug: "tin-harvest", d: "2024-02-02", venue: "The Foundry", city: "Los Angeles", photos: [] };
    const r = (title: string) => describeTrack({ artist: "Bumaga", title }, act, [cover], { today: "2027-01-01" });
    expect(r("Цирк")).toMatchObject({ screen: "seen-cover", lines: [] });
    expect(r("Tsirk").lines).toEqual(["Bumaga didn't play it the night we saw them."]);
  });

  it("claims nothing for a title it can't spell out", () => {
    expect(at("Є цветы")).toMatchObject({ screen: "seen", headline: "We've seen Bumaga once.", lines: [] });
  });

  it("softens to a near miss, as other titles do", () => {
    expect(at("Зима").lines).toEqual(["Something close to it is on the setlist from May 24, 2023: “Zima (Kolybel)”."]);
  });
});
