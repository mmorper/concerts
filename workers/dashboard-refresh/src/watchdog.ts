/**
 * The daily check for SILENT failures (docs/specs/implemented/global-owner-email.md, "Silent-failure
 * rules"). A job that breaks loudly reports itself through POST /alert. A job that simply stops
 * running can't report anything, so only a check from outside can notice the absence. This is it.
 *
 * Runs once a day, after the snapshot is written, and reports as the "watchdog" source through
 * report(): one email when a rule starts firing, one when it stops. Every rule reads data the
 * snapshot already holds, plus two small fetches (the syndication pause switch and the Now
 * Spinning listener's health). Nothing here can stop the snapshot being written.
 */

import { report, type AlertEnv, type Finding, type ReportResult } from "./alerts.js";
import type { DashboardSnapshot } from "./index.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * 72 h, not 48: GitHub runs the 10:00 syndicate cron hours late and has skipped a calendar day
 * (30 Nov 23:04 UTC, then 2 Dec 07:30 UTC). 48 h would misfire on a healthy job.
 */
export const SYNDICATION_STALE_MS = 72 * HOUR_MS;
/**
 * 9 days. The Monday data refresh moves `lastBuildAt` every week, new concerts or not
 * (checked against git history Aug–Dec 2026: 186 concerts on both 23 and 30 Nov, and the
 * timestamp moved). A normal gap is 7 days, landing anywhere from 07:00 to 20:00 UTC. A missed
 * Monday fires on Thursday's check.
 */
export const DATA_STALE_MS = 9 * DAY_MS;
/** The Pi checks in every few minutes, all day. A day of silence means it's off or broken. */
export const LISTENER_OFFLINE_MS = 24 * HOUR_MS;

/**
 * The kill switch, read from the public repo. When it's engaged the syndicate workflow skips its
 * run step on purpose, so the health file stops moving. That's a pause, not a fault.
 */
export const SYNDICATION_PAUSE_URL =
  "https://raw.githubusercontent.com/mmorper/concerts/main/data/syndication-pause.json";
export const NOW_SPINNING_HEALTH_URL = "https://concerts.morperhaus.org/api/now-spinning/health";

export interface WatchdogEnv extends AlertEnv {
  /** Read-only display token for GET /api/now-spinning/health. Unset → the listener rules are off. */
  NOW_SPINNING_DISPLAY_TOKEN?: string;
}

/** What the listener's health endpoint told us, or why it didn't. */
export type ListenerProbe =
  | { kind: "not_configured" }
  | { kind: "error"; error: string }
  | { kind: "ok"; lastSeenAt: string | null; recognizer: string | null; log?: PlayLogCount | null };

/**
 * The play log's count, from the same health endpoint: plays this month (the home's time zone) and
 * the date of the last one. Never a song. Absent: a Worker from before the play log. null: the
 * Worker couldn't read its log.
 */
export interface PlayLogCount {
  playsThisMonth: number;
  lastPlayDate: string | null;
}

export interface WatchdogInputs {
  snapshot: DashboardSnapshot;
  /** Yesterday's `dashboard:history:*` snapshot, or null if there isn't one. */
  yesterday: DashboardSnapshot | null;
  /** The repo's kill switch: true/false, or null when it couldn't be read. */
  syndicationPaused: boolean | null;
  listener: ListenerProbe;
}

/**
 * The dashboard sources and the prefix their failures carry in `fetchErrors`. `spend` is left
 * out: it comes from the same ask_turns query as `ask`, so it fails with it and would only
 * repeat the same line. `trends` is derived locally and never fails.
 */
const SOURCE_LABELS: Record<string, string> = {
  cloudflare: "Cloudflare",
  ask: "ask_turns",
  ga: "GA",
  mcp: "MCP",
  archiveHealth: "Archive health",
  topics: "Topics",
  monitoring: "Monitoring",
  syndication: "Syndication health",
  github: "GitHub",
};

/** "Tue 2 Dec", in UTC. */
function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

// ──────────────────────────── the rules (pure, unit-tested) ─────────────────────────────

