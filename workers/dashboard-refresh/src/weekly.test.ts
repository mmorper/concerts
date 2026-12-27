import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WEEKLY_CRON,
  askedSummary,
  audienceFromReports,
  byChannel,
  upNextByChannel,
  changeVsAverage,
  comingUp,
  composeWeekly,
  detectSpikes,
  median,
  runWeekly,
  spikeGaRequests,
  topItems,
  readDesk,
  dayOfMonth,
  monthName,
  spinningLines,
  weekOf,
  weeklyGaRequests,
  wentOut,
  withSpikeDetail,
  type Audience,
  type AskRow,
  type PostingDesk,
  type WeeklyInput,
} from "./weekly.js";
import type { GaReport } from "./index.js";
import { NOW_SPINNING_HEALTH_URL } from "./watchdog.js";
import worker from "./index.js";
import wranglerToml from "../wrangler.toml?raw";

const D = 86_400_000;
// The Monday cron: Mon 7 Dec 2026, 16:00 UTC. The week covered is Mon 30 Nov to Sun 6 Dec.
const NOW = Date.parse("2026-12-07T16:00:00Z");
const WEEK = weekOf(NOW);

afterEach(() => vi.unstubAllGlobals());

describe("weekOf", () => {
  it("covers the 7 days just ended, and the 7 before", () => {
    expect(WEEK.dates).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(WEEK.prevDates[0]).toBe("2026-11-23");
    expect(WEEK.prevDates[6]).toBe("2026-11-29");
    expect(WEEK.endMs).toBe(Date.parse("2026-12-07T00:00:00Z"));
  });
});

// ── coming up ──────────────────────────────────────────────────────────────────────────────────

describe("comingUp", () => {
  const concerts = [
    { date: "1988-12-09", headliner: "Depeche Mode", venue: "Rose Bowl" },
    { date: "1992-12-12", headliner: "The Cure", venue: "Great Western Forum" },
    { date: "1990-12-07", headliner: "Today's Show", venue: "X" }, // today: already posted
    { date: "1995-12-15", headliner: "Eight Days Out", venue: "X" }, // past the 7 days
    { date: "2001-06-01", headliner: "Summer", venue: "X" },
  ];
  const assets = [
    { date: "1992-12-12", kind: "image", source: "personal" },
    { date: "1992-12-12", kind: "image", source: "personal" },
    { date: "1992-12-12", kind: "video", source: "personal" },
    { date: "1988-12-09", kind: "image", source: "press" }, // not the owner's
  ];

  it("lists shows tomorrow to a week out, with the owner's own photos and videos", () => {
    const out = comingUp(concerts, assets, NOW);
    expect(out.map((s) => s.headliner)).toEqual(["Depeche Mode", "The Cure"]);
    expect(out[0]).toMatchObject({ onDay: "2026-12-09", photos: 0, videos: 0 });
    expect(out[1]).toMatchObject({ onDay: "2026-12-12", photos: 2, videos: 1 });
  });

  it("includes the 7th day and wraps the year", () => {
    const nye = Date.parse("2026-12-28T16:00:00Z");
    const out = comingUp([{ date: "1985-01-04", headliner: "New Year", venue: "V" }, { date: "1985-01-05", headliner: "Too Far", venue: "V" }], [], nye);
    expect(out).toEqual([expect.objectContaining({ headliner: "New Year", onDay: "2027-01-04" })]);
  });

  it("leaves the counts unknown when the media index didn't load", () => {
    expect(comingUp(concerts, null, NOW)[0]).toMatchObject({ photos: null, videos: null });
  });
});

// ── what people asked ──────────────────────────────────────────────────────────────────────────

describe("askedSummary", () => {
  const row = (day: string, q: string, n = 1, outcome = "answered", kind = "artist"): AskRow => ({ day, q, outcome, kind, n });

  it("counts this week and last, and lists the week's questions most-asked first", () => {
    const out = askedSummary(
      [
        row("2026-12-01", "How many times have I seen The Cure?", 2),
        row("2026-12-03", "how many times have i seen the cure", 1),
        row("2026-12-04", "glasgow", 1),
        row("2026-11-25", "older question", 4),
        row("2026-12-07", "today, not counted", 9),
      ],
      [],
      WEEK,
    );
    expect(out.thisWeek).toBe(4);
    expect(out.lastWeek).toBe(4);
    expect(out.top).toEqual([
      { term: "how many times have i seen the cure", n: 3 },
      { term: "glasgow", n: 1 },
    ]);
  });

  it("still lists questions when none repeat, at most 5", () => {
    const out = askedSummary(
      ["q1", "q2", "q3", "q4", "q5", "q6"].map((q) => row("2026-12-02", q)),
      [],
      WEEK,
    );
    expect(out.thisWeek).toBe(6);
    expect(out.top).toHaveLength(5);
    expect(out.top.every((t) => t.n === 1)).toBe(true);
  });

  it("splits what it couldn't answer the dashboard's way, at most 5", () => {
    const rows = [
      row("2026-12-01", "alison moyet", 3, "refused", "none"),
      ...["a1", "a2", "a3", "a4", "a5"].map((q) => row("2026-12-02", `wish ${q}`, 1, "answered", "none")),
    ];
    const out = askedSummary(rows, ["Alison Moyet"], WEEK);
    expect(out.unanswered).toHaveLength(5);
    expect(out.unanswered[0]).toEqual({ term: "alison moyet", n: 3 });
  });

  it("is all zeros on a quiet fortnight", () => {
    expect(askedSummary([], [], WEEK)).toEqual({ thisWeek: 0, lastWeek: 0, top: [], unanswered: [] });
  });
});

// ── what went out ──────────────────────────────────────────────────────────────────────────────

