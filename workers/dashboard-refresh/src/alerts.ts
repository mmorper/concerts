/**
 * Owner alerts: email when a problem starts and when it clears, never on every run.
 * Spec: docs/specs/implemented/global-owner-email.md ("Open-alert tracking", "POST /alert").
 *
 * A caller (a GitHub Actions job through POST /alert, or this Worker's own daily check) sends its
 * FULL list of current findings every time, an empty list when all is well. KV keeps the list that
 * was last emailed, per source. The difference is the email: a key that is new has started, a key
 * that has gone has cleared, and a key in both says nothing. That makes callers stateless, and it
 * is why a dead token emails once rather than every morning.
 */

import { DASHBOARD_URL, oneLine, sendOwnerEmail, type MailEnv } from "./alert-email.js";

export interface Finding {
  /** Stable identity, e.g. "syndication:bluesky:failing". The email is driven by this. */
  key: string;
  /** What the owner reads. May change from run to run ("quiet for 11 days") without re-sending. */
  text: string;
}

export interface OpenFinding extends Finding {
  /** When it started (ISO), so a "cleared" line can say how long it lasted. */
  since: string;
}

/** Who may report. POST /alert accepts the first two; "watchdog" is this Worker's own daily check. */
export const ALERT_SOURCES = ["syndication", "liner-notes", "watchdog"] as const;
export type AlertSource = (typeof ALERT_SOURCES)[number];
export const EXTERNAL_SOURCES: readonly AlertSource[] = ["syndication", "liner-notes"];

/** At most this many alert emails a day. Past it, alerts are logged and one notice says so. */
export const DAILY_CAP = 20;

export const LIMITS = { findings: 50, keyChars: 200, textChars: 500, bodyBytes: 32 * 1024 } as const;

export interface AlertEnv extends MailEnv {
  CONCERTS_DASHBOARD: KVNamespace;
  /** Bearer key for POST /alert. Unset → the endpoint refuses everything (fails closed). */
  OWNER_ALERT_KEY?: string;
}

const openKey = (source: string) => `alerts:open:${source}`;
const sentKey = (day: string) => `alerts:sent:${day}`;
const DAY_TTL = 60 * 60 * 48;

// ──────────────────────────── pure helpers (unit-tested) ─────────────────────────────

/** Compare what was open with what is true now. Unchanged keys keep their start time, take the new text. */
export function diffFindings(
  open: OpenFinding[],
  now: Finding[],
  nowIso: string,
): { started: Finding[]; cleared: OpenFinding[]; next: OpenFinding[] } {
  const current = new Map<string, Finding>();
  for (const f of now) current.set(f.key, f); // a repeated key: the last one wins
  const before = new Map(open.map((o) => [o.key, o]));
  const started = [...current.values()].filter((f) => !before.has(f.key));
  const cleared = open.filter((o) => !current.has(o.key));
  const next = [...current.values()].map((f) => ({ ...f, since: before.get(f.key)?.since ?? nowIso }));
  return { started, cleared, next };
}

/** "Tue 2 Dec", in UTC. */
export function shortDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

const LABEL: Record<AlertSource, string> = {
  syndication: "Syndication",
  "liner-notes": "Liner notes",
  watchdog: "Daily check",
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function composeAlertEmail(
  source: AlertSource,
  started: Finding[],
  cleared: OpenFinding[],
): { subject: string; text: string } {
  const label = LABEL[source];
  let subject: string;
  if (started.length === 1 && cleared.length === 0) subject = `${label}: ${started[0].text}`;
  else if (started.length === 0 && cleared.length === 1) subject = `${label} cleared: ${cleared[0].text}`;
  else {
    const parts = [];
    if (started.length) parts.push(`${started.length} new`);
    if (cleared.length) parts.push(`${cleared.length} cleared`);
    subject = `${label}: ${parts.join(", ")}`;
  }

  const lines: string[] = [];
  if (started.length) {
    lines.push("STARTED", ...started.map((f) => `- ${f.text}`), "");
  }
  if (cleared.length) {
    lines.push("CLEARED", ...cleared.map((f) => `- ${f.text} (since ${shortDay(f.since)})`), "");
  }
  lines.push(`Dashboard: ${DASHBOARD_URL}`);
  return { subject: clip(`Morperhaus Concerts: ${subject}`, 150), text: lines.join("\n") };
}

/** Validate a POST /alert body. Returns the parsed report, or a reason it was refused. */
export function parseReport(raw: unknown): { source: AlertSource; findings: Finding[] } | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "body must be a JSON object" };
  const { source, findings } = raw as { source?: unknown; findings?: unknown };
  if (typeof source !== "string" || !EXTERNAL_SOURCES.includes(source as AlertSource)) {
    return { error: `source must be one of: ${EXTERNAL_SOURCES.join(", ")}` };
  }
  if (!Array.isArray(findings)) return { error: "findings must be an array (empty when all is well)" };
  if (findings.length > LIMITS.findings) return { error: `at most ${LIMITS.findings} findings` };
  const out: Finding[] = [];
  for (const f of findings) {
    const { key, text } = (f ?? {}) as { key?: unknown; text?: unknown };
    if (typeof key !== "string" || !key || key.length > LIMITS.keyChars) {
      return { error: `each finding needs a key of 1–${LIMITS.keyChars} characters` };
    }
    // A finding is one line in the email: fold line breaks, so a caller can't fake extra lines.
    const line = typeof text === "string" ? oneLine(text) : "";
    if (!line) return { error: "each finding needs a text" };
    out.push({ key, text: clip(line, LIMITS.textChars) });
  }
  return { source: source as AlertSource, findings: out };
}