export function watchdogFindings(inputs: WatchdogInputs, nowMs: number): Finding[] {
  const { snapshot, yesterday, syndicationPaused, listener } = inputs;
  const out: Finding[] = [];

  // 1. The syndicate job stopped writing its health file. Quiet while paused: either the repo's
  //    switch (the workflow then skips its run, so the file stops) or the file itself says so
  //    (a pause by repository variable still runs, and writes `paused: true`).
  const sy = snapshot.syndication;
  if (sy && !sy.paused && syndicationPaused !== true) {
    const age = nowMs - Date.parse(sy.generatedAt);
    if (age >= SYNDICATION_STALE_MS) {
      out.push({
        key: "watchdog:syndication-stale",
        text: `the syndicate job hasn't run for ${Math.floor(age / DAY_MS)} days (health file last written ${day(sy.generatedAt)})`,
      });
    }
  }

  // 2. The weekly data refresh stopped.
  const lastBuildAt = snapshot.archiveHealth?.lastBuildAt;
  if (lastBuildAt) {
    const age = nowMs - Date.parse(lastBuildAt);
    if (age >= DATA_STALE_MS) {
      out.push({
        key: "watchdog:data-stale",
        text: `the data refresh hasn't run for ${Math.floor(age / DAY_MS)} days (last build ${day(lastBuildAt)})`,
      });
    }
  }

  // 3 and 4. Now Spinning. A listener never seen is not set up yet, and absence isn't a fault.
  if (listener.kind === "error") {
    out.push({ key: "watchdog:listener-health-unreadable", text: `couldn't read the Now Spinning listener's health: ${listener.error}` });
  } else if (listener.kind === "ok" && listener.lastSeenAt) {
    const age = nowMs - Date.parse(listener.lastSeenAt);
    if (age >= LISTENER_OFFLINE_MS) {
      out.push({
        key: "watchdog:listener-offline",
        text: `the Now Spinning listener has been offline for ${Math.floor(age / HOUR_MS)} hours (last seen ${day(listener.lastSeenAt)})`,
      });
    } else if (listener.recognizer === "failing") {
      // Only while it's online: an offline listener's last report is old news, and the
      // offline finding already says the more important thing.
      out.push({ key: "watchdog:recognizer-failing", text: "the Now Spinning listener reports its song recognizer failing" });
    }
  }

  // 5. A dashboard source in error two days running. One day is usually a quota or network blip;
  //    two is a broken key.
  if (yesterday) {
    for (const [source, label] of Object.entries(SOURCE_LABELS)) {
      const today = snapshot.sourceStatus[source as keyof DashboardSnapshot["sourceStatus"]];
      const before = yesterday.sourceStatus?.[source as keyof DashboardSnapshot["sourceStatus"]];
      if (today !== "error" || before !== "error") continue;
      const why = snapshot.fetchErrors.find((e) => e.startsWith(`${label} `));
      out.push({
        key: `watchdog:source:${source}`,
        text: `the dashboard's ${label} source has failed two days running${why ? `: ${why}` : ""}`,
      });
    }
  }

  return out;
}

// ──────────────────────────── the fetches ─────────────────────────────

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The repo's syndication kill switch. Anything unreadable is null: unknown never silences an alert. */
export async function fetchSyndicationPaused(): Promise<boolean | null> {
  try {
    const r = await fetch(SYNDICATION_PAUSE_URL, { signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) return false; // no file is the normal, active state
    if (!r.ok) return null;
    const j = (await r.json()) as { paused?: unknown };
    return j.paused === true;
  } catch {
    return null;
  }
}

function readLogCount(x: unknown): PlayLogCount | null {
  const l = x as { playsThisMonth?: unknown; lastPlayDate?: unknown } | null;
  if (!l || typeof l !== "object" || !Number.isInteger(l.playsThisMonth) || (l.playsThisMonth as number) < 0) return null;
  const date = typeof l.lastPlayDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(l.lastPlayDate) ? l.lastPlayDate : null;
  return { playsThisMonth: l.playsThisMonth as number, lastPlayDate: date };
}

export async function probeListener(env: WatchdogEnv): Promise<ListenerProbe> {
  if (!env.NOW_SPINNING_DISPLAY_TOKEN) return { kind: "not_configured" };
  try {
    const r = await fetch(NOW_SPINNING_HEALTH_URL, {
      headers: { Authorization: `Bearer ${env.NOW_SPINNING_DISPLAY_TOKEN}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return { kind: "error", error: `HTTP ${r.status}` };
    const h = (await r.json()) as { lastSeenAt?: unknown; recognizer?: unknown; log?: unknown };
    const probe: ListenerProbe = {
      kind: "ok",
      lastSeenAt: typeof h.lastSeenAt === "string" ? h.lastSeenAt : null,
      recognizer: typeof h.recognizer === "string" ? h.recognizer : null,
    };
    if (h.log !== undefined) probe.log = readLogCount(h.log);
    return probe;
  } catch (e) {
    return { kind: "error", error: msg(e) };
  }
}

// ──────────────────────────── runWatchdog ─────────────────────────────

/**
 * Gather the inputs, apply the rules, and report. The caller wraps this in its own try/catch;
 * every fetch here already turns its own failure into a value, so a throw means a bug.
 */
export async function runWatchdog(
  env: WatchdogEnv,
  snapshot: DashboardSnapshot,
  nowMs: number = Date.now(),
): Promise<{ findings: Finding[]; result: ReportResult }> {
  const yesterdayKey = `dashboard:history:${new Date(Date.parse(snapshot.refreshedAt) - DAY_MS).toISOString().slice(0, 10)}`;
  const [yesterday, syndicationPaused, listener] = await Promise.all([
    env.CONCERTS_DASHBOARD.get(yesterdayKey, "json").catch(() => null) as Promise<DashboardSnapshot | null>,
    fetchSyndicationPaused(),
    probeListener(env),
  ]);
  const findings = watchdogFindings({ snapshot, yesterday, syndicationPaused, listener }, nowMs);
  const result = await report(env, "watchdog", findings, nowMs);
  return { findings, result };
}