describe("wentOut", () => {
  it("lists posts published in the week, oldest first", () => {
    const out = wentOut(
      [
        { headline: "Thompson Twins, 1984", publishedAt: "2026-11-30T08:05:00Z" },
        { headline: "Too early", publishedAt: "2026-11-29T23:59:59Z" },
        { headline: "Today, next week's", publishedAt: "2026-12-07T08:00:00Z" },
        { headline: "Never published" },
      ],
      [{ artist: "Pet Shop Boys", showDate: "1991-12-03", publishedAt: "2026-12-03T14:00:00Z" }],
      WEEK,
    );
    expect(out.map((p) => `${p.kind}: ${p.label}`)).toEqual(["Liner note: Thompson Twins, 1984", "On This Day: Pet Shop Boys, 1991"]);
  });
});

// ── audience ───────────────────────────────────────────────────────────────────────────────────

/** 35 days ending on `last`, `base` sessions each, with overrides. Days set to null are left out (GA omits zero days). */
function series(last: string, base: number, over: Record<string, number | null> = {}) {
  const end = Date.parse(`${last}T00:00:00Z`);
  const out: Array<{ date: string; sessions: number }> = [];
  for (let i = 34; i >= 0; i--) {
    const date = new Date(end - i * D).toISOString().slice(0, 10);
    const v = date in over ? over[date] : base;
    if (v !== null) out.push({ date, sessions: v });
  }
  return out;
}

