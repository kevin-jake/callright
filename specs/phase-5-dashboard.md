# Phase 5: Dashboard (`apps/web`)

## Auth, local mode
Applies when there are no Clerk keys and `DEPLOYMENT_MODE=self_hosted`:
- `src/lib/auth.ts`: `requireAuth`, `requireDashboardUser` and `getCurrentUserName` return a fixed user with `orgId: 'default'` (matches the agent's `AGENT_DEFAULT_ORG_ID`).
- `src/middleware.ts`: let requests through instead of returning 503 or redirecting to sign-in. Keep the `isAllowedMutationOrigin` check.
- `providers.tsx` and `Header.tsx` already render without Clerk (`useClerkEnabled`).

## Database
- `prisma/schema.prisma`: change the provider to `sqlite`.
- `src/lib/prisma.ts`: use `PrismaBetterSqlite3` (copy `apps/agent/src/services/prisma.ts`; this adds `@prisma/adapter-better-sqlite3` to web).
- Delete `prisma/migrations/` (Postgres row-security SQL).
- Point both apps' `DATABASE_URL` at one absolute SQLite path. Create the tables with `prisma db push`.

## Prompt
In the default instructions in `src/app/api/agent/config/route.ts` (~line 33), replace "Never mention AI…" with "Do not bring up being an AI; if sincerely asked, say you are an automated assistant."

## Tools off (dashboard toggles, no code)
`transfer_call`, `send_sms`, the three appointment tools, `lookup_service_directory`, `schedule_followup`, `log_marketing_interest`, `search_external_knowledge`.

## Network
Bind to the LAN only. A password through a reverse proxy is optional.

## Pass
The dashboard opens without a login and shows the calls the agent just took. Changes to the prompt reach the next call.
