/**
 * Is the archive still posting, and if not, since when?
 *
 * Silent token death is the defining failure mode of an unattended system
 * (#337). Instagram's 60-day refresh and X's rotating tokens both fail quietly;
 * so does a workflow that simply stops being scheduled. The syndicate job has
 * already gone silent twice — five consecutive nights from 28 August (#451), and
 * again on 5 September — and both were found by someone happening to look.
 *
 * ONE NUMBER MAKES THAT OBVIOUS: the last time each channel accepted a post.
 * A timestamp that stops moving is a dead credential, a dead workflow or a dead
 * channel, and it does not matter which until you know it happened.
 *
 * ── Why this is not derivable from the ledger alone ──────────────────────────
 *
 * The ledger records `posted`, `seeded` and `retracted`. It deliberately records
 * NOTHING for a failure: "the ledger records nothing; a retry resumes only that
 * channel". That is correct for idempotency — a failed pair must stay retryable
 * — but it means the ledger can say when a channel last succeeded and can never
 * say that it has been failing since.
 *
 * So failures come from the run summary and are CARRIED FORWARD in this file.
 * A run that fails writes the error; a run that succeeds clears it. Without the
 * carry-forward, the record of a failure would live only in an Actions log that
 * expires, which is how both silences went unnoticed.
 */

import type { Channel, LedgerEntry, SyndicationLedger } from "./types.ts";
import { reportAlerts, type Finding } from "../utils/owner-alert.ts";

export interface ChannelHealth {
  channel: Channel;
  /** Last time this channel accepted a post. The token-death signal. */
  lastSuccessAt?: string;
  /** Posts this channel has ever accepted. */
  postedCount: number;
  /** Runs in a row that failed on this channel. Reset by any success. */
  consecutiveFailures: number;
  lastError?: string;
  lastErrorAt?: string;
}

export interface SyndicationHealth {
  version: 1;
  generatedAt: string;
  /** When a run last reached the point of writing this file — alive or not. */
  lastRunAt?: string;
  paused: boolean;
  pausedReason?: string;
  ledger: { total: number; posted: number; seeded: number; retracted: number };
  channels: ChannelHealth[];
  /**
   * Runs in a row that had candidates, posted nothing, and lost at least one to
   * the claim check. Every channel is healthy in that state — nothing reached a
   * platform to fail — which is how 9–10 October 2026 read as a clean bill of
   * health while nothing posted. Reset by any post.
   */
  consecutiveBlockedRuns?: number;
}

/** What `deriveHealth` needs from a run. A subset of `RunSummary`, so tests need no run. */
export interface HealthRunInput {
  posted: Array<{ slug: string; channel: Channel }>;
  failed: Array<{ slug: string; channel: Channel; error: string }>;
  /** Candidates this run dropped at the claim check. */
  blocked?: number;
}

/**
 * Merge the durable ledger with this run's outcome and the previous file.
 *
 * `previous` is what carries a failure across runs. `now` is injected so the
 * output is reproducible and the tests do not move with the wall clock.
 */
export function deriveHealth(
  ledger: SyndicationLedger,
  options: {
    channels: readonly Channel[];
    previous?: SyndicationHealth;
    run?: HealthRunInput;
    paused?: { paused: boolean; reason?: string };
    now: string;
  }
): SyndicationHealth {
  const { channels, previous, run, paused, now } = options;

  const counts = { total: ledger.entries.length, posted: 0, seeded: 0, retracted: 0 };
  for (const e of ledger.entries) {
    if (e.status === "posted") counts.posted++;
    else if (e.status === "seeded") counts.seeded++;
    else if (e.status === "retracted") counts.retracted++;
  }

  const prevByChannel = new Map((previous?.channels ?? []).map((c) => [c.channel, c]));

  const health: ChannelHealth[] = channels.map((channel) => {
    const rows = ledger.entries.filter(
      (e: LedgerEntry) => e.platform === channel && e.status === "posted" && e.postedAt
    );
    const lastSuccessAt = rows
      .map((e) => e.postedAt as string)
      .sort()
      .pop();

    const prev = prevByChannel.get(channel);
    const succeededThisRun = (run?.posted ?? []).some((p) => p.channel === channel);
    const failure = (run?.failed ?? []).find((f) => f.channel === channel);

    // A success clears the failure record outright. Anything less than that and
    // an old error would outlive the problem it described, which is worse than
    // no record at all — it sends you looking for a fault that is already fixed.
    if (succeededThisRun) {
      return { channel, lastSuccessAt, postedCount: rows.length, consecutiveFailures: 0 };
    }
    if (failure) {
      return {
        channel,
        lastSuccessAt,
        postedCount: rows.length,
        consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
        lastError: failure.error,
        lastErrorAt: now,
      };
    }
    // Neither posted nor failed: a quiet run with nothing due. Carry the record.
    return {
      channel,
      lastSuccessAt,
      postedCount: rows.length,
      consecutiveFailures: prev?.consecutiveFailures ?? 0,
      lastError: prev?.lastError,
      lastErrorAt: prev?.lastErrorAt,
    };
  });

  // Posted → clear. Blocked and posted nothing → one more. Nothing due at all →
  // carry it: a quiet day does not unblock anything.
  const consecutiveBlockedRuns = (run?.posted.length ?? 0) > 0
    ? 0
    : (run?.blocked ?? 0) > 0
      ? (previous?.consecutiveBlockedRuns ?? 0) + 1
      : (previous?.consecutiveBlockedRuns ?? 0);

  return {
    version: 1,
    generatedAt: now,
    lastRunAt: now,
    paused: paused?.paused ?? false,
    pausedReason: paused?.reason,
    ledger: counts,
    channels: health,
    consecutiveBlockedRuns,
  };
}

