/**
 * #762: Ask's list of upcoming shows is the data layer's `upcoming`, so a show dated today is
 * on it, and a show that is not the owner's is never on it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { getUpcomingShows } from "./tools-bridge.js";
import type { Env } from "./types.js";

const BASE = "https://test.invalid/data";
const env = { DATA_BASE_URL: BASE } as Env;
const TODAY = "2026-12-05";

const row = (id: string, date: string, attendedBy: string | undefined, headliner: string) => ({
  id, date, attendedBy, headliner, headlinerNormalized: headliner.toLowerCase(), openers: [],
  venue: "A Room", venueNormalized: "a-room", city: "A City", year: Number(date.slice(0, 4)),
});

const FILES: Record<string, unknown> = {
  "concerts.json": {
    concerts: [
      row("a", "2026-12-04", "both", "Last Night"),
      row("b", TODAY, "me", "Tonight"),
      row("c", "2027-01-10", "both", "Next Month"),
      row("d", "2027-01-11", "wife", "Hers"),
      row("e", "2027-01-12", undefined, "Unrecorded"),
    ],
  },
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

describe("upcoming shows", () => {
  it("lists tonight's show and later ones of his, and nothing else", async () => {
    expect(await getUpcomingShows(env, TODAY)).toEqual([
      `Tonight at A Room (${TODAY})`,
      "Next Month at A Room (2027-01-10)",
    ]);
  });
});
