/**
 * #762: most-played-songs.json is read only by the MCP Worker, which says "the songs I've
 * heard most". It may count only shows the owner went to that are over.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { generateMostPlayedSongs } from "../../scripts/aggregate-most-played-songs.ts";
import { ownerAttended, type AttendedBy } from "../../scripts/utils/attendance.ts";
import { todayIn } from "../../scripts/liner-notes/leads.ts";

const { concerts } = JSON.parse(readFileSync("public/data/concerts.json", "utf8")) as {
  concerts: Array<{ id: string; date: string; attendedBy?: AttendedBy }>;
};

describe("most-played songs", () => {
  it("counts only the owner's past shows", async () => {
    const today = todayIn();
    const mine = concerts.filter((c) => c.date < today && ownerAttended(c.attendedBy));
    // Nothing to prove if every row is already his.
    expect(mine.length).toBeLessThan(concerts.length);
    const { coverage } = await generateMostPlayedSongs();
    expect(coverage.totalConcerts).toBe(mine.length);
    expect(coverage.concertsWithSetlist).toBeLessThanOrEqual(mine.length);
  });
});
