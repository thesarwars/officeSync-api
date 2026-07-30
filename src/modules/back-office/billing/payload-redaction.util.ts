/**
 * Redacts a raw Stripe event (as stored in `billing_history.payload`) into a small,
 * allow-listed projection safe to return from the back-office billing-event monitor
 * (EPIC-06, STORY-032).
 *
 * `billing_history.payload` holds the **entire** Stripe event, which routinely includes
 * customer emails, billing addresses, partial card metadata, and `*_secret` fields
 * (see R-13 in EPIC-06). This is a pure function — no DB, no I/O — so it is unit-tested
 * in isolation and applied at the service boundary: the caller must parse the `text`
 * column into `unknown` first and never assign the raw string/object onto a response DTO,
 * even transiently, so a future refactor can't accidentally serialize it.
 *
 * Design: **allow-list, not deny-list** (STORY-032 AC). Unknown keys are dropped by
 * default so a new Stripe API version can't leak a field nobody has thought about yet.
 * On top of the allow-list, any key matching `SECRET_KEY_PATTERN` is neutralized to
 * `"[redacted]"` wherever it appears (even if it would otherwise have been dropped as
 * unknown) — a defense-in-depth net so a secret-shaped key is never silently missed.
 */

const MAX_PROJECTION_BYTES = 32 * 1024; // 32 KB, per STORY-032 AC
const MAX_DEPTH = 25; // Stripe events are shallow in practice; this only guards pathological input.
const MAX_ARRAY_ITEMS = 100; // bound how much of a large array (e.g. invoice line items) we walk

/** Matches secret-shaped keys at any depth, regardless of the allow-list. */
const SECRET_KEY_PATTERN = /secret|client_secret|token|signature|password|api_key|fingerprint/i;

/**
 * Keys whose value is an email address — masked, not dropped, per STORY-032 AC.
 * `customer_email` covers the snapshot field Stripe puts directly on Invoice/Checkout
 * Session objects, not just the Customer object's own `email`.
 */
const EMAIL_KEYS = new Set(['email', 'customer_email', 'receipt_email', 'billing_email']);

/**
 * Contact PII that support doesn't need verbatim — replaced with `"[redacted]"` wholesale
 * (never traversed, even though some of these are themselves objects, e.g. `address`).
 * `customer_name`/`customer_phone`/`customer_address` cover Invoice's own snapshot fields.
 */
const PII_REDACT_KEYS = new Set([
  'name',
  'address',
  'phone',
  'customer_name',
  'customer_phone',
  'customer_address',
  'shipping',
]);

/** The only fields kept on a card object, per STORY-032 AC. Everything else on it is dropped. */
const CARD_ALLOWED_KEYS = new Set(['brand', 'last4', 'exp_month', 'exp_year']);

/**
 * The fields the monitor actually needs (STORY-032 AC #1): ids, object type, status,
 * amounts/currency, period boundaries, plan/price ids, invoice numbers and hosted/PDF
 * URLs, `previous_attributes` (walked with this same allow-list), `livemode`, `created`.
 * Applied recursively by key *name*, not by path — Stripe reuses names like `id`/`amount`/
 * `currency`/`status` at every nesting level, and a flat allow-list keeps this maintainable
 * without hand-modeling every Stripe object shape. `EMAIL_KEYS`/`PII_REDACT_KEYS` are
 * included here too since they must reach the redaction/masking step rather than being
 * dropped as unknown.
 */
const ALLOWED_KEYS = new Set<string>([
  // event envelope
  'id',
  'object',
  'type',
  'created',
  'livemode',
  'data',
  'previous_attributes',
  // status / lifecycle
  'status',
  'current_period_start',
  'current_period_end',
  'period_start',
  'period_end',
  'trial_end',
  'cancel_at',
  'cancel_at_period_end',
  'canceled_at',
  'ended_at',
  // amounts + currency (never summed here — this is a per-event projection, not an aggregate)
  'amount',
  'amount_due',
  'amount_paid',
  'amount_captured',
  'amount_refunded',
  'amount_remaining',
  'currency',
  // plan / price / product
  'plan',
  'price',
  'plan_id',
  'price_id',
  'product',
  'quantity',
  'interval',
  'interval_count',
  // invoice-specific
  'number',
  'invoice_pdf',
  'hosted_invoice_url',
  'billing_reason',
  'collection_method',
  'next_payment_attempt',
  // linked object references (kept as ids or further-projected sub-objects)
  'customer',
  'subscription',
  'invoice',
  'charge',
  'payment_intent',
  'latest_invoice',
  'card',
  // failure diagnostics — the whole point of a monitor
  'failure_code',
  'failure_message',
  'outcome',
  'reason',
  // contact PII (masked/redacted below, not shown verbatim)
  ...EMAIL_KEYS,
  ...PII_REDACT_KEYS,
]);

export interface RedactedStripePayload {
  payload: unknown;
  truncated: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function maskEmail(value: unknown): string {
  if (typeof value !== 'string') return '[redacted]';
  const at = value.indexOf('@');
  if (at <= 0 || at === value.length - 1) return '[redacted]';
  return `${value.charAt(0)}***${value.slice(at)}`;
}

function projectCard(card: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of CARD_ALLOWED_KEYS) {
    if (Object.hasOwn(card, key)) {
      const value = card[key];
      out[key] = typeof value === 'object' ? '[redacted]' : value; // card fields are scalars; guard anyway
    }
  }
  return out;
}

