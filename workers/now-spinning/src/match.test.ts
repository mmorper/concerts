import { describe, expect, it } from "vitest";
import { actKeysFor, archiveKeysFor, discogsKeysFor, cleanArtist, fnv1a, nearKey, nearKeys, rulesFingerprint, stripFeat, tidyTitle, titleKeys, titleMatcher } from "./match.js";

describe("titleKeys", () => {
  it("uses the archive's own folding: version markers go, title-bearing brackets stay", () => {
    expect(titleKeys("Everything Counts (Remastered 2006)")).toEqual(["everything counts"]);
    expect(titleKeys("(Don't Fear) The Reaper")).toEqual(["dont fear the reaper"]);
    expect(titleKeys("Dancing With Myself")).toEqual(["dancing with myself"]);
  });

  it("treats a remix or reissue title as the same song (Apple Music's Substance 2023)", () => {
    expect(titleKeys("Sub-culture (John Robie Remix) [Substance Edit] [2023 Digital Master]")).toEqual(["sub culture"]);
    expect(titleKeys("Sub-culture (John Robie Remix) [2023 Remaster]")).toEqual(["sub culture"]);
  });

  it("splits a medley only on a spaced slash", () => {
    expect(titleKeys("Head Over Heels / Broken")).toEqual(["head over heels broken", "head over heels", "broken"]);
    expect(titleKeys("Smart Patrol/Mr. DNA")).toEqual(["smart patrol mr dna"]);
  });
});

describe("nearKeys", () => {
  it("lets 'Mr. DNA' come close to 'Smart Patrol/Mr. DNA'", () => {
    expect(nearKeys("Smart Patrol/Mr. DNA")).toContain(nearKey("Mr. DNA"));
  });

  it("ignores parts under four letters, so 'Let' isn't close to 'Let/s Get Lost'", () => {
    expect(nearKeys("Let/s Get Lost")).not.toContain(nearKey("Let"));
  });
});

describe("acts", () => {
  it("tries the full name before dropping a paired act", () => {
    expect(actKeysFor("Echo & the Bunnymen")[0]).toBe("echobunnymen");
    expect(actKeysFor("Depeche Mode feat. X")).toEqual(["depechemodefeatx", "depechemode"]);
    expect(cleanArtist("Queen & David Bowie")).toBe("Queen");
  });

  it("spells out a name in Cyrillic to look it up, and says it isn't sure", () => {
    expect(archiveKeysFor("Бумага")).toEqual({ keys: ["bumaga"], sure: false });
    expect(archiveKeysFor("The Paper Lanterns")).toEqual({ keys: ["paperlanterns"], sure: true });
    expect(archiveKeysFor("灯").keys).toEqual([]);
    expect(archiveKeysFor("Мой".normalize("NFD")).keys).toEqual(["moy"]);
  });

  it("isn't sure of a name only partly in a–z, but is of one with accents or odd punctuation", () => {
    expect(archiveKeysFor("Бумага feat. X")).toEqual({ keys: ["bumagafeatx", "bumaga", "featx"], sure: false });
    expect(archiveKeysFor("Бумага 2")).toEqual({ keys: ["bumaga2", "2"], sure: false });
    expect(archiveKeysFor("灯 (Japan)")).toEqual({ keys: ["japan"], sure: false });
    for (const name of ["Tone-Lōc", "Björk", "Go\u02bcs + “Stops” 2", "Bjo\u0308rk"]) expect(archiveKeysFor(name).sure, name).toBe(true);
  });

  it("knows an act by both its names, and which one a shared name from Shazam means", () => {
    for (const name of ["Yaz", "Yazoo", "Yazoo feat. X"]) expect(archiveKeysFor(name).keys, name).toEqual(expect.arrayContaining(["yaz", "yazoo"]));
    expect(archiveKeysFor("Orchestral Manoeuvres in the Dark")).toEqual({ keys: ["omd", "orchestralmanoeuvresindark"], sure: true });
    for (const name of ["Adam Ant", "Adam & The Ants", "Adam and the Ants"]) expect(archiveKeysFor(name).keys, name).toEqual(expect.arrayContaining(["adamant", "adamants"]));
    expect(archiveKeysFor("The Beat")).toEqual({ keys: ["englishbeat", "beat"], sure: true });
    expect(archiveKeysFor("The Beat feat. X").keys).toContain("englishbeat");
    for (const name of ["Beat", "BEAT", "Beat & X"]) {
      expect(archiveKeysFor(name).keys, name).not.toContain("englishbeat");
      expect(archiveKeysFor(name).sure, name).toBe(false);
    }
    expect(archiveKeysFor("The English Beat")).toEqual({ keys: ["englishbeat"], sure: true });
  });

  it("tells namesakes apart by Discogs' number", () => {
    expect(discogsKeysFor("The Beat (2)")).toEqual({ keys: ["englishbeat"], sure: true });
    expect(discogsKeysFor("The Beat (2)*").keys).toEqual(["englishbeat"]);
    for (const name of ["The Beat", "The Beat (3)", "The Beat (22)"]) expect(discogsKeysFor(name), name).toEqual({ keys: ["beat"], sure: false });
    expect(discogsKeysFor("constructor").keys).toEqual(["constructor"]);
    expect(discogsKeysFor("Glass Harbor (2)").keys).toEqual(["glassharbor"]);
  });

  it("keeps '&' in a displayed name, dropping only a featured act", () => {
    expect(stripFeat("Kool & the Gang")).toBe("Kool & the Gang");
    expect(stripFeat("Depeche Mode feat. X")).toBe("Depeche Mode");
  });
});

