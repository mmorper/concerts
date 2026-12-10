/**
 * The spaced back-catalogue drip.
 *
 * The owner's rule: posts waiting to go out must not look like a queue being
 * emptied. These pin what that means in numbers, and that the plan is the same
 * every time it is asked for.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import {
  dripState,
  localTime,
  planDrip,
  showDateConflicts,
  showDatesOf,
  weekday,
  type DripItem,
} from "../../scripts/syndication/drip.ts";
import { buildPayload } from "../../scripts/syndication/payload.ts";
import { run, DEFAULT_OPTIONS, type RunOptions } from "../../scripts/syndication/run.ts";
import type { Adapter, PostResult } from "../../scripts/syndication/adapters/types.ts";
import type { Channel, SyndicationLedger, SyndicationPayload } from "../../scripts/syndication/types.ts";
import type { LinerNotesPost } from "../../src/types/liner-notes.ts";

const queue: DripItem[] = Array.from({ length: 60 }, (_, i) => ({ slug: `a-note-about-night-${i}` }));
// A Saturday in March, so the plan crosses the spring clock change.
const now = new Date("2027-03-06T18:30:00.000Z");
const fresh = () => ({ now, postedDays: new Set<string>() });

const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

describe("the drip plan", () => {
  const plan = planDrip(queue, fresh());

  it("gives the same plan every time", () => {
    expect(planDrip(queue, fresh())).toEqual(plan);
  });

  it("plans every note once, in queue order", () => {
    expect(plan.map((s) => s.slug)).toEqual(queue.map((q) => q.slug));
  });

  it("never puts two notes on one day", () => {
    expect(new Set(plan.map((s) => s.day)).size).toBe(plan.length);
  });

  it("leaves two to five days between notes, and uses every gap", () => {
    const gaps = plan.slice(1).map((s, i) => daysBetween(plan[i].day, s.day));
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(2);
      expect(gap).toBeLessThanOrEqual(5);
    }
    expect(new Set(gaps).size).toBe(4);
  });

  it("never lands on a Monday, and settles into no weekday beat", () => {
    const days = plan.map((s) => weekday(s.day));
    expect(days).not.toContain(1);
    expect(new Set(days).size).toBe(6);
    for (let i = 2; i < days.length; i++) {
      expect(days[i]).not.toBe(days[i - 1]);
      expect(days[i]).not.toBe(days[i - 2]);
    }
    for (let d = 0; d < 7; d++) expect(days.filter((x) => x === d).length).toBeLessThanOrEqual(plan.length / 3);
  });

  it("keeps to waking hours in Los Angeles, on both sides of the clock change", () => {
    for (const slot of plan) {
      const local = localTime(slot.at);
      expect(local.day).toBe(slot.day);
      expect(local.minute).toBe(slot.minute);
      expect(slot.minute).toBeGreaterThanOrEqual(8 * 60);
      expect(slot.minute).toBeLessThan(21 * 60);
    }
    const utcHours = new Set(plan.map((s) => s.at.getUTCHours() - Math.floor(s.minute / 60)));
    expect(utcHours.size).toBeGreaterThan(1);
  });

  it("varies the hour, never repeats it back to back, and avoids round minutes", () => {
    const hours = plan.map((s) => Math.floor(s.minute / 60));
    expect(new Set(hours).size).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < hours.length; i++) expect(hours[i]).not.toBe(hours[i - 1]);
    for (const slot of plan) expect(slot.minute % 5).not.toBe(0);
  });

  it("counts the gap from the last note that went out, and skips a day already posted on", () => {
    const lastNoteAt = new Date("2027-03-05T22:10:00.000Z"); // Friday afternoon, local
    const [first] = planDrip(queue.slice(0, 1), { now, lastNoteAt, postedDays: new Set(["2027-03-05"]) });
    expect(daysBetween("2027-03-05", first.day)).toBeGreaterThanOrEqual(2);

    const blocked = new Set([first.day]);
    const [moved] = planDrip(queue.slice(0, 1), { now, lastNoteAt, postedDays: blocked });
    expect(moved.day).not.toBe(first.day);
    expect(daysBetween("2027-03-05", moved.day)).toBeGreaterThanOrEqual(2);
  });

  it("does not plan a day in the past when posting has been off for a while", () => {
    const lastNoteAt = new Date("2026-10-17T13:31:00.000Z");
    const [first] = planDrip(queue.slice(0, 1), { now, lastNoteAt, postedDays: new Set() });
    expect(first.day >= localTime(now).day).toBe(true);
  });

  it("reads the last note and the posted days from the ledger, in local time", () => {
    const ledger: SyndicationLedger = {
      version: 1,
      updatedAt: "",
      entries: [
        // 03:00 UTC on the 4th is still the 3rd in Los Angeles.
        { slug: "a-note", platform: "bluesky", status: "posted", uri: "x", postedAt: "2027-03-04T03:00:00.000Z" },
        { slug: "otd-2027-03-05", platform: "bluesky", status: "posted", uri: "y", postedAt: "2027-03-05T10:02:00.000Z" },
        { slug: "waiting", platform: "bluesky", status: "seeded", seededAt: "2027-01-01T00:00:00.000Z" },
      ],
    };
    const state = dripState(ledger, now);
    expect([...state.postedDays].sort()).toEqual(["2027-03-03", "2027-03-05"]);
    expect(state.lastNoteAt?.toISOString()).toBe("2027-03-04T03:00:00.000Z");
    expect(state.earlierNoteDay).toBeUndefined();
  });

  it("keeps off the weekdays of the last two notes in the ledger, whatever the slug", () => {
    const posted = (slug: string, postedAt: string) =>
      ({ slug, platform: "bluesky" as Channel, status: "posted" as const, uri: slug, postedAt });
    const ledger: SyndicationLedger = {
      version: 1,
      updatedAt: "",
      entries: [
        posted("a-tuesday-note", "2027-03-02T20:00:00.000Z"),
        posted("a-tuesday-note", "2027-03-02T20:04:00.000Z"),
        posted("a-friday-note", "2027-03-05T22:10:00.000Z"),
      ],
    };
    const state = dripState(ledger, now);
    expect(state.earlierNoteDay).toBe("2027-03-02");
    for (const item of queue) {
      const [slot] = planDrip([item], state);
      expect([1, 2, 5]).not.toContain(weekday(slot.day));
    }
  });
});

// ── A note and the shows it is about ─────────────────────────────────────────

const concerts = [
  { id: "c1", date: "2001-06-04", headliner: "The Band", headlinerNormalized: "the-band", openers: [], venue: "The Venue", venueNormalized: "the-venue", city: "Los Angeles", state: "California", year: 2001 },
  { id: "c2", date: "2027-04-23", headliner: "The Band", headlinerNormalized: "the-band", openers: [], venue: "The Venue", venueNormalized: "the-venue", city: "Los Angeles", state: "California", year: 2027 },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
] as any;

const note = (slug: string, publishedAt: string, overrides: Partial<LinerNotesPost> = {}) =>
  ({
    id: slug,
    slug,
    category: "cultural",
    temporality: "evergreen",
    headline: "Headline",
    prose: "Prose.",
    image: { url: "https://r2.theaudiodb.com/x.jpg", alt: "x", source: "artist" },
    artists: ["the-band"],
    venues: ["the-venue"],
    years: [2001],
    tags: [],
    deepLinks: [],
    relatedSlugs: [],
    score: 40,
    detector: "album-context",
    publishedAt,
    social: { hook: "A hook.", caption: "I was there.", authoredAt: "" },
    ...overrides,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any as LinerNotesPost;

describe("days kept for On This Day", () => {
  it("plans no note on one, and gives the same plan otherwise", () => {
    const open = planDrip(queue.slice(0, 12), fresh());
    const held = new Set([open[0].day, open[3].day]);
    const plan = planDrip(queue.slice(0, 12), { ...fresh(), heldDays: held });
    expect(plan.map((s) => s.day).filter((d) => held.has(d))).toEqual([]);
    expect(plan).toHaveLength(12);
    expect(new Set(plan.map((s) => s.day)).size).toBe(12);
  });

  it("moves the first note off today when today is kept", () => {
    const today = localTime(now).day;
    const [first] = planDrip(queue.slice(0, 1), { ...fresh(), heldDays: new Set([today]) });
    expect(first.day > today).toBe(true);
  });
});

describe("a note is never ahead of a show it is about", () => {
  const upcoming = note("two-nights", "2027-03-01T12:00:00.000Z", { years: [2001, 2027] });

  it("finds the shows from the note's years, artists, venues and setlist links", () => {
    expect(showDatesOf(upcoming, concerts)).toEqual(["2001-06-04", "2027-04-23"]);
    const linked = note("linked", "2027-03-01T12:00:00.000Z", {
      deepLinks: [{ label: "x", url: "/?scene=artists&artist=the-band&show=2027-04-23", type: "setlist" }],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    expect(showDatesOf(linked, concerts)).toContain("2027-04-23");
  });

  it("holds the note until the day after the show", () => {
    expect(showDateConflicts(upcoming, concerts, "2027-04-22").join(" ")).toMatch(/not happened yet/);
    expect(showDateConflicts(upcoming, concerts, "2027-04-23").join(" ")).toMatch(/not happened yet/);
  });

  it("still holds it after the show while the note is dated before it", () => {
    expect(showDateConflicts(upcoming, concerts, "2027-04-24")).toEqual([
      "dated 2027-03-01, before a show it is about (2027-04-23)",
    ]);
    const redated = note("two-nights", "2027-04-25T12:00:00.000Z", { years: [2001, 2027] });
    expect(showDateConflicts(redated, concerts, "2027-04-26")).toEqual([]);
  });

  it("makes the payload ineligible, so no stream can send it", () => {
    const sources = {
      concerts,
      artistsMetadata: { "the-band": { name: "The Band" } },
      venuesMetadata: { "the-venue": { name: "The Venue", city: "Los Angeles" } },
      cardExists: () => true,
      today: "2027-03-06",
    };
    const payload = buildPayload(upcoming, sources);
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join(" ")).toMatch(/2027-04-23/);
    expect(buildPayload(note("one-night", "2027-03-01T12:00:00.000Z"), sources).eligible).toBe(true);
  });

  it("lets the next note take the turn, and plans the waiting one for after its show", () => {
    const plan = planDrip(
      [{ slug: "waiting-on-a-show", latestShow: "2027-04-23" }, { slug: "ready" }],
      fresh()
    );
    expect(plan.map((s) => s.slug)).toEqual(["ready", "waiting-on-a-show"]);
    expect(plan[1].day > "2027-04-23").toBe(true);
  });
});

// ── The run ──────────────────────────────────────────────────────────────────

let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "drip-"));
  env = { ...process.env };
  delete process.env.SYNDICATION_PAUSED;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env = env;
});

class SpyAdapter implements Adapter {
  posted: string[] = [];
  constructor(readonly channel: Channel) {}
  configured(): boolean {
    return true;
  }
  async post(payload: SyndicationPayload): Promise<PostResult> {
    this.posted.push(payload.slug);
    return { uri: `uri://${payload.slug}`, rkey: payload.slug };
  }
  async retract(): Promise<void> {}
}

const posts = [
  note("oldest", "2001-07-01T00:00:00.000Z"),
  note("second", "2001-08-01T00:00:00.000Z"),
  note("held", "2001-06-15T00:00:00.000Z", { doNotSyndicate: "copy is being rewritten" }),
];

function options(overrides: Partial<RunOptions> = {}): RunOptions {
  return {
    ...DEFAULT_OPTIONS,
    renderCardFor: async () => {},
    jitterMinutes: 0,
    limit: 0,
    drip: true,
    channels: ["bluesky"],
    ledgerPath: join(dir, "ledger.json"),
    pausePath: join(dir, "pause.json"),
    sleep: async () => {},
    verifyClaims: async () => [],
    claimCachePath: join(dir, "claim-checks.json"),
    archive: {
      posts,
      sources: {
        concerts,
        artistsMetadata: { "the-band": { name: "The Band" } },
        venuesMetadata: { "the-venue": { name: "The Venue", city: "Los Angeles" } },
        cardExists: () => true,
      },
    },
    ...overrides,
  };
}

const seeded = (slug: string) => ({ slug, platform: "bluesky" as Channel, status: "seeded" as const, seededAt: "2026-08-22T00:00:00.000Z" });

function writeLedger(entries: SyndicationLedger["entries"]): void {
  writeFileSync(join(dir, "ledger.json"), JSON.stringify({ version: 1, updatedAt: "", entries }));
}
const statusOf = (slug: string) =>
  (JSON.parse(readFileSync(join(dir, "ledger.json"), "utf8")) as SyndicationLedger).entries
    .filter((e) => e.slug === slug)
    .map((e) => e.status);

describe("a drip run", () => {
  const backlog = [seeded("oldest"), seeded("second"), seeded("held")];
  const due = planDrip([{ slug: "oldest" }], fresh())[0];

  it("sends nothing before the note's time", async () => {
    writeLedger(backlog);
    const bluesky = new SpyAdapter("bluesky");
    await run(options({ adapters: [bluesky], now: new Date(due.at.getTime() - 60_000) }));
    expect(bluesky.posted).toEqual([]);
    expect(statusOf("oldest")).toEqual(["seeded"]);
  });

  it("sends one note once its time has come, and only one", async () => {
    writeLedger(backlog);
    const bluesky = new SpyAdapter("bluesky");
    await run(options({ adapters: [bluesky], now: new Date(due.at.getTime() + 60_000) }));
    expect(bluesky.posted).toEqual(["oldest"]);
    expect(statusOf("second")).toEqual(["seeded"]);
  });

  it("never sends a held note, however long it has waited", async () => {
    writeLedger([seeded("held")]);
    const bluesky = new SpyAdapter("bluesky");
    await run(options({ adapters: [bluesky], now: new Date(due.at.getTime() + 30 * 86_400_000) }));
    expect(bluesky.posted).toEqual([]);
    expect(statusOf("held")).toEqual(["seeded"]);
  });

  it("sends nothing on a day something already went out, or the day after", async () => {
    const posted = new Date("2027-03-09T10:02:00.000Z"); // 02:02 local, a Tuesday
    writeLedger([
      ...backlog,
      { slug: "this-weeks-note", platform: "bluesky", status: "posted", uri: "x", postedAt: posted.toISOString() },
    ]);
    const bluesky = new SpyAdapter("bluesky");
    for (const later of ["2027-03-10T04:30:00.000Z", "2027-03-11T04:30:00.000Z"]) {
      await run(options({ adapters: [bluesky], now: new Date(later) }));
    }
    expect(bluesky.posted).toEqual([]);

    // Eight days on, late in the local evening (a Wednesday, since the last
    // note took Tuesday), any gap of two to five has passed.
    await run(options({ adapters: [bluesky], now: new Date("2027-03-18T04:10:00.000Z") }));
    expect(bluesky.posted).toEqual(["oldest"]);
  });
});

describe("a drip run and the weekdays already used", () => {
  it("waits a day rather than reuse the weekday of the note before last", async () => {
    const posted = (slug: string, postedAt: string) =>
      ({ slug, platform: "bluesky" as Channel, status: "posted" as const, uri: slug, postedAt });
    writeLedger([
      seeded("oldest"),
      posted("a-tuesday-note", "2027-03-02T20:00:00.000Z"),
      posted("a-friday-note", "2027-03-05T22:10:00.000Z"),
    ]);
    const bluesky = new SpyAdapter("bluesky");

    // Late on a Tuesday, long overdue. Tuesday was used two notes ago.
    await run(options({ adapters: [bluesky], now: new Date("2027-03-17T04:10:00.000Z") }));
    expect(bluesky.posted).toEqual([]);

    // Late on the Wednesday.
    await run(options({ adapters: [bluesky], now: new Date("2027-03-18T04:10:00.000Z") }));
    expect(bluesky.posted).toEqual(["oldest"]);
  });
});

// ── The archive as it stands ─────────────────────────────────────────────────

describe("notes whose social copy is still in the old voice", () => {
  const archive = JSON.parse(readFileSync(join(__dirname, "../../public/data/liner-notes.json"), "utf8")) as {
    posts: LinerNotesPost[];
  };

  it("are all held, so the drip cannot pick them up", () => {
    // Copy written by the current social writer arrives with the hold lifted
    // by hand. Until then every note that carries copy must carry a hold.
    const cutoff = "2026-12-04";
    const oldVoice = archive.posts.filter((p) => p.social && (p.social.authoredAt ?? "") < cutoff);
    // No count is pinned: the number falls as old notes are retired or rewritten.
    expect(oldVoice.filter((p) => !p.doNotSyndicate).map((p) => p.slug)).toEqual([]);
  });
});
