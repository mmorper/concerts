/**
 * Whose show a row is.
 *
 * The archive speaks as its owner, in the first person, but not every row is a
 * night he was at: some were his wife's without him, some have not happened
 * yet, and a row can reach the file with no record of who went. Those rows stay
 * in the archive and are shown with a label. They are never counted in "I saw".
 *
 * The rule matches the Liner Notes pipeline (scripts/utils/attendance.ts): only
 * "me" and "both" are his, and no record is not read as "he was there".
 */
import type { Concert } from "./types.js";

export type Standing = "mine" | "wife" | "unrecorded" | "upcoming";

type Row = Pick<Concert, "date" | "attendedBy">;

/** Today's date where the owner lives. The UTC date runs a day ahead every evening there. */
export function todayISO(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function standing(c: Row, today: string): Standing {
  if (c.date >= today) return "upcoming";
  if (c.attendedBy === "me" || c.attendedBy === "both") return "mine";
  return c.attendedBy === "wife" ? "wife" : "unrecorded";
}

export const isMine = (c: Row, today: string): boolean => standing(c, today) === "mine";

const LABEL: Record<Exclude<Standing, "mine">, string> = {
  wife: "my wife's show; I wasn't there",
  unrecorded: "no record of who went",
  upcoming: "coming up; hasn't happened yet",
};

/** " (my wife's show; I wasn't there)" for a row that is not his, "" for one that is. */
export function standingLabel(c: Row, today: string): string {
  const s = standing(c, today);
  return s === "mine" ? "" : ` (${LABEL[s]})`;
}

/**
 * One sentence saying how many of the listed shows are not his, by kind, or ""
 * when all of them are. Goes under any list that mixes the two.
 */
export function standingNote(shows: readonly Row[], today: string): string {
  const count = (s: Standing) => shows.filter((c) => standing(c, today) === s).length;
  const parts: string[] = [];
  const wife = count("wife");
  const unrecorded = count("unrecorded");
  const upcoming = count("upcoming");
  if (wife) parts.push(`${wife} ${wife === 1 ? "was my wife's show" : "were my wife's shows"} without me`);
  if (unrecorded) parts.push(`${unrecorded} ${unrecorded === 1 ? "has" : "have"} no record of who went`);
  if (upcoming) parts.push(`${upcoming} ${upcoming === 1 ? "hasn't" : "haven't"} happened yet`);
  if (!parts.length) return "";
  const mine = count("mine");
  return `Of these ${shows.length}, ${parts.join(", ")}. I was at ${mine === 0 ? "none of them" : mine}.`;
}