/**
 * Equal-time comparison for the bearer key. Both sides are hashed first, so the loop always runs
 * over 32 bytes and the key's length doesn't leak either.
 */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ──────────────────────────── report() ─────────────────────────────

export type ReportResult =
  | { status: "unchanged"; open: number }
  | { status: "sent"; started: number; cleared: number; open: number }
  | { status: "send_failed" }
  | { status: "capped" };

/**
 * Compare a source's current findings with what was last emailed, and email the difference.
 *
 * Open state is written ONLY after a successful send. A failed or capped send leaves KV as it was,
 * so the next report finds the same difference and tries again. Nothing is lost.
 */
export async function report(
  env: AlertEnv,
  source: AlertSource,
  findings: Finding[],
  nowMs: number = Date.now(),
): Promise<ReportResult> {
  const nowIso = new Date(nowMs).toISOString();
  const open = ((await env.CONCERTS_DASHBOARD.get(openKey(source), "json")) as OpenFinding[] | null) ?? [];
  const { started, cleared, next } = diffFindings(open, findings, nowIso);

  if (started.length === 0 && cleared.length === 0) {
    // Same problems as before. Keep the newest wording for the weekly "still open" list; no email.
    // (No starts or clears means `next` holds exactly the open keys, so only the wording can differ.)
    if (next.some((n) => n.text !== open.find((o) => o.key === n.key)?.text)) {
      await writeOpen(env, source, next);
    }
    return { status: "unchanged", open: next.length };
  }

  // Daily cap. A KV counter is not atomic, so two reports in the same second could both slip under
  // it; at this volume (a handful a day) that is an acceptable trade for not needing a DO.
  const day = nowIso.slice(0, 10);
  const sentToday = Number((await env.CONCERTS_DASHBOARD.get(sentKey(day))) ?? 0);
  if (sentToday >= DAILY_CAP) {
    console.warn(`owner alert held (daily cap ${DAILY_CAP}): ${source} +${started.length} -${cleared.length}`);
    if (sentToday === DAILY_CAP) {
      const ok = await sendOwnerEmail(
        env,
        "Morperhaus Concerts: alert limit reached for today",
        `${DAILY_CAP} alert emails have gone out today, so further alerts are held until tomorrow (UTC). ` +
          `They aren't lost: each one is retried on its source's next report.\n\nDashboard: ${DASHBOARD_URL}`,
      );
      if (ok) await env.CONCERTS_DASHBOARD.put(sentKey(day), String(DAILY_CAP + 1), { expirationTtl: DAY_TTL });
    }
    return { status: "capped" };
  }

  const { subject, text } = composeAlertEmail(source, started, cleared);
  if (!(await sendOwnerEmail(env, subject, text))) return { status: "send_failed" };

  await writeOpen(env, source, next);
  await env.CONCERTS_DASHBOARD.put(sentKey(day), String(sentToday + 1), { expirationTtl: DAY_TTL });
  return { status: "sent", started: started.length, cleared: cleared.length, open: next.length };
}

async function writeOpen(env: AlertEnv, source: AlertSource, next: OpenFinding[]): Promise<void> {
  if (next.length === 0) await env.CONCERTS_DASHBOARD.delete(openKey(source));
  else await env.CONCERTS_DASHBOARD.put(openKey(source), JSON.stringify(next));
}

// ──────────────────────────── POST /alert ─────────────────────────────

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * POST /alert — how GitHub Actions jobs report. `Authorization: Bearer <OWNER_ALERT_KEY>`,
 * body `{ source, findings: [{ key, text }] }`. Fails closed: no key configured → 503 for everyone.
 */
export async function handleAlertPost(request: Request, env: AlertEnv): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!env.OWNER_ALERT_KEY) return json({ error: "not configured" }, 503);

  const auth = request.headers.get("Authorization") ?? "";
  const presented = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!presented || !(await sameSecret(presented, env.OWNER_ALERT_KEY))) {
    return json({ error: "unauthorized" }, 401);
  }

  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (declared > LIMITS.bodyBytes) return json({ error: "body too large" }, 413);
  const body = await request.text();
  if (new TextEncoder().encode(body).length > LIMITS.bodyBytes) return json({ error: "body too large" }, 413);

  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return json({ error: "body is not JSON" }, 400);
  }
  const parsed = parseReport(raw);
  if ("error" in parsed) return json({ error: parsed.error }, 400);

  const result = await report(env, parsed.source, parsed.findings);
  return json(result, result.status === "send_failed" ? 502 : 200);
}
