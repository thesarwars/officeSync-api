import { redactStripePayload } from './payload-redaction.util';

/** Recursively collects every string value in a JSON-ish structure, for sentinel scans. */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectStrings(v, out);
  }
  return out;
}

describe('redactStripePayload', () => {
  it('drops secret-shaped keys at every depth, replacing the value with "[redacted]"', () => {
    const raw = {
      id: 'evt_1',
      object: 'event',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          client_secret: 'sk_super_secret_value',
          api_key: 'sk_live_should_never_leak',
          nested: {
            token: 'tok_should_never_leak',
          },
        },
      },
    };

    const { payload } = redactStripePayload(raw);

    const strings = collectStrings(payload);
    expect(strings).not.toContain('sk_super_secret_value');
    expect(strings).not.toContain('sk_live_should_never_leak');
    expect(strings).not.toContain('tok_should_never_leak');

    const dataObject = (payload as { data: { object: Record<string, unknown> } }).data.object;
    expect(dataObject.client_secret).toBe('[redacted]');
    expect(dataObject.api_key).toBe('[redacted]');
    // "nested" isn't an allow-listed key, so it's dropped entirely — the secret inside it
    // never reaches the output either way, which is the property under test.
    expect(dataObject.nested).toBeUndefined();
  });

  it('masks contact PII: email is partially masked; name/address/phone are fully redacted', () => {
    const raw = {
      id: 'evt_2',
      object: 'event',
      type: 'customer.updated',
      data: {
        object: {
          id: 'cus_1',
          email: 'john@example.com',
          name: 'John Doe',
          phone: '+15551234567',
          address: { line1: '1 Infinite Loop', city: 'Cupertino' },
        },
      },
    };

    const { payload } = redactStripePayload(raw);
    const object = (payload as { data: { object: Record<string, unknown> } }).data.object;

    expect(object.email).toBe('j***@example.com');
    expect(object.name).toBe('[redacted]');
    expect(object.phone).toBe('[redacted]');
    expect(object.address).toBe('[redacted]');

    const strings = collectStrings(payload);
    expect(strings).not.toContain('John Doe');
    expect(strings).not.toContain('+15551234567');
    expect(strings).not.toContain('1 Infinite Loop');
  });

  it('narrows a card object to brand/last4/exp_month/exp_year only', () => {
    const raw = {
      id: 'evt_3',
      object: 'event',
      type: 'payment_method.attached',
      data: {
        object: {
          id: 'pm_1',
          card: {
            brand: 'visa',
            last4: '4242',
            exp_month: 12,
            exp_year: 2030,
            fingerprint: 'abc123fingerprint',
            checks: { cvc_check: 'pass' },
          },
        },
      },
    };

    const { payload } = redactStripePayload(raw);
    const card = (payload as { data: { object: { card: Record<string, unknown> } } }).data.object.card;

    expect(card).toEqual({ brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 });

    const strings = collectStrings(payload);
    expect(strings).not.toContain('abc123fingerprint');
  });

  it('drops an injected unknown key rather than passing it through (allow-list, not deny-list)', () => {
    const raw = {
      id: 'evt_4',
      object: 'event',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          amount_paid: 1000,
          currency: 'usd',
          mystery_field: 'leak',
        },
      },
    };

    const { payload } = redactStripePayload(raw);
    const object = (payload as { data: { object: Record<string, unknown> } }).data.object;

    expect(object.mystery_field).toBeUndefined();
    expect(collectStrings(payload)).not.toContain('leak');
    // The allow-listed neighbors of the dropped key are still present.
    expect(object.amount_paid).toBe(1000);
    expect(object.currency).toBe('usd');
  });

  it('caps the serialized projection at 32 KB and reports payloadTruncated via `truncated`', () => {
    const raw = {
      id: 'evt_5',
      object: 'event',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_1',
          failure_message: 'x'.repeat(64 * 1024), // an allow-listed field, blown up past the cap
        },
      },
    };

    const { payload, truncated } = redactStripePayload(raw);

    expect(truncated).toBe(true);
    // Still an OBJECT, and still valid JSON. Clipping the serialized string at a byte offset
    // would emit unparseable JSON, could split a multi-byte character, and would make the
    // response shape depend on the payload's size — STORY-033 types a client against this.
    expect(typeof payload).toBe('object');
    expect(payload).not.toBeNull();
    const serialized = JSON.stringify(payload);
    expect(() => JSON.parse(serialized) as unknown).not.toThrow();
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThanOrEqual(32 * 1024);
    // And it says which top-level keys were sacrificed, rather than silently shrinking.
    const kept = payload as Record<string, unknown>;
    expect(kept._truncatedKeys).toEqual(expect.arrayContaining(['data']));
    expect(kept.id).toBe('evt_5');
  });

  it('stays under the 32 KB cap and reports truncated: false for an ordinary payload', () => {
    const raw = {
      id: 'evt_6',
      object: 'event',
      type: 'invoice.paid',
      data: { object: { id: 'in_1', amount_paid: 500 } },
    };

    const { truncated } = redactStripePayload(raw);
    expect(truncated).toBe(false);
  });

  it('returns payload: null, truncated: false for malformed/non-JSON-shaped input instead of throwing', () => {
    expect(redactStripePayload('not even json')).toEqual({ payload: null, truncated: false });
    expect(redactStripePayload(42)).toEqual({ payload: null, truncated: false });
    expect(redactStripePayload(['array', 'not', 'object'])).toEqual({ payload: null, truncated: false });
    expect(redactStripePayload(undefined)).toEqual({ payload: null, truncated: false });
  });

  it('returns payload: null, truncated: false for null', () => {
    expect(redactStripePayload(null)).toEqual({ payload: null, truncated: false });
  });

  it('does not blow the stack on a deeply nested (acyclic) structure and caps the walk depth', () => {
    // `previous_attributes` is allow-listed and generic, so nesting it inside itself
    // repeatedly is a legitimate way (per the allow-list being key-name-based, not
    // path-based) to build an arbitrarily deep, fully allow-listed chain — unlike an
    // arbitrary unknown key, which would just be dropped at depth 1 and never recurse.
    type Nested = { status?: string; previous_attributes?: Nested };
    let deep: Nested = { status: 'active' };
    for (let i = 0; i < 5000; i++) {
      deep = { previous_attributes: deep };
    }
    const raw = { id: 'evt_7', object: 'event', type: 'invoice.paid', data: { object: deep } };

    expect(() => redactStripePayload(raw)).not.toThrow();
    const { payload } = redactStripePayload(raw);
    // Depth-capped well short of 5000 — the marker proves the walk actually stopped rather
    // than silently truncating the array/size cap first.
    expect(collectStrings(payload)).toContain('[max-depth]');
  });

  it('does not blow the stack on a self-referential structure and marks the cycle', () => {
    interface CyclicObject {
      id: string;
      object: string;
      type: string;
      data?: { object: CyclicObject };
    }
    const raw: CyclicObject = { id: 'evt_8', object: 'event', type: 'invoice.paid' };
    raw.data = { object: raw };

    expect(() => redactStripePayload(raw)).not.toThrow();
    const { payload } = redactStripePayload(raw);
    expect(collectStrings(payload)).toContain('[circular]');
  });

  it('redacts a secret-shaped key regardless of its casing (Client_Secret, API_KEY)', () => {
    const raw = {
      id: 'evt_9',
      object: 'event',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          Client_Secret: 'sk_should_never_leak_1',
          API_KEY: 'sk_should_never_leak_2',
        },
      },
    };

    const { payload } = redactStripePayload(raw);
    const object = (payload as { data: { object: Record<string, unknown> } }).data.object;

    expect(object.Client_Secret).toBe('[redacted]');
    expect(object.API_KEY).toBe('[redacted]');
    const strings = collectStrings(payload);
    expect(strings).not.toContain('sk_should_never_leak_1');
    expect(strings).not.toContain('sk_should_never_leak_2');
  });

  it('redacts a secret-shaped key nested inside an array of objects', () => {
    const raw = {
      id: 'evt_10',
      object: 'event',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          // `card` is allow-listed as a container; its elements are ordinary objects that
          // still carry a secret-shaped key, which must be caught wherever it appears.
          card: [
            { brand: 'visa', last4: '4242', client_secret: 'should_never_leak_3' },
            { brand: 'mc', last4: '1111', token: 'should_never_leak_4' },
          ],
        },
      },
    };

    const { payload } = redactStripePayload(raw);
    const strings = collectStrings(payload);
    expect(strings).not.toContain('should_never_leak_3');
    expect(strings).not.toContain('should_never_leak_4');
  });

  it('returns payload: null for a top-level JSON array', () => {
    expect(redactStripePayload([{ id: 'evt_11', client_secret: 'leak' }])).toEqual({
      payload: null,
      truncated: false,
    });
  });

  it('returns payload: null for a bare top-level string or number', () => {
    expect(redactStripePayload('evt_12')).toEqual({ payload: null, truncated: false });
    expect(redactStripePayload(12345)).toEqual({ payload: null, truncated: false });
  });

  it('is pure: does not mutate the input object', () => {
    const raw = {
      id: 'evt_13',
      object: 'event',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          email: 'jane@example.com',
          client_secret: 'sk_should_not_mutate_input',
          card: { brand: 'visa', last4: '4242', fingerprint: 'fp_1' },
          mystery_field: 'unknown-but-untouched',
        },
      },
    };
    const snapshot = JSON.parse(JSON.stringify(raw)) as unknown;

    redactStripePayload(raw);

    expect(raw).toEqual(snapshot);
  });

  it('is byte-exact at the 32 KB truncation boundary: just under stays untruncated, just over truncates', () => {
    // `redactStripePayload` serializes `{ id, object, type, data: { object: { id, failure_message } } }`
    // — measure the fixed overhead once, then size `failure_message` to land exactly on the boundary.
    const overheadRaw = {
      id: 'evt_14',
      object: 'event',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_1', failure_message: '' } },
    };
    const { payload: overheadPayload } = redactStripePayload(overheadRaw);
    const overheadBytes = Buffer.byteLength(JSON.stringify(overheadPayload), 'utf8');

    const maxBytes = 32 * 1024;
    const roomForMessage = maxBytes - overheadBytes;

    const buildRaw = (messageLength: number) => ({
      id: 'evt_14',
      object: 'event',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_1', failure_message: 'x'.repeat(messageLength) } },
    });

    const underResult = redactStripePayload(buildRaw(roomForMessage - 1));
    expect(underResult.truncated).toBe(false);
    expect(typeof underResult.payload).toBe('object');
    expect(Buffer.byteLength(JSON.stringify(underResult.payload), 'utf8')).toBeLessThanOrEqual(maxBytes);

    const overResult = redactStripePayload(buildRaw(roomForMessage + 1));
    expect(overResult.truncated).toBe(true);
    expect(typeof overResult.payload).toBe('object');
    expect(Buffer.byteLength(JSON.stringify(overResult.payload), 'utf8')).toBeLessThanOrEqual(maxBytes);
  });

  it('does not pollute the output object via a __proto__ or constructor key', () => {
    // Built via JSON.parse (as the service's real caller does with billing_history.payload),
    // since a JS object literal with a `__proto__` key sets the prototype instead of creating
    // an own property — JSON.parse is the case that actually round-trips it as a data key.
    const raw = JSON.parse(
      '{"id":"evt_15","object":"event","type":"invoice.paid","data":{"object":{"id":"in_1","__proto__":{"polluted":true},"constructor":{"polluted":true}}}}',
    ) as unknown;

    const { payload } = redactStripePayload(raw);

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);

    const object = (payload as { data: { object: Record<string, unknown> } }).data.object;
    // Neither key is on the module's own ALLOWED_KEYS list, so both are dropped like any
    // other unknown key — never passed through, and never used to clobber a builtin.
    expect(Object.hasOwn(object, '__proto__')).toBe(false);
    expect(object.constructor).not.toEqual({ polluted: true });
  });
});
