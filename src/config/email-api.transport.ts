interface EmailAddress {
  email: string;
  name?: string;
}

interface EmailApiResponse {
  success?: boolean;
  message_ids?: string[];
  [key: string]: unknown;
}

/**
 * Parse a nodemailer address (string or object) into { email, name } format
 */
function parseAddress(addr: unknown): EmailAddress | null {
  if (!addr) return null;

  if (typeof addr === 'string') {
    const match = addr.match(/^(.+?)\s*<(.+?)>$/);
    if (match) return { name: match[1].trim(), email: match[2].trim() };
    return { email: addr.trim() };
  }

  if (typeof addr === 'object' && addr !== null) {
    const obj = addr as Record<string, string>;
    if (obj.address) {
      return { email: obj.address, ...(obj.name && { name: obj.name }) };
    }
  }

  return null;
}

/**
 * Parse recipients (string, object, or array) into EmailAddress array
 */
function parseRecipients(to: unknown): EmailAddress[] {
  if (!to) return [];
  const items = Array.isArray(to) ? to : [to];
  return items.map(parseAddress).filter((a): a is EmailAddress => a !== null);
}

interface EmailApiTransportOptions {
  /** Full URL of the email send API endpoint */
  apiEndpoint: string;
  /** Bearer token for API authentication */
  apiKey: string;
}

/**
 * Generic email API transport for nodemailer
 *
 * Sends emails via an HTTP API (port 443) instead of SMTP (port 587/2525).
 * This bypasses outbound SMTP port restrictions on cloud providers
 * (e.g. DigitalOcean, AWS, GCP).
 *
 * Compatible with any email API that accepts:
 *   POST { from: { email, name }, to: [{ email }], subject, html, text }
 *   with Bearer token auth (e.g. Mailtrap, SendGrid, Postmark).
 *
 * Works as a drop-in replacement within @nestjs-modules/mailer —
 * template compilation (HandlebarsAdapter) runs before this transport,
 * so mail.data.html is already the rendered template output.
 */
export class EmailApiTransport {
  readonly name = 'EmailApi';
  readonly version = '1.0.0';

  private readonly apiEndpoint: string;
  private readonly apiKey: string;

  constructor(options: EmailApiTransportOptions) {
    this.apiEndpoint = options.apiEndpoint;
    this.apiKey = options.apiKey;
  }

  send(
    mail: { data: Record<string, unknown> },
    callback: (err: Error | null, info?: Record<string, unknown>) => void,
  ): void {
    const { from, to, subject, html, text } = mail.data;

    const fromAddr = parseAddress(from);
    if (!fromAddr) {
      return callback(new Error('EmailApiTransport: missing "from" address'));
    }

    const toAddrs = parseRecipients(to);
    if (toAddrs.length === 0) {
      return callback(new Error('EmailApiTransport: missing "to" address'));
    }

    const body = {
      from: fromAddr,
      to: toAddrs,
      subject,
      ...(typeof html === 'string' && { html }),
      ...(typeof text === 'string' && { text }),
    };

    fetch(this.apiEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
      .then(async (response) => {
        const data = (await response.json()) as EmailApiResponse;

        if (response.ok) {
          callback(null, {
            messageId: data.message_ids?.[0] ?? '',
            accepted: toAddrs.map((a) => a.email),
            rejected: [],
            response: JSON.stringify(data),
            envelope: {
              from: fromAddr.email,
              to: toAddrs.map((a) => a.email),
            },
          });
        } else {
          callback(new Error(`Email API error (${response.status}): ${JSON.stringify(data)}`));
        }
      })
      .catch((err: Error) => callback(err));
  }
}
