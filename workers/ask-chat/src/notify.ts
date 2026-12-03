// Spend tripwire email (spec §"Detection = the remedy"; owner email: docs/specs/implemented/global-owner-email.md).
// When committed spend crosses a budget milestone, email the owner with a link to /ask/admin, so
// alert and fix are one tap apart.
//
// THREE milestones — 50% / 75% / 100% of the daily cap — each fires AT MOST ONCE PER DAY (a
// per-threshold KV latch keyed on the UTC day) so you get a heads-up well before the cap, a
// warning, and the hard stop, without a busy day flooding the inbox. We fire only the HIGHEST
// crossed-but-unlatched milestone per turn, so a single big jump (0 → 100%) sends one "100%"
// email, not three.
//
// The latch is written AFTER a successful send. Written before, a failed send would lose that
// milestone for the rest of the day. The cost of the other order is a possible duplicate when two
// turns cross the same line at once, which is the better failure.
//
// Spend emails skip the dashboard Worker's start/clear tracking: they already latch per milestone
// per day, and they reset at midnight UTC by design.

import { sendOwnerEmail } from "./alert-email.js";
import type { Env, SpendStatus } from "./types.js";

export const ADMIN_URL = "https://concerts.morperhaus.org/api/ask/admin";

// Ascending. The highest crossed-but-unlatched one is the alert we send.
export const THRESHOLDS = [0.5, 0.75, 1.0] as const;
const LATCH_TTL = 60 * 60 * 36;

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

export function tripwireEmail(pct: number, status: SpendStatus): { subject: string; text: string } {
  const spent = usd(status.committedMicroUsd);
  const cap = usd(status.capMicroUsd);
  const subject =
    pct >= 100
      ? `Morperhaus Concerts: Ask spent today's budget (${spent})`
      : `Morperhaus Concerts: Ask at ${pct}% of today's budget (${spent} of ${cap})`;
  const what =
    pct >= 100
      ? "Ask the Archive has spent today's budget and will refuse new questions until midnight UTC."
      : `Ask the Archive has spent ${pct}% of today's budget.`;
  const text = [
    what,
    "",
    `Spent today: ${spent} of ${cap} (${status.day}, UTC).`,
    "",
    `Manage it: ${ADMIN_URL}`,
  ].join("\n");
  return { subject, text };
}

/** Runs in the background (ctx.waitUntil). Never throws. */
export async function maybeTripwire(env: Env, status: SpendStatus): Promise<void> {
  const crossed = THRESHOLDS.filter((t) => status.fraction >= t);
  if (crossed.length === 0) return;
  const milestone = crossed[crossed.length - 1]; // highest crossed
  const pct = Math.round(milestone * 100);

  const latchKey = `tripwire:${status.day}:${pct}`;
  try {
    if (await env.ASK_CONTROL.get(latchKey)) return; // this milestone already sent today
  } catch (e) {
    console.error("tripwire latch read failed", e);
    // fall through — better to risk a duplicate alert than to miss one
  }

  console.warn(`ask spend tripwire: crossed ${pct}% of daily cap (${usd(status.committedMicroUsd)})`);
  const { subject, text } = tripwireEmail(pct, status);
  if (!(await sendOwnerEmail(env, subject, text))) return; // unlatched: the next turn tries again

  try {
    await env.ASK_CONTROL.put(latchKey, "1", { expirationTtl: LATCH_TTL });
  } catch (e) {
    console.error("tripwire latch write failed", e);
  }
}
