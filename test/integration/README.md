# Integration tests

Specs that boot the real `AppModule` against a real Postgres database and drive it over HTTP with
supertest. Named `*.int-spec.ts` so they never run under `pnpm test` (unit specs, no database).

```bash
docker compose -p officesync up -d db redis   # both are required
pnpm test:int
pnpm test:int -- content-tenant-scoping        # single file, by path fragment
```

## What the harness does

| Piece | Responsibility |
|---|---|
| `setup/env.ts` | Loads `backend/.env`, then forces `DB_NAME=officesync_test`. Import it first — `ConfigModule` never overwrites a key already in `process.env`, so these overrides win. |
| `global-setup.ts` | Once per run: drops and recreates `officesync_test`, applies all migrations in `drizzle/` (triggers included). |
| `setup/test-app.ts` | `createTestApp()` boots `AppModule` with main.ts's global pipes and binds an ephemeral port. `truncateAll()`, `bearer()`, `body()`. |
| `setup/factories.ts` | Direct row inserts, so a fixture never depends on the code path under test. |

## Writing a spec

```ts
import request from 'supertest';                    // default import: esModuleInterop is on
import { createTenantWithUser, createProject } from './setup/factories';
import { bearer, createTestApp, truncateAll, type TestContext } from './setup/test-app';

describe('...', () => {
  let ctx: TestContext;

  beforeAll(async () => { ctx = await createTestApp(); });
  afterAll(async () => { await ctx?.close(); });
  beforeEach(async () => { await truncateAll(ctx.db); });

  it('...', async () => {
    const { tenant, user, auth } = await createTenantWithUser(ctx.db);
    const project = await createProject(ctx.db, { tenantId: tenant.id, createdBy: user.id });

    const res = await request(ctx.server).get(`/projects/${project.id}`).set('Authorization', bearer(auth));

    expect(res.status).toBe(200);
  });
});
```

Responses are wrapped by `TransformInterceptor` — assert on `res.body.data`, not `res.body`.

## Config notes

- `maxWorkers: 1` — every spec shares the one test database, so they must not run in parallel.
- `forceExit: true` — the app's BullMQ queues, scheduler and mailer keep handles open past
  `app.close()`; without it jest hangs after a green run.
- `modulePaths: ["<rootDir>"]` — `tsconfig` sets `baseUrl: "."`, and some source files import as
  `src/modules/...`.
- `createTestApp()` calls `app.listen(0)`, not just `app.init()`. supertest calls `listen(0)` on the
  server itself when it isn't already listening, and parallel requests racing that call fail with
  `ECONNRESET` — which any concurrency test would hit.

`msal-oauth-initiate.int-spec.ts` additionally needs outbound network and real `MS_*` values in
`.env`: it drives the actual `@azure/msal-node` client.
