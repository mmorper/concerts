/**
 * Leads: things in the archive that might be worth a Liner Note.
 *
 * This is plain counting over the concert list, the setlists and the photo
 * index. It decides nothing about what is a good story; `propose.ts` hands the
 * leads to a model for that. What it does guarantee is that every lead is built
 * only from past shows the owner attended, so a proposal can never rest on a
 * show the first-person voice has no claim to.
 */
import { ownerAttended, type AttendedBy } from "../utils/attendance";

export interface LeadConcert {
  date: string;
  headliner: string;
  openers?: string[];
  venue: string;
  venueNormalized: string;
  cityState: string;
  attendedBy?: AttendedBy;
}

export interface LeadSetlistSong {
  name?: string;
  tape?: boolean;
  cover?: { name: string };
  with?: { name: string };
}

export interface LeadSetlist {
  artistName: string;
  date: string;
  /** `partial`: the owner added a song setlist.fm was missing, so it isn't the whole set. */
  setlist?: { sets?: { set?: Array<{ song?: LeadSetlistSong[] }> }; partial?: boolean } | null;
}

export interface LeadPhoto {
  date: string;
  source?: string;
}

export type LeadKind =
  | "same-date"
  | "many-bills"
  | "act-family"
  | "big-bill"
  | "long-gap"
  | "busy-year"
  | "rare-month"
  | "long-return"
  | "guest"
  | "new-show";

export interface Lead {
  kind: LeadKind;
  /** One plain sentence stating the finding. */
  summary: string;
  /** Dates of the shows the finding rests on. */
  shows: string[];
}

export interface LeadInput {
  concerts: LeadConcert[];
  setlists: LeadSetlist[];
  photos: LeadPhoto[];
  /** YYYY-MM-DD, from `todayIn()`. Shows on or after this date are ignored. */
  today: string;
  /** A show this recent counts as new. */
  newWithinDays?: number;
}

const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const years = (a: string, b: string) => Math.floor(days(a, b) / 365.25);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const show = (c: LeadConcert) => `${c.headliner} at ${c.venue} (${c.date})`;

function songsOf(s: LeadSetlist): LeadSetlistSong[] {
  return (s.setlist?.sets?.set ?? []).flatMap(set => set.song ?? []).filter(song => song.name && !song.tape);
}

/**
 * Today's date where the owner lives. The UTC date is a day ahead every evening
 * in California, which would make tomorrow's show look like it had happened.
 */
