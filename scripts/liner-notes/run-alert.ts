/**
 * How a liner-notes run tells the outside world what it published.
 *
 * Three listeners, all fed from here so no real run's exit can skip one:
 *
 * 1. `$GITHUB_OUTPUT` → `published=<n>`. The workflow commits first (so the held list is
 *    saved) and then fails the run when this is 0. A red run is what makes GitHub email the
 *    owner, and it is kept as the backup to (3). Four empty Mondays went unnoticed while an
 *    empty run was green with a warning annotation.
 * 2. A `::warning::` annotation on the run, when nothing was published.
 * 3. The owner's email (scripts/utils/owner-alert.ts). One finding when nothing was published,
 *    an empty list when something was. The Worker emails when the finding first appears and
 *    again when it clears, so a run of empty Mondays is one email, not one a week.
 *
 * Only real runs report. A dry run or an analyze-only run never calls this, and
 * neither does a manual `--pick` repair run that matches nothing.
 */

import { appendFileSync } from "fs";
import { reportAlerts, type Finding, type ReportOptions } from "../utils/owner-alert.ts";

/** Stable: the reason goes in the text, so a different reason next week isn't a new alert. */
export const NOTHING_PUBLISHED_KEY = "liner-notes:nothing-published";

export function findingsFor(published: number, reason?: string): Finding[] {
  if (published > 0) return [];
  return [
    {
      key: NOTHING_PUBLISHED_KEY,
      text: `nothing published this run — ${reason ?? "no reason recorded"}`,
    },
  ];
}

export async function reportRun(
  published: number,
  reason?: string,
  options: ReportOptions = {},
): Promise<void> {
  const env = options.env ?? process.env;
  const out = env.GITHUB_OUTPUT;
  if (out) {
    try {
      appendFileSync(out, `published=${published}\n`);
    } catch (e) {
      console.warn("   ⚠️  could not write GITHUB_OUTPUT:", (e as Error).message);
    }
  }

  const findings = findingsFor(published, reason);
  if (findings.length && env.GITHUB_ACTIONS) {
    console.log(`::warning title=No liner note published::Liner notes: ${findings[0].text}`);
  }
  await reportAlerts("liner-notes", findings, options);
}
