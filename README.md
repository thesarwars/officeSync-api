# OfficeSync, Backend API

The backend API for OfficeSync — a productivity platform integrated with Microsoft Outlook.

## Requirements
- Node.js (LTS recommended)
- pnpm (optional)

## Installation
```bash
pnpm install
```

## Running the App
```bash
pnpm start
```

## Health Check
- **Endpoint**: `GET /healthz`
- **Response**:
```json
{
  "status": "ok",
  "timestamp": "2025-08-26T00:00:00.000Z",
  "service": "health-check"
}
```

## Back-office Staff CLI (EPIC-06)
Staff accounts (`backoffice_users`) are managed entirely **out-of-band** by `scripts/backoffice-user.ts`.
There is no self-signup and no HTTP surface for creating, granting, or deleting staff in EPIC-06 — an
operator with shell/DB access runs one of the commands below (see ADR-001 for why staff identity is
kept separate from `users`).

```bash
# Create a staff account. --role is one of: super_admin | support | finance | engineer | read_only.
# --password is optional — omit it to have a strong password generated for you.
pnpm backoffice:create --email alice@officesync.io --name "Alice Doe" --role support [--password '<StrongP@ssw0rd>']

# Reset a staff account's password (same --password rules as create).
pnpm backoffice:set-password --email alice@officesync.io [--password '<StrongP@ssw0rd>']

# Change a staff account's role.
pnpm backoffice:set-role --email alice@officesync.io --role finance

# Deactivate / reactivate a staff account. This is the operational `is_active` toggle — it does
# not soft-delete the row.
pnpm backoffice:deactivate --email alice@officesync.io
pnpm backoffice:deactivate --email alice@officesync.io --activate

# List all staff accounts (email, full name, role, active/MFA status, last login, created at).
# Never prints password_hash or mfa_secret.
pnpm backoffice:list
```

Notes:
- When `--password` is omitted on `create` or `set-password`, the generated password is printed
  **once** — store it immediately, it cannot be shown again — and the account is flagged
  `must_change_password`.
- Every password (generated or supplied) must satisfy the shared policy: 12–128 characters and at
  least 3 of 4 character classes (lowercase, uppercase, digit, symbol). A weak supplied password is
  rejected with a one-line error.
- A duplicate email on `create`, or an unknown email on `set-password` / `set-role` / `deactivate`,
  fails with a clear one-line message and a non-zero exit code — never a raw database error.
