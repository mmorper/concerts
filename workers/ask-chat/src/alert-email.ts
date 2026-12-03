/**
 * Email to the owner, and only the owner (docs/specs/implemented/global-owner-email.md).
 *
 * The `OWNER_EMAIL` binding in wrangler.toml is locked to one recipient and one sender, so a bug
 * can only ever email the owner. The address is a routing address on our own domain; Email Routing
 * forwards it to the owner's inbox, which keeps the inbox out of this public repo.
 *
 * A deliberate copy of workers/dashboard-refresh/src/alert-email.ts: each Worker's CI watches only
 * its own folder, so a shared file would change one Worker without testing the others.
 */

export const OWNER_ADDRESS = "alerts@morperhaus.org";
const FROM: EmailAddress = { name: "Morperhaus Concerts", email: OWNER_ADDRESS };

/** Collapse every run of whitespace, line breaks included, to one space. */
export function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export interface MailEnv {
  OWNER_EMAIL?: SendEmail;
}

/**
 * Send a plain-text email to the owner. Never throws: returns false, and logs, when the binding is
 * missing or the send fails, so a caller can decide whether to latch or retry.
 */
export async function sendOwnerEmail(env: MailEnv, rawSubject: string, text: string): Promise<boolean> {
  // A subject is one header line: fold every line break so nothing can add a header.
  const subject = oneLine(rawSubject);
  if (!env.OWNER_EMAIL) {
    console.warn(`owner email not configured; not sent: ${subject}`);
    return false;
  }
  try {
    await env.OWNER_EMAIL.send({ from: FROM, to: OWNER_ADDRESS, subject, text });
    return true;
  } catch (e) {
    console.error(`owner email send failed: ${subject}`, e);
    return false;
  }
}