export function todayIn(timeZone = "America/Los_Angeles", now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Shows the owner was at that are over, oldest first. Tonight's show is not
 * over: a show dated today is left out until tomorrow.
 */
export function eligibleConcerts(concerts: LeadConcert[], today: string): LeadConcert[] {
  return concerts
    .filter(c => c.date < today && ownerAttended(c.attendedBy))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function gatherLeads(input: LeadInput): Lead[] {
  const concerts = eligibleConcerts(input.concerts, input.today);
  const dates = new Set(concerts.map(c => c.date));
  const setlists = input.setlists.filter(s => dates.has(s.date));
  const leads: Lead[] = [];

  // Every night each act was on the bill, headlining or not.
  const bills = new Map<string, Array<{ date: string; headlined: boolean }>>();
  for (const c of concerts) {
    for (const [act, headlined] of [[c.headliner, true] as const, ...(c.openers ?? []).map(o => [o, false] as const)]) {
      const list = bills.get(act) ?? [];
      list.push({ date: c.date, headlined });
      bills.set(act, list);
    }
  }
  const inArchive = (name: string) => [...bills.keys()].find(act => same(act, name));

  // The same calendar date, three times or more; or twice at the same venue.
  const byDay = new Map<string, LeadConcert[]>();
  for (const c of concerts) byDay.set(c.date.slice(5), [...(byDay.get(c.date.slice(5)) ?? []), c]);
  for (const [day, list] of byDay) {
    const venues = new Set(list.map(c => c.venueNormalized));
    if (list.length >= 3 || (list.length === 2 && venues.size === 1)) {
      const where = venues.size === 1 ? `, all at ${list[0].venue}` : "";
      leads.push({
        kind: "same-date",
        summary: `${list.length} shows on ${day}${where}: ${list.map(show).join("; ")}.`,
        shows: list.map(c => c.date),
      });
    }
  }

  // Acts seen often, with the split between headlining and opening.
  for (const [act, nights] of bills) {
    const opened = nights.filter(n => !n.headlined).length;
    if (nights.length >= 4 && opened >= 2) {
      leads.push({
        kind: "many-bills",
        summary: `${act} has been on ${nights.length} bills (${nights.length - opened} headlining, ${opened} lower down), ${nights[0].date} to ${nights[nights.length - 1].date}.`,
        shows: nights.map(n => n.date),
      });
    }
  }

  // One act playing another's songs, where both are in the archive:
  // a singer after the band, a splinter group, a producer.
  const families = new Map<string, { performer: string; original: string; songs: Set<string>; shows: Set<string> }>();
  for (const s of setlists) {
    for (const song of songsOf(s)) {
      const original = song.cover && inArchive(song.cover.name);
      if (!original || same(original, s.artistName)) continue;
      const key = `${s.artistName}|${original}`;
      const family = families.get(key) ?? { performer: s.artistName, original, songs: new Set(), shows: new Set() };
      family.songs.add(song.name!);
      family.shows.add(s.date);
      families.set(key, family);
    }
  }
  for (const f of families.values()) {
    const originalNights = (bills.get(f.original) ?? []).map(n => n.date);
    leads.push({
      kind: "act-family",
      summary: `${f.performer} played ${f.songs.size} song(s) credited to ${f.original} (${[...f.songs].slice(0, 6).join(", ")}). ${f.original} is on the bill on ${originalNights.join(", ")}.`,
      shows: [...new Set([...f.shows, ...originalNights])].sort(),
    });
  }

  // Bills of eight acts or more, and who on them turns up on other nights.
  for (const c of concerts) {
    const openers = c.openers ?? [];
    if (openers.length < 7) continue;
    const elsewhere = openers.filter(o => (bills.get(o)?.length ?? 0) > 1);
    leads.push({
      kind: "big-bill",
      summary: `${show(c)} had ${openers.length + 1} acts. Also seen on other nights: ${elsewhere.join(", ") || "none"}.`,
      shows: [c.date],
    });
  }

  // The longest stretches without a show, and the busiest year.
  const gaps = concerts.slice(1).map((c, i) => ({ from: concerts[i], to: c, length: days(concerts[i].date, c.date) }));
  for (const g of [...gaps].sort((a, b) => b.length - a.length).slice(0, 3)) {
    leads.push({
      kind: "long-gap",
      summary: `${g.length} days without a show, from ${show(g.from)} to ${show(g.to)}.`,
      shows: [g.from.date, g.to.date],
    });
  }
  const perYear = new Map<string, LeadConcert[]>();
  for (const c of concerts) perYear.set(c.date.slice(0, 4), [...(perYear.get(c.date.slice(0, 4)) ?? []), c]);
  const busiest = [...perYear.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (busiest && busiest[1].length >= 8) {
    leads.push({
      kind: "busy-year",
      summary: `${busiest[0]} has ${busiest[1].length} shows, the most of any year.`,
      shows: busiest[1].map(c => c.date),
    });
  }

  // A month with almost nothing in it.
  const perMonth = new Map<string, LeadConcert[]>();
  for (const c of concerts) perMonth.set(c.date.slice(5, 7), [...(perMonth.get(c.date.slice(5, 7)) ?? []), c]);
  if (concerts.length >= 50) {
    for (const [month, list] of perMonth) {
      if (list.length <= 2) {
        leads.push({
          kind: "rare-month",
          summary: `Only ${list.length} show(s) have ever fallen in month ${month}: ${list.map(show).join("; ")}.`,
          shows: list.map(c => c.date),
        });
      }
    }
  }

  // An act seen again after twenty-five years or more.
  for (const [act, nights] of bills) {
    for (let i = 1; i < nights.length; i++) {
      const gap = years(nights[i - 1].date, nights[i].date);
      if (gap >= 25) {
        leads.push({
          kind: "long-return",
          summary: `${gap} years between two ${act} shows: ${nights[i - 1].date} and ${nights[i].date}.`,
          shows: [nights[i - 1].date, nights[i].date],
        });
      }
    }
  }

  // Guests the setlist records walking on.
  const guests = new Map<string, { guest: string; host: string; date: string; songs: string[] }>();
  for (const s of setlists) {
    for (const song of songsOf(s)) {
      if (!song.with) continue;
      const key = `${s.date}|${s.artistName}|${song.with.name}`;
      const g = guests.get(key) ?? { guest: song.with.name, host: s.artistName, date: s.date, songs: [] };
      g.songs.push(song.name!);
      guests.set(key, g);
    }
  }
  for (const g of guests.values()) {
    const known = inArchive(g.guest);
    const also = known ? ` ${known} is also on the bill on ${(bills.get(known) ?? []).map(n => n.date).join(", ")}.` : "";
    leads.push({
      kind: "guest",
      summary: `${g.guest} joined ${g.host} on ${g.date} for ${g.songs.join(", ")}.${also}`,
      shows: [g.date],
    });
  }

  // What recent shows added: a setlist, photos, a first visit to a venue.
  const window = input.newWithinDays ?? 120;
  for (const c of concerts.filter(c => days(c.date, input.today) <= window)) {
    const photos = input.photos.filter(p => p.date === c.date && p.source === "personal").length;
    const firstVisit = concerts.find(o => o.venueNormalized === c.venueNormalized)!.date === c.date;
    const acts = [c.headliner, ...(c.openers ?? [])];
    const seenBefore = acts.filter(a => bills.get(a)![0].date < c.date);
    const facts = [
      setlists.some(s => s.date === c.date) ? "setlist on file" : "no setlist yet",
      `${photos} of my photos`,
      firstVisit ? `first show at ${c.venue}` : `been to ${c.venue} before`,
      seenBefore.length ? `seen before: ${seenBefore.join(", ")}` : "every act new to the archive",
    ];
    leads.push({ kind: "new-show", summary: `Recent show: ${show(c)}, ${c.cityState}. ${facts.join("; ")}.`, shows: [c.date] });
  }

  return leads;
}
