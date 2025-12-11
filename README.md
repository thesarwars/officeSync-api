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