/**
 * Projects a single value that has already been decided "kept" by key. Recurses into
 * objects/arrays under the same allow-list; primitives pass through as-is.
 */
function projectValue(value: unknown, depth: number, seen: Set<object>): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;

  if (depth > MAX_DEPTH) return '[max-depth]';
  if (seen.has(value)) return '[circular]';

  if (Array.isArray(value)) {
    seen.add(value);
    try {
      return value.slice(0, MAX_ARRAY_ITEMS).map((item) => projectValue(item, depth + 1, seen));
    } finally {
      seen.delete(value);
    }
  }

  // `value` is a non-null, non-array `object` here; `Record<string, unknown>` is the same
  // shape with an index signature TS needs for the `Object.entries`/keyed-access below.
  return projectObject(value as Record<string, unknown>, depth, seen);
}

function projectObject(obj: Record<string, unknown>, depth: number, seen: Set<object>): Record<string, unknown> {
  if (depth > MAX_DEPTH) return { object: '[max-depth]' };
  if (seen.has(obj)) return { object: '[circular]' };

  seen.add(obj);
  try {
    const out: Record<string, unknown> = {};

    for (const [key, rawValue] of Object.entries(obj)) {
      // `JSON.parse` creates `__proto__` as an ordinary own property, and `Object.entries`
      // returns it — but `out[key] = …` on a plain object invokes the `__proto__` setter and
      // reassigns the output's prototype instead of adding a key. Skipped outright: no Stripe
      // field is named this, and letting it through corrupts the object being built.
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }

      // Defense-in-depth: a secret-shaped key is neutralized wherever it appears, allow-listed or not.
      if (SECRET_KEY_PATTERN.test(key)) {
        out[key] = '[redacted]';
        continue;
      }

      // A card object is reduced to brand/last4/exp regardless of which key holds it —
      // the literal `card` key (e.g. `payment_method_details.card`) and an expanded
      // object that self-identifies as `object: 'card'` (e.g. a customer's
      // `default_source`) both qualify, even if the holding key isn't itself allow-listed.
      if (isPlainObject(rawValue) && (key === 'card' || rawValue.object === 'card')) {
        out[key] = projectCard(rawValue);
        continue;
      }

      if (EMAIL_KEYS.has(key)) {
        out[key] = maskEmail(rawValue);
        continue;
      }

      if (PII_REDACT_KEYS.has(key)) {
        out[key] = '[redacted]';
        continue;
      }

      if (!ALLOWED_KEYS.has(key)) {
        continue; // unknown key — dropped by default (allow-list, not deny-list)
      }

      out[key] = projectValue(rawValue, depth + 1, seen);
    }

    return out;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Drops top-level keys, largest first, until the serialized projection fits the cap.
 *
 * The obvious alternative — clipping the serialized JSON string at a byte offset — produces
 * **invalid JSON** (`{"id":"evt_1","data":{"object":{"amo`), can split a multi-byte UTF-8
 * character into a replacement char, and changes `payload` from an object into a string, so the
 * response shape would depend on the payload's size. STORY-036 renders this in a `<pre>` and
 * STORY-033 types a client against it, so the shape has to be stable. Dropping whole keys keeps
 * the result parseable and tells the caller what went missing.
 */
function fitWithinCap(projected: Record<string, unknown>, maxBytes: number): Record<string, unknown> {
  const entries = Object.entries(projected).map(([key, value]) => ({
    key,
    value,
    bytes: Buffer.byteLength(JSON.stringify(value) ?? 'null', 'utf8'),
  }));
  // Largest first, so the fewest keys are sacrificed.
  entries.sort((a, b) => b.bytes - a.bytes);

  const kept = new Map(entries.map((entry) => [entry.key, entry.value]));
  const dropped: string[] = [];

  for (const entry of entries) {
    if (Buffer.byteLength(JSON.stringify(Object.fromEntries(kept)) ?? 'null', 'utf8') <= maxBytes) break;
    kept.delete(entry.key);
    dropped.push(entry.key);
  }

  const out = Object.fromEntries(kept);
  out._truncatedKeys = dropped;
  return out;
}

/**
 * Pure function: redacts a raw, already-`JSON.parse`d Stripe event into the allow-listed,
 * PII-masked, size-capped projection this module's routes are allowed to return.
 *
 * `raw` is `unknown` on purpose — callers get it from `JSON.parse`-ing a `text` column
 * (see the module-level doc comment) and must not narrow it before calling this. Anything
 * that isn't a plain object (including `null`, arrays, and primitives — e.g. a caller that
 * forgot to parse and handed us the raw string) has nothing to project and returns
 * `{ payload: null, truncated: false }` rather than throwing.
 */
export function redactStripePayload(raw: unknown): RedactedStripePayload {
  if (!isPlainObject(raw)) {
    return { payload: null, truncated: false };
  }

  const projected = projectObject(raw, 0, new Set<object>());
  const serialized = JSON.stringify(projected) ?? 'null';
  const bytes = Buffer.byteLength(serialized, 'utf8');

  if (bytes <= MAX_PROJECTION_BYTES) {
    return { payload: projected, truncated: false };
  }

  // Still an object, still valid JSON — only smaller. See fitWithinCap.
  return { payload: fitWithinCap(projected, MAX_PROJECTION_BYTES), truncated: true };
}
