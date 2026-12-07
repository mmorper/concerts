#!/usr/bin/env node
// Builds the "Rock This Town" playhead slide: a HyperFrames composition, 1080×1350.
// Every bar, song name and position comes from public/data/setlists-cache.json.
//
//   node build.mjs                     # writes index.html (and vendor/gsap.min.js once)
//   npx hyperframes lint .
//   npx hyperframes render . --quality delivery -o renders/rock-this-town-playhead.mp4
//
// GSAP is vendored from npm rather than loaded from a CDN, so a render does not depend
// on a CDN being reachable, and the version is pinned.

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..", "..", "..");
const GSAP = "3.14.2";

// The five nights with a full setlist, and how each act is billed in concerts.json.
const NIGHTS = [
  { date: "2000-11-17", artist: "Brian Setzer ’68 Comeback Special", label: "Brian Setzer '68 Comeback Special · The Coach House" },
  { date: "2008-07-22", artist: "Stray Cats", label: "Stray Cats · Pacific Amphitheatre" },
  { date: "2017-11-25", artist: "The Brian Setzer Orchestra", label: "The Brian Setzer Orchestra · Warner Theatre" },
  { date: "2018-08-17", artist: "Stray Cats", label: "Stray Cats · Pacific Amphitheatre" },
  { date: "2024-02-27", artist: "Brian Setzer", label: "Brian Setzer · The Wiltern" },
];
const SONG = "Rock This Town";
const BEFORE = "Fishnet Stockings";

const cache = JSON.parse(readFileSync(join(repo, "public/data/setlists-cache.json"), "utf8")).entries;
const rows = NIGHTS.map((n) => {
  // Match on artist as well as date: an opener's setlist shares the date.
  const e = cache.find((x) => x.date === n.date && x.artistName === n.artist);
  if (!e?.setlist) throw new Error(`No setlist for ${n.artist} on ${n.date}`);
  const main = [], enc = [];
  for (const set of e.setlist.sets.set) (set.encore ? enc : main).push(...set.song.map((s) => s.name));
  const songs = [...main, ...enc];
  const rtt = songs.indexOf(SONG);
  if (rtt < 0) throw new Error(`${SONG} is not in the ${n.date} setlist`);
  const note = rtt >= main.length ? "last song of the night" : rtt === main.length - 1 ? "last of the main set" : `song ${rtt + 1} of ${songs.length}`;
  return { year: n.date.slice(0, 4), label: n.label, songs, main: main.length, rtt, fish: songs.indexOf(BEFORE), note };
});

const TW = 20, EGAP = 20, X0 = 80, ROW_TOP = 292, ROW_H = 152;
const bx = (r, k) => X0 + k * TW + (k >= r.main ? EGAP : 0);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const parts = [];
rows.forEach((r, i) => {
  const top = ROW_TOP + i * ROW_H;
  parts.push(`<div class="lbl" style="top:${top}px"><b>${r.year}</b> · ${esc(r.label)}</div>`);
  r.songs.forEach((_, k) => parts.push(`<div class="${k >= r.main ? "bar enc" : "bar"}" id="b${i}-${k}" style="left:${bx(r, k)}px;top:${top + 58}px"></div>`));
  parts.push(`<div class="ph" id="ph${i}" style="left:${bx(r, 0) - 6}px;top:${top + 40}px"></div>`);
  parts.push(`<div class="tick" id="t${i}" style="top:${top + 102}px"></div>`);
});

// Each night plays faster than the one before, as the pattern sets in.
const DUR = [1.9, 1.3, 1.0, 0.85, 0.75];
let t = 0.8;
const plan = rows.map((_, i) => { const p = { start: +t.toFixed(3), dur: DUR[i] }; t += DUR[i] + 0.55; return p; });
const swap = +(t + 0.1).toFixed(3);
const total = +(swap + 0.6 + 2.2).toFixed(2);

const data = { rows: rows.map((r) => ({ songs: r.songs, main: r.main, rtt: r.rtt, fish: r.fish, note: r.note, x: r.songs.map((_, k) => bx(r, k)) })), plan, swap };

// The carousel's timeline strip: the nine Setzer nights, the five with the song lit.
const strip = [[1995.23, 0], [1998.6, 0], [2000.88, 1], [2002.97, 0], [2008.56, 1], [2009.37, 0], [2017.9, 1], [2018.63, 1], [2024.16, 1]]
  .map(([y, lit]) => {
    const pct = ((y - 1994) / (2025.5 - 1994)) * 100, r = lit ? 11 : 7.5;
    return `<div style="position:absolute;top:${11 - r}px;left:calc(${pct.toFixed(3)}% - ${r}px);width:${2 * r}px;height:${2 * r}px;border-radius:50%;background:${lit ? "#a78bfa" : "#5b5470"}"></div>`;
  }).join("");

const page = readFileSync(join(here, "template.html.tpl"), "utf8")
  .replace("%%BARS%%", parts.join("\n      "))
  .replace("%%DATA%%", JSON.stringify(data))
  .replaceAll("%%TOTAL%%", String(total))
  .replace("%%DOTS%%", strip);
writeFileSync(join(here, "index.html"), page);

if (!existsSync(join(here, "vendor/gsap.min.js"))) {
  mkdirSync(join(here, "vendor"), { recursive: true });
  const tmp = join(here, ".gsap-pack");
  mkdirSync(tmp, { recursive: true });
  execSync(`npm pack gsap@${GSAP} --silent`, { cwd: tmp, stdio: "ignore" });
  execSync(`tar -xzf gsap-${GSAP}.tgz package/dist/gsap.min.js`, { cwd: tmp });
  renameSync(join(tmp, "package/dist/gsap.min.js"), join(here, "vendor/gsap.min.js"));
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`index.html: ${rows.length} nights, ${total}s`);
for (const r of rows) console.log(`  ${r.year}  ${SONG} is song ${r.rtt + 1} of ${r.songs.length} (${r.note})`);
