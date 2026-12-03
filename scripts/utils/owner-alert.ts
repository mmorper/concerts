/**
 * Report a job's alerts to the owner (docs/specs/implemented/global-owner-email.md).
 *
 * The dashboard-refresh Worker does the emailing. This posts the job's FULL list of current
 * findings to its `POST /alert`, an empty list when all is well. The Worker compares that list
 * with what it emailed last time, and sends one email when an alert starts and one when it clears.
 * So a caller keeps no state, and a list sent every run is how alerts clear.
 *
 * Configured by two GitHub Actions settings:
 *   OWNER_ALERT_URL  a variable: https://concerts-dashboard-refresh.morps.workers.dev/alert
 *   OWNER_ALERT_KEY  a secret: the bearer key the Worker checks
 *
 * It NEVER throws, and never fails a run that otherwise worked. Unset settings, a network
 * error or a refused call are logged, and the run carries on. The alert is not lost: the next
 * run sends the same list, and the Worker retries anything it couldn't email.
 */

export interface Finding {
  /** Stable identity, e.g. "syndication:bluesky:failing". Emails are driven by this. */
  key: string;
  /** What the owner reads. May change from run to run without a new email. */
  text: string;
}

/** The sources POST /alert accepts. The Worker refuses any other. */
export type AlertSource = "syndication" | "liner-notes";

export type ReportOutcome =
  | { status: "not_configured" }
  | { status: "ok"; result: unknown }
  | { status: "refused"; httpStatus: number; body: string }
  | { status: "network_error"; error: string };

export interface ReportOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: Pick<Console, "log" | "warn">;
}

export async function reportAlerts(
  source: AlertSource,
  findings: Finding[],
  options: ReportOptions = {},
): Promise<ReportOutcome> {
  const env = options.env ?? process.env;
  const log = options.log ?? console;
  const url = env.OWNER_ALERT_URL?.trim();
  const key = env.OWNER_ALERT_KEY?.trim();

  try {
    if (!url || !key) {
      // Same posture as before email existed: no destination means log-only, not an error.
      log.warn(`   (OWNER_ALERT_URL / OWNER_ALERT_KEY unset — ${findings.length} alert(s) logged, not reported)`);
      return { status: "not_configured" };
    }

    const doFetch = options.fetchImpl ?? fetch;
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ source, findings }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
    const body = await res.text().catch(() => "");
    if (!res.ok) {
      log.warn(`   ⚠️  owner alert refused: ${res.status} ${body.slice(0, 200)}`);
      return { status: "refused", httpStatus: res.status, body };
    }
    let result: unknown = body;
    try {
      result = JSON.parse(body);
    } catch {
      // The Worker answers JSON; anything else is still a 2xx, so it is logged as text.
    }
    log.log(`   ✓ owner alert reported (${source}, ${findings.length} open): ${body.slice(0, 200)}`);
    return { status: "ok", result };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    log.warn(`   ⚠️  owner alert not reported: ${error}`);
    return { status: "network_error", error };
  }
}