/**
 * Channels that warrant waking somebody, as findings for the owner's email.
 *
 * Two independent triggers, because the two silences had different shapes: one
 * channel erroring while the other posts, and everything going quiet at once.
 *
 * Each finding has a STABLE `key` and a `text` that may change from day to day
 * ("quiet for 11 days", then 12). The dashboard Worker emails when a key first
 * appears and when it disappears, never because the text moved. So a key must
 * never carry a count or a date (scripts/utils/owner-alert.ts).
 *
 * PAUSED IS NOT QUIET. A paused channel posts nothing on purpose, so it never
 * starts a "nothing posted" alert. A failing channel's alert is left alone: a
 * paused channel neither posts nor fails, so its failure count carries forward
 * and the alert stays open until a real post clears it. `health.paused` (the
 * global switch) covers every channel; `pausedChannels` names the ones stopped
 * on their own.
 */
export function alertsFor(
  health: SyndicationHealth,
  options: { now: string; quietDays?: number; pausedChannels?: readonly string[] }
): Finding[] {
  const quietDays = options.quietDays ?? 10;
  const paused = new Set(options.pausedChannels ?? []);
  const out: Finding[] = [];

  // Two, not one: a single blocked run is the claim check doing its job.
  const blocked = health.consecutiveBlockedRuns ?? 0;
  if (blocked >= 2) {
    out.push({
      key: "syndication:claim-check-blocked",
      // Says what happened and no more. The old wording, "every candidate blocked", read as
      // if the whole queue had failed when one note had, and the rest were waiting for their days.
      text: `the claim check held back a note that was due, on ${blocked} runs in a row, and nothing went out on those runs`,
    });
  }

  for (const c of health.channels) {
    if (c.consecutiveFailures > 0) {
      out.push({
        key: `syndication:${c.channel}:failing`,
        text: `${c.channel}: ${c.consecutiveFailures} failed run(s) in a row — ${c.lastError ?? "no error recorded"}`,
      });
      continue;
    }
    // A channel that has NEVER posted is not yet a fault — it may not be live.
    if (!c.lastSuccessAt) continue;
    if (health.paused || paused.has(c.channel)) continue;
    const days = Math.floor(
      (Date.parse(options.now) - Date.parse(c.lastSuccessAt)) / 86_400_000
    );
    if (days >= quietDays) {
      out.push({
        key: `syndication:${c.channel}:quiet`,
        text: `${c.channel}: nothing posted for ${days} days (last ${c.lastSuccessAt.slice(0, 10)})`,
      });
    }
  }
  return out;
}

/**
 * Whether a run may report its alerts to the owner, and if not, why.
 *
 * - A dry run touches no state, and an empty list from it would clear real alerts.
 * - A run limited with --channels sees only those channels, so its list would
 *   read every other channel's open alert as cleared.
 */
export function alertReportMode(
  run: { dryRun: boolean; channels: readonly Channel[] },
  allChannels: readonly Channel[]
): "report" | "dry-run" | "limited" {
  if (run.dryRun) return "dry-run";
  if (!allChannels.every((c) => run.channels.includes(c))) return "limited";
  return "report";
}

/**
 * Log this run's alerts and, when the run may report, send the FULL list to the
 * owner's email, an empty one when all is well: that is how an alert clears.
 * The dashboard Worker emails only when one starts or clears.
 *
 * `report` is injectable so the guard is tested where it is used, not only in
 * `alertReportMode`. Returns what it decided, for the same reason.
 */
export async function reportHealthAlerts(
  health: SyndicationHealth,
  options: {
    now: string;
    run: { dryRun: boolean; channels: readonly Channel[] };
    allChannels: readonly Channel[];
    pausedChannels?: readonly string[];
    /** Findings from outside the health file: scheduled videos that did not go out. */
    extra?: readonly Finding[];
    report?: (source: "syndication", findings: Finding[]) => Promise<unknown>;
  }
): Promise<{ mode: ReturnType<typeof alertReportMode>; alerts: Finding[] }> {
  const alerts = [...alertsFor(health, { now: options.now, pausedChannels: options.pausedChannels }), ...(options.extra ?? [])];
  for (const a of alerts) console.warn(`   🔔 ${a.text}`);
  const mode = alertReportMode(options.run, options.allChannels);
  if (mode !== "report") {
    console.warn(`   (${mode} run — alerts logged, not reported)`);
    return { mode, alerts };
  }
  await (options.report ?? reportAlerts)("syndication", alerts);
  return { mode, alerts };
}
