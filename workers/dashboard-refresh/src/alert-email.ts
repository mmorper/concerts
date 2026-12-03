/**
 * Email to the owner, and only the owner (docs/specs/implemented/global-owner-email.md).
 *
 * The `OWNER_EMAIL` binding in wrangler.toml is locked to one recipient and one sender, so a bug or
 * a leaked key can only ever email the owner. The address is a routing address on our own domain;
 * Email Routing forwards it to the owner's inbox, which keeps the inbox out of this public repo.
 *
 * ask-chat and mcp-server get the same small helper in Window 2. This copy is deliberate: this
 * Worker's CI watches only its own folder.
 */

export const OWNER_ADDRESS = "alerts@morperhaus.org";
const FROM: EmailAddress = { name: "Morperhaus Concerts", email: OWNER_ADDRESS };

export const DASHBOARD_URL = "https://concerts.morperhaus.org/dashboard";

/** Collapse every run of whitespace, line breaks included, to one space. */
export function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export interface MailEnv {
  OWNER_EMAIL?: SendEmail;
}

/**
 * Send a plain-text email to the owner. Never throws: returns false, and logs, when the binding is
 * missing or the send fails, so a caller can decide whether to retry later.
 */
export async function sendOwnerEmail(env: MailEnv, rawSubject: string, text: string): Promise<boolean> {
  // A subject is one header line. Finding text reaches it from POST /alert, so a CR or LF in that
  // text must not become a line break (a second header, or a broken one): fold all whitespace.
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