describe("median", () => {
  it("handles odd, even and empty", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

describe("detectSpikes", () => {
  it("fires at 3× the median and 50 visits, not at 2.9×", () => {
    // median 20: 60 is 3×, 58 is 2.9×.
    expect(detectSpikes(series("2026-12-06", 20, { "2026-12-02": 60 }), WEEK.dates)).toEqual([{ date: "2026-12-02", sessions: 60, normal: 20 }]);
    expect(detectSpikes(series("2026-12-06", 20, { "2026-12-02": 58 }), WEEK.dates)).toEqual([]);
  });

  it("needs 50 visits, not 49, however quiet the month", () => {
    expect(detectSpikes(series("2026-12-06", 2, { "2026-12-02": 50 }), WEEK.dates)).toHaveLength(1);
    expect(detectSpikes(series("2026-12-06", 2, { "2026-12-02": 49 }), WEEK.dates)).toEqual([]);
  });

  it("counts a day GA left out as zero", () => {
    // Every prior day missing: the median is 0, so 50 visits is a spike.
    const daily = [{ date: "2026-12-02", sessions: 50 }];
    expect(detectSpikes(daily, WEEK.dates)).toEqual([{ date: "2026-12-02", sessions: 50, normal: 0 }]);
  });

  it("keeps the two biggest, in date order", () => {
    const daily = series("2026-12-06", 10, { "2026-11-30": 100, "2026-12-02": 300, "2026-12-05": 200 });
    expect(detectSpikes(daily, WEEK.dates).map((s) => s.date)).toEqual(["2026-12-02", "2026-12-05"]);
  });

  it("only looks at the week, not the baseline days", () => {
    expect(detectSpikes(series("2026-12-06", 10, { "2026-11-20": 500 }), WEEK.dates)).toEqual([]);
  });
});

describe("topItems", () => {
  it("keeps 3, each with n ≥ 3, and reads GA's placeholders", () => {
    expect(
      topItems([
        { name: "(direct)", n: 90 },
        { name: "(not set)", n: 50 },
        { name: "reddit.com", n: 12 },
        { name: "bluesky", n: 3 },
        { name: "github.com", n: 3 },
        { name: "crate", n: 2 },
      ]),
    ).toEqual([
      { name: "direct", n: 90 },
      { name: "reddit.com", n: 12 },
      { name: "bluesky", n: 3 },
    ]);
    expect(topItems([{ name: "/", n: 2 }])).toEqual([]);
  });
});

describe("changeVsAverage", () => {
  it("compares the week with a quarter of the 28 days before", () => {
    expect(changeVsAverage(140, 400)).toBe("up 40% on the 4-week average");
    expect(changeVsAverage(50, 400)).toBe("down 50% on the 4-week average");
    expect(changeVsAverage(100, 400)).toBe("level with the 4-week average");
    expect(changeVsAverage(10, 0)).toBeNull();
  });
});

const rows = (pairs: Array<[string, number]>): GaReport => ({
  rows: pairs.map(([d, n]) => ({ dimensionValues: [{ value: d }], metricValues: [{ value: String(n) }] })),
});

function gaReports(): GaReport[] {
  return [
    {
      // GA orders range rows by value, not by index: read by tag.
      rows: [
        { dimensionValues: [{ value: "date_range_2" }], metricValues: [{ value: "400" }, { value: "350" }, { value: "500" }] },
        { dimensionValues: [{ value: "date_range_0" }], metricValues: [{ value: "141" }, { value: "110" }, { value: "180" }] },
        { dimensionValues: [{ value: "date_range_1" }], metricValues: [{ value: "98" }, { value: "80" }, { value: "120" }] },
      ],
    },
    rows(series("2026-12-06", 15, { "2026-12-04": 195 }).map((d) => [d.date.replace(/-/g, ""), d.sessions])),
    rows([["(direct)", 120], ["reddit.com", 30], ["mastodon", 26], ["bluesky", 17], ["x", 0]]),
    rows([["/", 300], ["/how-it-works/now-spinning", 90], ["/liner-notes", 2]]),
    rows([["Thompson Twins", 6], ["Danny Elfman", 4], ["Human League", 3], ["Yazoo", 2]]),
  ];
}

describe("audienceFromReports", () => {
  it("reads the batch of five", () => {
    const a = audienceFromReports(gaReports(), WEEK);
    expect(a).toMatchObject({ users: 141, newUsers: 110, sessions: 180, usersLastWeek: 98, usersBaseline: 400 });
    expect(a.spikes).toEqual([{ date: "2026-12-04", sessions: 195, normal: 15 }]);
    expect(a.sources.map((s) => s.name)).toEqual(["direct", "reddit.com", "mastodon"]);
    expect(a.pages.map((s) => s.name)).toEqual(["/", "/how-it-works/now-spinning"]);
    expect(a.artists.map((s) => s.name)).toEqual(["Thompson Twins", "Danny Elfman", "Human League"]);
    expect(a.social).toEqual({ mastodon: 26, bluesky: 17 });
  });

  it("asks GA for one batch of five, and two reports per spike after", () => {
    expect(weeklyGaRequests()).toHaveLength(5);
    expect(spikeGaRequests([{ date: "2026-12-04", sessions: 195, normal: 15 }])).toHaveLength(2);
  });

  it("adds each spike's top page and source", () => {
    const spikes = [{ date: "2026-12-04", sessions: 195, normal: 15 }];
    expect(withSpikeDetail(spikes, [rows([["/how-it-works/now-spinning", 150]]), rows([["(not set)", 150]])])).toEqual([
      { ...spikes[0], topPage: "/how-it-works/now-spinning", topSource: undefined },
    ]);
  });
});

// ── the email ──────────────────────────────────────────────────────────────────────────────────

function fullInput(): WeeklyInput {
  return {
    week: WEEK,
    comingUp: [
      { onDay: "2026-12-09", showDate: "1988-12-09", headliner: "Depeche Mode", venue: "Rose Bowl", photos: 0, videos: 0 },
      { onDay: "2026-12-12", showDate: "1992-12-12", headliner: "The Cure", venue: "Great Western Forum", photos: 4, videos: 1 },
    ],
    asked: {
      thisWeek: 9,
      lastWeek: 4,
      top: [{ term: "how many times have i seen the cure", n: 3 }],
      unanswered: [{ term: "alison moyet", n: 1 }],
    },
    wentOut: [
      { kind: "Liner note", label: "Thompson Twins, 1984", at: "2026-11-30T08:05:00Z" },
      { kind: "On This Day", label: "Pet Shop Boys, 1991", at: "2026-12-03T14:00:00Z" },
    ],
    byChannel: [
      {
        channel: "Bluesky",
        items: [
          { kind: "Liner note", label: "Thompson Twins, 1984", at: "2026-11-30T08:05:00Z" },
          { kind: "On This Day", label: "Pet Shop Boys, 1991", at: "2026-12-03T14:00:00Z" },
        ],
      },
      { channel: "Mastodon", items: [{ kind: "On This Day", label: "Pet Shop Boys, 1991", at: "2026-12-03T14:01:00Z" }] },
      { channel: "X", items: [] },
    ],
    upNext: [
      {
        channel: "Bluesky",
        paused: false,
        configured: true,
        items: [
          { day: "2026-12-09", kind: "On This Day", label: "Depeche Mode, 1988" },
          { day: "2026-12-11", kind: "Liner note", label: "Garbage six times" },
        ],
      },
      { channel: "Mastodon", paused: true, configured: true, items: [] },
      { channel: "X", paused: false, configured: false, items: [] },
    ],
    audience: { ...audienceFromReports(gaReports(), WEEK), spikes: [{ date: "2026-12-04", sessions: 195, normal: 15, topPage: "/how-it-works/now-spinning", topSource: "reddit.com" }] } as Audience,
    desk: {
      generatedAt: new Date(WEEK.endMs + 10 * 3_600_000).toISOString(),
      queue: [
        { headline: "Garbage six times", day: "2026-12-11" },
        { headline: "Forty-one years at one venue", day: "2026-12-15" },
      ],
      heldOnSite: 2,
      waiting: [
        { kind: "note", label: "A new note" },
        { kind: "social", label: "Howard Jones five times" },
        { kind: "on-this-day", label: "2026-12-21" },
      ],
      onThisDayReady: ["2026-12-09"],
      posted: [],
    },
    open: [{ source: "syndication", key: "syndication:bluesky:failing", text: "bluesky: 3 failed runs in a row: 401", since: "2026-12-01T09:00:00Z" }],
  };
}

describe("composeWeekly", () => {
  it("writes every section", () => {
    const { subject, text } = composeWeekly(fullInput());
    expect(subject).toBe("Morperhaus Concerts: week of 30 Nov");
    expect(text).toBe(
      [
        "WAITING ON YOU",
        "- Note to read: A new note",
        "- Social post to read, for Howard Jones five times",
        "- On This Day post to read, for Mon 21 Dec",
        "Nothing here goes out until you approve it.",
        "",
        "COMING UP",
        "- Wed 9 Dec: Depeche Mode, 1988, Rose Bowl. Photos: none",
        "- Sat 12 Dec: The Cure, 1992, Great Western Forum. Photos: 4, videos: 1",
        "On This Day: your approved post goes out on Wed 9 Dec.",
        "On This Day: for Sat 12 Dec, the plain post goes out on its own if the day qualifies.",
        "A show with your photos gets your photo on the card.",
        "",
        "IN THE QUEUE  (2 notes)",
        "- Fri 11 Dec: Garbage six times",
        "- Tue 15 Dec: Forty-one years at one venue",
        "Planned days can move when something else posts.",
        "2 notes on the site are held from posting.",
        "",
        "UP NEXT BY CHANNEL  (next 7 days)",
        "Bluesky  (2 planned)",
        "- Wed 9 Dec, On This Day: Depeche Mode, 1988",
        "- Fri 11 Dec, Liner note: Garbage six times",
        "Mastodon  (paused, nothing goes out)",
        "X  (not set up, nothing goes out)",
        "The plain On This Day post goes out on its own on a day that qualifies, so it isn't listed.",
        "",
        "TIME TO ADD MORE",
        "- The last queued note is planned for Tue 15 Dec, 8 days away. After it, nothing more goes out to the channels until new notes are approved.",
        "- 2 drafts above are waiting on you. Approving them is the quickest way to add to the queue.",
        "To start more:",
        '1. New story ideas from the archive arrive every Monday on their own. For more now: on GitHub, open Actions, then Story Proposals, then Run workflow. Leave the mode on "propose", tick "save", and run it.',
        "2. Open a Claude Code session on the concerts repository and type /interview. It puts the open ideas and their questions to you in one batch.",
        "3. Answer what you remember. The notes are drafted from your answers and come back to you to approve.",
        "You can skip step 1 if you have an idea of your own: say it in the session.",
        "",
        "WHAT PEOPLE ASKED  (9 questions, last week 4)",
        '- "how many times have i seen the cure"  ×3',
        "Couldn't answer:",
        "- alison moyet",
        "",
        "WHAT WENT OUT",
        "- Liner note: Thompson Twins, 1984 (Mon)",
        "- On This Day: Pet Shop Boys, 1991 (Thu)",
        "Visits from social: Mastodon 26, Bluesky 17.",
        "",
        "BY CHANNEL",
        "Bluesky  (2 posts)",
        "- Mon 30 Nov, Liner note: Thompson Twins, 1984",
        "- Thu 3 Dec, On This Day: Pet Shop Boys, 1991",
        "Mastodon  (1 post)",
        "- Thu 3 Dec, On This Day: Pet Shop Boys, 1991",
        "X  (nothing this week)",
        "",
        "AUDIENCE",
        "- 141 visitors, up 41% on the 4-week average (last week 98)",
        "- 22% returning",
        "- Spike: Fri 4 Dec, 195 visits (normal ~15). Top page /how-it-works/now-spinning, top source reddit.com.",
        "- Top sources: direct, reddit.com, mastodon",
        "- Top pages: /, /how-it-works/now-spinning",
        "- Top artists opened: Thompson Twins (6), Danny Elfman (4), Human League (3)",
        "",
        "STILL OPEN",
        "- Syndication: bluesky: 3 failed runs in a row: 401 (since Tue 1 Dec)",
        "",
        "Dashboard: https://concerts.morperhaus.org/dashboard",
      ].join("\n"),
    );
  });

  it("leaves empty sections out, and still sends on a quiet week", () => {
    const quiet: WeeklyInput = {
      ...fullInput(),
      comingUp: [],
      asked: { thisWeek: 0, lastWeek: 0, top: [], unanswered: [] },
      wentOut: [],
      byChannel: [{ channel: "Bluesky", items: [] }],
      upNext: null,
      audience: { ...fullInput().audience!, spikes: [], sources: [], pages: [], artists: [], social: {} },
      desk: { queue: [], heldOnSite: 0, waiting: [], onThisDayReady: [], posted: [] },
      open: [],
    };
    const { text } = composeWeekly(quiet);
    expect(text).not.toMatch(/WAITING ON YOU|COMING UP|WHAT PEOPLE ASKED|WHAT WENT OUT|\nBY CHANNEL|STILL OPEN|Top |Spike/);
    // An empty queue is news, so that section stays.
    expect(text).toMatch(/^IN THE QUEUE\n- Nothing is waiting to post\.\n\nTIME TO ADD MORE\n- Nothing is queued, so nothing more goes out to the channels until new notes are approved\.\nTo start more:\n1\. [^]*?\n\nAUDIENCE\n- 141 visitors/);
    expect(text).toMatch(/Dashboard: /);
  });

  it("says when GA didn't answer, and sends the rest", () => {
    const { text } = composeWeekly({ ...fullInput(), audience: null });
    expect(text).toContain("AUDIENCE\n- GA didn't answer this week.");
    expect(text).toContain("COMING UP");
    expect(text).not.toContain("Visits from social");
  });

  it("says when a source failed, rather than leaving it out", () => {
    const { text } = composeWeekly({ ...fullInput(), comingUp: null, asked: null, wentOut: null });
    expect(text).toContain("COMING UP\n- The concert list didn't load this week.");
    expect(text).toContain("WHAT PEOPLE ASKED\n- Ask data didn't load this week.");
    expect(text).toContain("WHAT WENT OUT\n- The post lists didn't load this week.\nVisits from social");
  });

  it("keeps a week with visits from social but no new posts", () => {
    const { text } = composeWeekly({ ...fullInput(), wentOut: [] });
    expect(text).toContain("WHAT WENT OUT\n- No new posts.\nVisits from social: Mastodon 26, Bluesky 17.");
  });

  it("drops the photo count when the media index didn't load, and says 1 question", () => {
    const input = fullInput();
    input.comingUp = [{ ...input.comingUp![0], photos: null, videos: null }];
    input.asked = { thisWeek: 1, lastWeek: 0, top: [], unanswered: [] };
    const { text } = composeWeekly(input);
    expect(text).toContain("- Wed 9 Dec: Depeche Mode, 1988, Rose Bowl.\n");
    expect(text).toContain("WHAT PEOPLE ASKED  (1 question, last week 0)");
  });

  it("puts a count only on a question asked more than once", () => {
    const input = fullInput();
    input.asked = {
      thisWeek: 4,
      lastWeek: 0,
      top: [
        { term: "top 5 songs played by social distortion", n: 2 },
        { term: "what song has mike heard live the most", n: 1 },
      ],
      unanswered: [],
    };
    const { text } = composeWeekly(input);
    expect(text).toContain(
      'WHAT PEOPLE ASKED  (4 questions, last week 0)\n- "top 5 songs played by social distortion"  ×2\n- "what song has mike heard live the most"\n\n',
    );
  });
});

// ── runWeekly and the triggers ─────────────────────────────────────────────────────────────────

const DATA = "https://data.test";

function fakeKv(seed: Record<string, unknown> = {}) {
  const store = new Map<string, string>(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    get: vi.fn(async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    }),
    put: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  };
}

function fakeMail() {
  const sent: Array<{ subject: string; text: string }> = [];
  return { sent, binding: { send: vi.fn(async (m: { subject: string; text: string }) => void sent.push(m)) } };
}

function stubData(over: Record<string, () => Response> = {}, ga?: (body: { requests: unknown[] }) => Promise<Response>) {
  const routes: Record<string, () => Response> = {
    [`${DATA}/concerts.json`]: () => Response.json({ concerts: [{ date: "1988-12-09", headliner: "Depeche Mode", venue: "Rose Bowl" }] }),
    [`${DATA}/media-index.json`]: () => Response.json({ assets: [] }),
    [`${DATA}/liner-notes.json`]: () => Response.json({ posts: [] }),
    [`${DATA}/on-this-day.json`]: () => Response.json({ posts: [] }),
    ...over,
  };
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (ga && url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok" });
    if (ga && url.endsWith(":batchRunReports")) return ga(JSON.parse(String(init?.body)));
    if (url.includes("/analytics_engine/sql")) {
      return Response.json({ data: [{ day: "2026-12-02", q: "glasgow", outcome: "answered", kind: "venue", n: "1" }] });
    }
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route();
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const baseEnv = (kv: ReturnType<typeof fakeKv>, mail?: ReturnType<typeof fakeMail>) =>
  ({
    CONCERTS_DASHBOARD: kv as unknown as KVNamespace,
    CF_API_TOKEN: "t",
    CF_ACCOUNT_ID: "a",
    DATA_BASE_URL: DATA,
    REFRESH_KEY: "rk",
    OWNER_EMAIL: mail?.binding as unknown as SendEmail,
  }) as never;

describe("runWeekly", () => {
  it("sends one email, with the open alerts and without GA when it isn't configured", async () => {
    stubData();
    const kv = fakeKv({
      "alerts:open:watchdog": [{ key: "watchdog:source:github", text: "GitHub has failed two days running", since: "2026-11-13T06:00:00Z" }],
    });
    const mail = fakeMail();
    const out = await runWeekly(baseEnv(kv, mail), NOW);
    expect(out.sent).toBe(true);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toBe("Morperhaus Concerts: week of 30 Nov");
    expect(out.text).toContain("- Wed 9 Dec: Depeche Mode, 1988, Rose Bowl. Photos: none");
    expect(out.text).toContain("WHAT PEOPLE ASKED  (1 question, last week 0)");
    expect(out.text).toContain("GA didn't answer this week.");
    expect(out.text).toContain("- Daily check: GitHub has failed two days running (since Fri 13 Nov)");
    // Nothing written: the report is read-only.
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("says how many songs the play log holds this month, read with the display token", async () => {
    const f = stubData({
      [NOW_SPINNING_HEALTH_URL]: () => Response.json({ online: true, lastSeenAt: null, recognizer: "ok", log: { playsThisMonth: 12, lastPlayDate: "2026-12-05" } }),
    });
    const env = { ...(baseEnv(fakeKv(), fakeMail()) as object), NOW_SPINNING_DISPLAY_TOKEN: "disp" } as never;
    const out = await runWeekly(env, NOW);
    expect(out.text).toContain("NOW SPINNING\n- 12 songs logged so far in December, the last on 5 Dec.");
    const call = f.mock.calls.find((c) => String(c[0]) === NOW_SPINNING_HEALTH_URL);
    expect(((call?.[1] as RequestInit).headers as Record<string, string>).Authorization).toBe("Bearer disp");
  });

  it("leaves the play log out when the display token isn't set", async () => {
    stubData();
    const out = await runWeekly(baseEnv(fakeKv(), fakeMail()), NOW);
    expect(out.text).not.toContain("NOW SPINNING");
  });

  it("still sends when a data file fails", async () => {
    stubData({ [`${DATA}/concerts.json`]: () => new Response("", { status: 500 }) });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const mail = fakeMail();
    const out = await runWeekly(baseEnv(fakeKv(), mail), NOW);
    expect(out.sent).toBe(true);
    expect(out.text).toContain("The concert list didn't load this week.");
  });
});

describe("runWeekly with GA", () => {
  /** A throwaway RSA key, so the real token-signing code runs. */
  async function saKeyJson(): Promise<string> {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`;
    return JSON.stringify({ client_email: "sa@test", private_key: pem });
  }

  const gaEnv = async (mail: ReturnType<typeof fakeMail>) =>
    ({ ...(baseEnv(fakeKv(), mail) as object), GA_PROPERTY: "123", GA_SA_KEY_JSON: await saKeyJson() }) as never;

  const reportsBody = (reports: GaReport[]) => Response.json({ reports });

  it("runs the spike batch only after the first one has finished (#748)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const batches: Array<{ requests: unknown[] }> = [];
    stubData({}, async (body) => {
      batches.push(body);
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return batches.length === 1
        ? reportsBody(gaReports())
        : reportsBody([rows([["/how-it-works/now-spinning", 150]]), rows([["reddit.com", 120]])]);
    });
    const mail = fakeMail();
    const out = await runWeekly(await gaEnv(mail), NOW);
    expect(batches.map((b) => b.requests.length)).toEqual([5, 2]);
    expect(maxInFlight).toBe(1);
    expect(out.text).toContain("- Spike: Fri 4 Dec, 195 visits (normal ~15). Top page /how-it-works/now-spinning, top source reddit.com.");
    expect(out.text).toContain("Visits from social: Mastodon 26, Bluesky 17.");
  });

  it("sends the spikes without detail when the second batch fails", async () => {
    let n = 0;
    stubData({}, async () => (++n === 1 ? reportsBody(gaReports()) : new Response("boom", { status: 500 })));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await runWeekly(await gaEnv(fakeMail()), NOW);
    expect(out.sent).toBe(true);
    expect(out.text).toContain("- Spike: Fri 4 Dec, 195 visits (normal ~15).\n");
  });

  it("says GA didn't answer when the batch fails, and sends the rest", async () => {
    stubData({}, async () => new Response("boom", { status: 500 }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const mail = fakeMail();
    const out = await runWeekly(await gaEnv(mail), NOW);
    expect(out.sent).toBe(true);
    expect(out.text).toContain("AUDIENCE\n- GA didn't answer this week.");
    expect(out.text).toContain("COMING UP");
  });
});

describe("scheduled() and ?alert=weekly", () => {
  it("the Monday cron sends the report and doesn't refresh the snapshot", async () => {
    stubData();
    const kv = fakeKv();
    const mail = fakeMail();
    vi.spyOn(console, "log").mockImplementation(() => {});
    await worker.scheduled({ cron: WEEKLY_CRON } as ScheduledController, baseEnv(kv, mail), {} as ExecutionContext);
    expect(mail.sent).toHaveLength(1);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("the Monday cron fails the run when the send fails", async () => {
    stubData();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      worker.scheduled({ cron: WEEKLY_CRON } as ScheduledController, baseEnv(fakeKv()), {} as ExecutionContext),
    ).rejects.toThrow(/weekly report not sent/);
  });

  it("the daily cron doesn't send it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const kv = fakeKv();
    const mail = fakeMail();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    await worker.scheduled({ cron: "0 6 * * *" } as ScheduledController, baseEnv(kv, mail), {} as ExecutionContext);
    expect(kv.put.mock.calls.map((c) => (c as unknown[])[0])).toContain("dashboard:snapshot");
    expect(mail.sent.every((m) => !m.subject.includes("week of"))).toBe(true);
  });

  it("?alert=weekly sends it now and returns the text", async () => {
    stubData();
    const mail = fakeMail();
    const res = await worker.fetch(new Request("https://w.test/?key=rk&alert=weekly"), baseEnv(fakeKv(), mail));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sent: boolean; subject: string; text: string };
    expect(body.sent).toBe(true);
    expect(body.subject).toMatch(/^Morperhaus Concerts: week of /);
    expect(mail.sent).toHaveLength(1);
  });

  it("?alert=weekly needs the key", async () => {
    const res = await worker.fetch(new Request("https://w.test/?key=wrong&alert=weekly"), baseEnv(fakeKv(), fakeMail()));
    expect(res.status).toBe(403);
  });

  it("?alert=weekly answers 502 when the send fails", async () => {
    stubData();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await worker.fetch(new Request("https://w.test/?key=rk&alert=weekly"), baseEnv(fakeKv()));
    expect(res.status).toBe(502);
  });
});

describe("the posting desk in the email", () => {
  const desk = (over: Partial<PostingDesk> = {}): PostingDesk => ({ queue: [], heldOnSite: 0, waiting: [], onThisDayReady: [], posted: [], ...over });

  it("says the plain On This Day post goes out on its own, and when a draft is waiting", () => {
    expect(composeWeekly({ ...fullInput(), desk: desk() }).text).toContain(
      "On This Day: the plain post goes out on its own on the days that qualify.",
    );
    const drafted = desk({ waiting: [{ kind: "on-this-day", label: "2026-12-12" }] });
    expect(composeWeekly({ ...fullInput(), desk: drafted }).text).toContain("On This Day: a draft for Sat 12 Dec is waiting. If you don't approve it, the plain post goes out that day.");
  });

  it("names the days without an approved post or a draft when another day has one", () => {
    // 6 Dec 2026: 9 Dec was approved, 8 Dec had nothing, and the email said only "ready for Wed 9 Dec".
    const both = desk({ onThisDayReady: ["2026-12-09"], waiting: [{ kind: "on-this-day", label: "2026-12-12" }] });
    const text = composeWeekly({ ...fullInput(), desk: both }).text;
    expect(text).toContain(
      "On This Day: your approved post goes out on Wed 9 Dec.\nOn This Day: a draft for Sat 12 Dec is waiting. If you don't approve it, the plain post goes out that day.\nA show",
    );
    expect(text).not.toContain("if the day qualifies");
    const twoShows = [
      { onDay: "2026-12-08", showDate: "2022-12-08", headliner: "Social Distortion", venue: "House of Blues Anaheim", photos: 1, videos: 0 },
      { onDay: "2026-12-09", showDate: "2017-12-09", headliner: "Gary Numan", venue: "9:30 Club", photos: 1, videos: 1 },
      { onDay: "2026-12-10", showDate: "1990-12-10", headliner: "Someone", venue: "Somewhere", photos: 0, videos: 0 },
    ];
    expect(composeWeekly({ ...fullInput(), comingUp: twoShows, desk: desk({ onThisDayReady: ["2026-12-09"] }) }).text).toContain(
      "On This Day: for Tue 8 Dec and Thu 10 Dec, the plain post goes out on its own if the day qualifies.",
    );
  });

  it("the weekly cron is in wrangler.toml as written, and names Monday", () => {
    // Cloudflare counts 1 = Sunday, so a numeric weekday is how the first report went out a day early.
    expect(wranglerToml).toContain(`"${WEEKLY_CRON}"`);
    expect(WEEKLY_CRON.split(" ")[4]).toBe("MON");
  });

  it("says the queue is empty, and leaves the approval section out when nothing is waiting", () => {
    const { text } = composeWeekly({ ...fullInput(), desk: desk() });
    expect(text).toContain("IN THE QUEUE\n- Nothing is waiting to post.");
    expect(text).not.toContain("WAITING ON YOU");
  });

  it("names the first four queued notes and counts the rest", () => {
    const queue = ["11", "15", "19", "24", "29", "31"].map((d, i) => ({ headline: `Note ${i + 1}`, day: `2026-12-${d}` }));
    const { text } = composeWeekly({ ...fullInput(), desk: desk({ queue }) });
    expect(text).toContain("IN THE QUEUE  (6 notes)");
    expect(text).toContain("- Thu 24 Dec: Note 4\n- and 2 more. The last is planned for Thu 31 Dec.");
    expect(text).not.toContain("Note 5");
  });

  it("asks for more only when the last planned post is under four weeks off", () => {
    const at = (day: string) => composeWeekly({ ...fullInput(), desk: desk({ queue: [{ headline: "Note 1", day }] }) }).text;
    expect(at("2027-01-03")).toContain("TIME TO ADD MORE\n- The last queued note is planned for Sun 3 Jan, 27 days away.");
    expect(at("2026-12-08")).toContain("Tue 8 Dec, 1 day away.");
    expect(at("2026-12-07")).toContain("Mon 7 Dec, which is today.");
    expect(at("2026-12-06")).toContain("Sun 6 Dec, which has passed.");
    expect(at("2027-01-04")).not.toContain("TIME TO ADD MORE");
    // One draft waiting is named in the singular; an On This Day draft adds nothing to the queue.
    const one = desk({ queue: [], waiting: [{ kind: "note", label: "A note" }, { kind: "on-this-day", label: "2026-12-12" }] });
    expect(composeWeekly({ ...fullInput(), desk: one }).text).toContain("- 1 draft above is waiting on you. Approving it is the quickest way to add to the queue.");
  });

  it("does not ask for more when the queue can't be trusted", () => {
    expect(composeWeekly({ ...fullInput(), desk: null }).text).not.toContain("TIME TO ADD MORE");
    const stale = desk({ generatedAt: new Date(WEEK.endMs - 5 * D).toISOString() });
    expect(composeWeekly({ ...fullInput(), desk: stale }).text).not.toContain("TIME TO ADD MORE");
  });

  it("says so when the desk didn't load, and makes no claim about On This Day", () => {
    const { text } = composeWeekly({ ...fullInput(), desk: null });
    expect(text).toContain("IN THE QUEUE\n- The queue didn't load this week.");
    expect(text).not.toMatch(/^On This Day:/m);
    expect(text).not.toContain("WAITING ON YOU");
  });

  it("gives a count and no planned days when the file hasn't been rewritten for more than two days", () => {
    const stale = desk({ generatedAt: new Date(WEEK.endMs - 5 * D).toISOString(), queue: [{ headline: "Note 1", day: "2026-12-03" }], heldOnSite: 1 });
    const { text } = composeWeekly({ ...fullInput(), desk: stale });
    expect(text).toMatch(/IN THE QUEUE  \(as of \w{3} \d+ \w{3}\)\n- 1 note waiting\. The planned days are out of date, so they aren't listed\.\nPosting may be paused: the queue hasn't been updated since then\.\n1 note on the site is held from posting\./);
    expect(text).not.toContain("Note 1");
    const fresh = desk({ generatedAt: new Date(WEEK.endMs - D).toISOString(), queue: [{ headline: "Note 1", day: "2026-12-08" }] });
    expect(composeWeekly({ ...fullInput(), desk: fresh }).text).toContain("- Tue 8 Dec: Note 1");
  });

  it("breaks out what reached each channel, naming each post and keeping a quiet channel", () => {
    const deliveries = [
      { slug: "otd-2026-11-25", channel: "instagram", at: "2026-11-25T11:00:00Z" },
      { slug: "a-note", channel: "mastodon", at: "2026-12-04T19:20:00Z" },
      { slug: "a-note", channel: "bluesky", at: "2026-12-04T19:07:00Z" },
      { slug: "otd-2026-12-02", channel: "bluesky", at: "2026-12-02T11:04:00Z" },
      { slug: "otd-2026-12-03", channel: "bluesky", at: "2026-12-03T11:04:00Z" },
      { slug: "next-week", channel: "bluesky", at: "2026-12-07T08:00:00Z" },
    ];
    const d = desk({ posted: [{ slug: "a-note", headline: "A note", at: "2026-12-04T19:07:00Z" }], deliveries });
    const otd = [{ slug: "otd-2026-12-02", artist: "Gary Numan", showDate: "2017-12-02" }];
    expect(byChannel(d, otd, WEEK)).toEqual([
      {
        channel: "Bluesky",
        items: [
          { kind: "On This Day", label: "Gary Numan, 2017", at: "2026-12-02T11:04:00Z" },
          { kind: "On This Day", label: "for Thu 3 Dec", at: "2026-12-03T11:04:00Z" },
          { kind: "Liner note", label: "A note", at: "2026-12-04T19:07:00Z" },
        ],
      },
      { channel: "Instagram", items: [] },
      { channel: "Mastodon", items: [{ kind: "Liner note", label: "A note", at: "2026-12-04T19:20:00Z" }] },
    ]);
    expect(byChannel(d, null, WEEK)![0].items[0].label).toBe("for Wed 2 Dec");
    const reel = desk({ deliveries: [{ slug: "reel-now-spinning", channel: "instagram", at: "2026-12-04T19:07:00Z" }] });
    expect(byChannel(reel, null, WEEK)![0].items).toEqual([{ kind: "Reel", label: "now spinning", at: "2026-12-04T19:07:00Z" }]);
  });

  it("plans the coming week per channel: queued notes and approved On This Day posts, nothing to a paused channel", () => {
    const d = desk({
      generatedAt: new Date(NOW - 3_600_000).toISOString(),
      queue: [
        { headline: "Garbage six times", day: "2026-12-11" },
        { headline: "Too far out", day: "2026-12-14" },
      ],
      onThisDayReady: ["2026-12-09", "2026-12-13"],
      channels: [
        { channel: "mastodon", paused: true, configured: true },
        { channel: "bluesky", paused: false },
        { channel: "instagram", paused: false, configured: false },
      ],
    });
    const shows = fullInput().comingUp;
    const planned = [
      { day: "2026-12-09", kind: "On This Day", label: "Depeche Mode, 1988" },
      { day: "2026-12-11", kind: "Liner note", label: "Garbage six times" },
      { day: "2026-12-13", kind: "On This Day", label: "your approved post" },
    ];
    expect(upNextByChannel(d, shows, NOW)).toEqual([
      { channel: "Bluesky", paused: false, configured: true, items: planned },
      { channel: "Instagram", paused: false, configured: false, items: [] },
      { channel: "Mastodon", paused: true, configured: true, items: [] },
    ]);
  });

  it("leaves the coming week per channel out when the desk is missing, old, or has no channel list", () => {
    const channels = [{ channel: "bluesky", paused: false }];
    expect(upNextByChannel(null, [], NOW)).toBeNull();
    expect(upNextByChannel(desk({ generatedAt: new Date(NOW).toISOString() }), [], NOW)).toBeNull();
    expect(upNextByChannel(desk({ generatedAt: new Date(NOW - 5 * D).toISOString(), channels }), [], NOW)).toBeNull();
    expect(upNextByChannel(desk({ channels }), [], NOW)).toBeNull();
    expect(composeWeekly({ ...fullInput(), upNext: null }).text).not.toContain("UP NEXT BY CHANNEL");
    const none = upNextByChannel(desk({ generatedAt: new Date(NOW).toISOString(), channels }), [], NOW);
    expect(composeWeekly({ ...fullInput(), upNext: none }).text).toContain("UP NEXT BY CHANNEL  (next 7 days)\nBluesky  (nothing planned)\n");
  });

  it("leaves the channel breakdown out when the desk has no per-channel rows", () => {
    expect(byChannel(desk(), [], WEEK)).toBeNull();
    expect(byChannel(null, [], WEEK)).toBeNull();
    expect(composeWeekly({ ...fullInput(), byChannel: null }).text).not.toContain("\nBY CHANNEL");
  });

  it("reads a desk file, and refuses anything that isn't one", () => {
    expect(readDesk({ queue: [], deliveries: [{ slug: "a", channel: "bluesky", at: "2026-12-04T19:07:00Z" }] })?.deliveries).toHaveLength(1);
    expect(readDesk({ queue: [] })).toEqual(desk());
    expect(readDesk(null)).toBeNull();
    expect(readDesk({ version: 1 })).toBeNull();
  });

  it("takes a liner note's day from when it reached a channel, not from the date on the site", () => {
    const liner = [{ headline: "Dated long ago", publishedAt: "2026-01-15T00:00:00Z" }, { headline: "Dated this week, still queued", publishedAt: "2026-12-02T00:00:00Z" }];
    const posted = [{ headline: "Dated long ago", at: "2026-12-04T19:07:00Z" }, { headline: "Last month", at: "2026-11-20T19:07:00Z" }];
    expect(wentOut(liner, [], WEEK, desk({ posted }))).toEqual([{ kind: "Liner note", label: "Dated long ago", at: "2026-12-04T19:07:00Z" }]);
    expect(wentOut(liner, [], WEEK).map((x) => x.label)).toEqual(["Dated this week, still queued"]);
  });
});

describe("spinningLines", () => {
  const ok = (log: unknown, day = 20) => ({
    probe: { kind: "ok" as const, lastSeenAt: null, recognizer: "ok", log: log as never },
    month: "January",
    dayOfMonth: day,
  });

  it("counts this month's songs and dates the last one", () => {
    expect(spinningLines(ok({ playsThisMonth: 1, lastPlayDate: "2027-01-03" }))).toEqual(["NOW SPINNING", "- 1 song logged so far in January, the last on 3 Jan."]);
  });

  it("warns when nothing has been logged this month", () => {
    expect(spinningLines(ok({ playsThisMonth: 0, lastPlayDate: "2026-12-30" }))[1]).toBe(
      "- No songs logged yet in January (last one 30 Dec). If records were played, the play log may have stopped.",
    );
    expect(spinningLines(ok({ playsThisMonth: 0, lastPlayDate: null }))[1]).toBe(
      "- No songs logged yet in January. If records were played, the play log may have stopped.",
    );
  });

  it("doesn't warn in the first week of a month, when nothing played yet is ordinary", () => {
    expect(spinningLines(ok({ playsThisMonth: 0, lastPlayDate: "2026-12-30" }, 1))[1]).toBe("- No songs logged yet in January (last one 30 Dec).");
    expect(spinningLines(ok({ playsThisMonth: 0, lastPlayDate: "2026-12-30" }, 7))[1]).not.toContain("may have stopped");
    expect(spinningLines(ok({ playsThisMonth: 0, lastPlayDate: "2026-12-30" }, 8))[1]).toContain("may have stopped");
  });

  it("leaves the date out when there isn't one", () => {
    expect(spinningLines(ok({ playsThisMonth: 3, lastPlayDate: null }))[1]).toBe("- 3 songs logged so far in January.");
  });

  it("says so when the log or the health endpoint can't be read", () => {
    expect(spinningLines(ok(null))[1]).toBe("- The Worker couldn't read its play log. Plays may not be recorded.");
    expect(spinningLines({ probe: { kind: "error", error: "HTTP 401" }, month: "January", dayOfMonth: 20 })[1]).toBe("- Couldn't read the play log's count (HTTP 401).");
  });

  it("is left out when there's nothing to say", () => {
    expect(spinningLines(undefined)).toEqual([]);
    expect(spinningLines({ probe: { kind: "not_configured" }, month: "January", dayOfMonth: 20 })).toEqual([]);
    // A Worker from before the play log.
    expect(spinningLines({ probe: { kind: "ok", lastSeenAt: null, recognizer: "ok" }, month: "January", dayOfMonth: 20 })).toEqual([]);
  });
});

describe("monthName", () => {
  it("names the month at home, not in UTC", () => {
    // 1 Dec 2026, 03:00 UTC is still 30 Nov in Pacific time.
    expect(monthName(Date.parse("2026-12-01T03:00:00Z"))).toBe("November");
    expect(monthName(Date.parse("2026-12-01T16:00:00Z"))).toBe("December");
    expect(dayOfMonth(Date.parse("2026-12-01T03:00:00Z"))).toBe(30);
    expect(dayOfMonth(Date.parse("2026-12-01T16:00:00Z"))).toBe(1);
  });
});