describe("tidyTitle", () => {
  it("drops Shazam's noise, never real words", () => {
    expect(tidyTitle("Let's Dance - 2018 Remaster")).toBe("Let's Dance");
    expect(tidyTitle("Blind Vision - Single Version")).toBe("Blind Vision");
    expect(tidyTitle("(Don't Fear) The Reaper")).toBe("(Don't Fear) The Reaper");
  });
});

describe("titleMatcher", () => {
  const same = (theirs: string, setlist: string) => {
    const m = titleMatcher(theirs);
    return titleKeys(setlist).some((k) => m.fold(k) === m.key);
  };

  it.each([
    ["Цветы", "Tsvety"], ["Цветы", "Cvety"], ["Лодка (Юрий Рыжов)", "Lodka (Yuryi Ryzhov)"], ["Море", "More"],
  ])("finds %s as %s", (theirs, setlist) => expect(same(theirs, setlist)).toBe(true));

  it("compares nothing when a letter can't be spelled out, rather than drop it", () => {
    for (const title of ["Є море", "Мій дім", "Море ў"]) expect(titleMatcher(title), title).toMatchObject({ key: "", near: "", sure: false });
    expect(archiveKeysFor("Є Бумага")).toEqual({ keys: [], sure: false });
  });

  it("compares another script's title by the a–z it has", () => {
    expect(titleMatcher("灯 (Lantern)")).toMatchObject({ key: "lantern", sure: false });
  });

  it("isn't loose otherwise", () => {
    expect(same("Море", "Gore")).toBe(false);
    expect(same("Its", "Ic")).toBe(false);
    expect(titleMatcher("Tsvety")).toMatchObject({ key: "tsvety", sure: true });
  });
});

describe("rulesFingerprint", () => {
  it("is stable for the same rules", () => {
    expect(rulesFingerprint()).toBe(rulesFingerprint());
    expect(rulesFingerprint()).toMatch(/^[0-9a-f]{8}$/);
  });

  it("hashes the same in every runtime", () => {
    expect(fnv1a("")).toBe("811c9dc5");
    expect(fnv1a("a")).toBe("e40c292c");
  });
});
