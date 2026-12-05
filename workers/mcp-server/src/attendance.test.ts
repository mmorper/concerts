/**
 * #762: the tools speak in the owner's first person, so they may only see the shows he
 * went to that are over. Two halves: the rules on small fixtures, then the data layer
 * held to the real files in public/data, asserting properties rather than counts so the
 * test does not move every time the sheet does.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  attendedEras,
  attendedMedia,
  attendedVenues,
  ownerAttended,
  splitByAttendance,
  todayIn,
} from "./attendance.js";
import {
  getAlbumEras,
  getConcerts,
  getMediaIndex,
  getNarration,
  getVenuesMetadata,
  hashNarrationInput,
  narrationInputHash,
} from "./data.js";
import { artistHistory } from "./tools.js";
import type { AlbumEras, Concert, Env, NarrationRecord, VenuesMetadata } from "./types.js";
import concertsFile from "../../../public/data/concerts.json";
import venuesFile from "../../../public/data/venues-metadata.json";
import erasFile from "../../../public/data/album-eras.json";
import mediaFile from "../../../public/data/media-index.json";
import aliasesFile from "../../../public/data/artist-aliases.json";
import artistNarrations from "../../../public/data/narrations/artists.json";
import venueNarrations from "../../../public/data/narrations/venues.json";

const show = (id: string, date: string, attendedBy: Concert["attendedBy"], headliner = "An Act"): Concert =>
  ({
    id,
    date,
    attendedBy,
    year: Number(date.slice(0, 4)),
    headliner,
    headlinerNormalized: headliner.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    openers: [],
    venue: "A Room",
    venueNormalized: "a-room",
    city: "A City",
  }) as unknown as Concert;

describe("which shows are the owner's", () => {
  it("counts me and both, never his wife's alone or an unrecorded row", () => {
    expect(["me", "both", "wife", undefined].map((a) => ownerAttended(a as Concert["attendedBy"]))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("splits his shows into over and upcoming, and drops the rest", () => {
    const today = "2026-12-05";
    const { attended, upcoming } = splitByAttendance(
      [
        show("a", "2020-01-01", "me"),
        show("b", "2020-01-02", "both"),
        show("c", "2020-01-03", "wife"),
        show("d", "2020-01-04", undefined),
        show("e", today, "both"),
        show("f", "2027-03-10", "both"),
        show("g", "2027-03-11", "wife"),
      ],
      today,
    );
    expect(attended.map((c) => c.id)).toEqual(["a", "b"]);
    // Tonight's show is not over until tomorrow.
    expect(upcoming.map((c) => c.id)).toEqual(["e", "f"]);
  });

  it("takes today from California, not UTC", () => {
    // 5pm on March 9 in Los Angeles is already March 10 in UTC.
    expect(todayIn(undefined, new Date("2027-03-10T01:00:00Z"))).toBe("2027-03-09");
  });

  it("recomputes a venue from his shows and drops one he never went to", () => {
    const venues = {
      mixed: {
        name: "Mixed", normalizedName: "mixed", city: "", state: "", cityState: "",
        concerts: [
          { id: "a", date: "2020-01-01", headliner: "One" },
          { id: "c", date: "2020-01-03", headliner: "Two" },
          { id: "b", date: "2020-01-02", headliner: "One" },
        ],
        stats: { totalConcerts: 3, firstEvent: "2020-01-01", lastEvent: "2020-01-03", uniqueArtists: 2 },
      },
      hers: {
        name: "Hers", normalizedName: "hers", city: "", state: "", cityState: "",
        concerts: [{ id: "c", date: "2020-01-03", headliner: "Two" }],
      },
    } as VenuesMetadata;
    const out = attendedVenues(venues, [show("a", "2020-01-01", "me"), show("b", "2020-01-02", "both")]);
    expect(Object.keys(out)).toEqual(["mixed"]);
    expect(out.mixed.concerts?.map((r) => r.id)).toEqual(["a", "b"]);
    expect(out.mixed.stats).toEqual({ totalConcerts: 2, firstEvent: "2020-01-01", lastEvent: "2020-01-02", uniqueArtists: 1 });
  });

  it("keeps album-cycle data and media only for his shows", () => {
    const eras = {
      version: "1", generatedAt: "", stats: {},
      concerts: { a: { concertId: "a" }, c: { concertId: "c" } },
      artists: {
        act: { erasSeen: [
          { albumSlug: "one", title: "One", showCount: 2, dates: ["2020-01-01", "2020-01-03"] },
          { albumSlug: "two", title: "Two", showCount: 1, dates: ["2020-01-03"] },
        ] },
      },
    } as unknown as AlbumEras;
    const mine = [show("a", "2020-01-01", "me")];
    const out = attendedEras(eras, mine);
    expect(Object.keys(out.concerts)).toEqual(["a"]);
    expect(out.artists.act.erasSeen).toEqual([{ albumSlug: "one", title: "One", showCount: 1, dates: ["2020-01-01"] }]);

    const media = { assets: [{ date: "2020-01-01" }, { date: "2020-01-03" }] } as never;
    expect(attendedMedia(media, mine).assets).toEqual([{ date: "2020-01-01" }]);
  });
});

// ---------------------------------------------------------------------------
// The data layer on the real files, served through a stand-in for caches.default
// the way chips.test.ts does it.

const BASE = "https://test.invalid/data";
const env = { DATA_BASE_URL: BASE } as Env;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const FILES: Record<string, unknown> = {
  "concerts.json": concertsFile,
  "venues-metadata.json": venuesFile,
  "album-eras.json": erasFile,
  "media-index.json": mediaFile,
  "artist-aliases.json": aliasesFile,
  "narrations/artists.json": artistNarrations,
  "narrations/venues.json": venueNarrations,
};

beforeAll(() => {
  (globalThis as { caches?: unknown }).caches = {
    default: {
      match: async (req: Request) => {
        const file = req.url.startsWith(`${BASE}/`) ? FILES[req.url.slice(BASE.length + 1)] : undefined;
        return file === undefined ? undefined : { json: async () => file };
      },
      put: async () => {},
    },
  };
  globalThis.fetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
});

const TODAY = "2026-12-05";
const raw = (concertsFile as { concerts: Concert[] }).concerts;
const notHis = raw.filter((c) => !ownerAttended(c.attendedBy));

describe("the data layer serves only the owner's shows", () => {
  it("has rows that are not his to test against", () => {
    // If the sheet ever records every row as his, the checks below prove nothing.
    expect(notHis.some((c) => c.attendedBy === "wife")).toBe(true);
  });

  it("gives every tool his past shows, and his future ones only as upcoming", async () => {
    const data = (await getConcerts(env, ctx, TODAY))!;
    expect(data.concerts.length).toBeGreaterThan(0);
    for (const c of data.concerts) {
      expect(ownerAttended(c.attendedBy)).toBe(true);
      expect(c.date < TODAY).toBe(true);
    }
    for (const c of data.upcoming) {
      expect(ownerAttended(c.attendedBy)).toBe(true);
      expect(c.date >= TODAY).toBe(true);
    }
    const served = new Set([...data.concerts, ...data.upcoming].map((c) => c.id));
    for (const c of notHis) expect(served.has(c.id)).toBe(false);
  });

  it("cuts venues, album cycles and media down to the same shows", async () => {
    const mine = new Set((await getConcerts(env, ctx))!.concerts.map((c) => c.id));
    const myDates = new Set(raw.filter((c) => mine.has(c.id)).map((c) => c.date));

    const venues = (await getVenuesMetadata(env, ctx))!;
    for (const v of Object.values(venues)) {
      expect(v.concerts!.length).toBeGreaterThan(0);
      expect(v.stats!.totalConcerts).toBe(v.concerts!.length);
      for (const r of v.concerts!) expect(mine.has(r.id)).toBe(true);
    }

    const eras = (await getAlbumEras(env, ctx))!;
    for (const id of Object.keys(eras.concerts)) expect(mine.has(id)).toBe(true);
    for (const a of Object.values(eras.artists)) for (const e of a.erasSeen) for (const d of e.dates) expect(myDates.has(d)).toBe(true);

    const media = (await getMediaIndex(env, ctx))!;
    for (const a of media.assets) expect(myDates.has(a.date)).toBe(true);
  });

  it("does not let an act he only saw through his wife's ticket into an answer", async () => {
    const data = (await getConcerts(env, ctx, TODAY))!;
    const mineSlugs = new Set(data.concerts.flatMap((c) => [c.headlinerNormalized]));
    const herOnly = notHis.find((c) => c.attendedBy === "wife" && !mineSlugs.has(c.headlinerNormalized) && c.openers.length === 0);
    expect(herOnly).toBeDefined();
    expect(artistHistory(data.concerts, herOnly!.headliner, {}, {})).toBe(`${herOnly!.headliner} isn't in the archive.`);
  });

  it("uses a narration only when it was written from the shows the tools now see", async () => {
    let used = 0;
    let withheld = 0;
    for (const [kind, file] of [["artists", artistNarrations], ["venues", venueNarrations]] as const) {
      for (const [slug, record] of Object.entries(file as Record<string, NarrationRecord>)) {
        const expected = await narrationInputHash(kind, slug, record.promptVersion, env, ctx);
        const got = await getNarration(kind, slug, env, ctx);
        if (expected === record.inputHash) {
          expect(got).toEqual(record.narration);
          used++;
        } else {
          expect(got).toBeNull();
          withheld++;
        }
      }
    }
    expect(used + withheld).toBeGreaterThan(0);
  });

  it("hashes exactly as scripts/generate-narrations.ts does", async () => {
    // Its hashInput: sha256 of JSON.stringify(input) + "|v" + prompt version, here as
    // computed by node:crypto (the Worker's tsconfig has no Node types to import it with).
    const input = { slug: "x", shows: [{ date: "2020-01-01" }] };
    expect(await hashNarrationInput(input, 3)).toBe("sha256:91f64c07808190310ed63eff3e5a6429453625c3d1c42505b093ec50addab2c5");
  });
});
