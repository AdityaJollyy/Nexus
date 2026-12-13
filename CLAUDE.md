@AGENTS.md

# Nexus

WhatsApp-only personal memory assistant for 1–5 allowlisted users.

## Product

- Users forward text, links, images, PDFs and voice notes to Nexus on WhatsApp.
- Nexus extracts meaning with Gemini and stores each item with an embedding in Postgres (pgvector).
- Questions are answered with hybrid search (Postgres full-text `search_tsv` + vector similarity).
- Reminders are created on the user's **own** Google Calendar via OAuth.
- WhatsApp is only an input/reply channel. **Nexus never sends a message more than 24h after the user's last inbound message** (`users.last_inbound_at`). Anything that can't be sent goes to `pending_notes` and is appended to the next reply.

## Stack

Next.js 16 App Router · TypeScript (strict) · npm (not pnpm/yarn) · Drizzle ORM + `@neondatabase/serverless` (`drizzle-orm/neon-http`) · Neon Postgres + pgvector · Inngest · `@google/genai` · `google-auth-library` · Zod · Vitest. Hosting: Vercel Hobby. Dev machine: Windows.

## Rules

- Identity = WhatsApp `wa_id`. There is no login system. Only IDs in `ALLOWED_WA_IDS` are served.
- Every DB query that touches user data MUST filter by `user_id`.
- All env access goes through `src/lib/env.ts` (`env.X`). Never read `process.env` elsewhere in app code. (Standalone scripts and `drizzle.config.ts` load `.env.local` via dotenv.)
- Secrets are never logged: no tokens, keys, connection strings, or raw env values in logs or error messages.
- Webhook handlers verify, persist minimally, return fast, and push work to Inngest.
- Model IDs come from env vars (`MODEL_FAST`, `MODEL_SMART`, `EMBEDDING_MODEL`), never hardcoded.
- Never invent API shapes for the Meta Graph API, Google OAuth, Google Calendar or Gemini. If unsure, say so and ask.
- Prefer small pure functions with unit tests for security-critical code (signature checks, allowlist, token crypto, 24h window).
- Schema changes: edit `src/lib/db/schema.ts`, then `npm run db:generate`, then `npm run db:migrate`. Don't hand-edit generated SQL except for things drizzle-kit can't express (e.g. `CREATE EXTENSION`).
- `next.config.ts` has `cacheComponents: true`, which rejects the `runtime` route segment config (even `"nodejs"`). Don't add it.
- The Inngest SDK reads its own env vars (`INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `INNGEST_DEV`); that's the one exception to the env rule.
- `EMBEDDING_DIM` (env) must equal `EMBEDDING_DIM` in `schema.ts` (768). Changing it needs a migration.

## Folder map

```
src/
  app/                 Next.js App Router (page.tsx is a plain "Nexus is running." page)
    api/whatsapp/webhook/route.ts   Meta webhook: GET handshake, POST verify → persist → Inngest
    api/inngest/route.ts            Inngest serve() endpoint
    api/google/start|callback       Google OAuth (PKCE, state + connect token in cookies)
    connect/, connect/done/         Minimal pages for the calendar-connect link
  inngest/
    client.ts          Inngest client + typed events (message.received, reminder/created, calendar/connected)
    functions/         Inngest functions; index.ts lists everything served
  lib/
    ai/
      gemini.ts        GoogleGenAI client + generateJson (Zod → Gemini JSON schema, one retry on validation failure, logs model/latency/tokens only)
      intent.ts        classify text: save_note | question | reminder | smalltalk (low confidence → save_note)
      understand.ts    title/summary/topic/kind/priority/entities/reminder extraction (MODEL_FAST); lengths clamped, past reminders dropped
      prompt.ts        fenceData (untrusted text in <tags>), user-local "now" string, clamps (pure)
    ingest/
      ssrf.ts          safeFetch: http(s) on 80/443 only, DNS-checked + connection pinned, ≤3 redirects re-checked, 10s, 3 MB
      ip.ts            isBlockedAddress (private/loopback/link-local/CGNAT/multicast/reserved, IPv4-mapped/NAT64/6to4) (pure)
      url.ts           findFirstUrl (URL + rest of text as note), classifyUrl youtube|instagram|web (pure)
      link.ts          extractLink: YouTube oEmbed + Gemini video summary; Instagram never fetched; web via Readability/jsdom
      item.ts          ItemDraft builder + "✅ Saved" reply formatter + intent placeholder replies (pure)
      save.ts          saveItem (idempotent per wa_message_id; embedding null until Phase 6)
    calendar/
      crypto.ts        AES-256-GCM for tokens at rest (iv.tag.ciphertext)
      connect-tokens.ts  one-time 10-min connect links (sha256 stored, atomic consume)
      oauth.ts         OAuth2Client factory, scopes, cookie names, state compare
      client.ts        getAccessToken (refresh, invalid_grant → revoked), create/deleteEvent, revoke
      event.ts         Calendar event body builder + time formatting (pure)
      testing-warning.ts  Google "Testing" mode 7-day expiry nudge (via pending_notes)
    commands/router.ts WhatsApp commands (connect/disconnect calendar, status, test reminder, help); matched before intent routing
    whatsapp/
      verify.ts        X-Hub-Signature-256 check, constant-time compare
      types.ts         Zod webhook payload schemas (loose) + extractMessages
      ingest.ts        allowlist → upsert user → idempotent inbound insert → send event
      client.ts        sendText (24h guard, splitting), markAsRead, appendPendingNotes
      window.ts        isWithinReplyWindow (23h50m), text.ts splitter, allowlist.ts
    env.ts             Zod-validated, lazily parsed server env (the only env access point)
    env.test.ts        Vitest tests for env parsing
    db/
      schema.ts        Drizzle schema (tables, enums, indexes, generated tsvector, HNSW)
      client.ts        getDb(): Drizzle over neon-http
drizzle/               Generated SQL migrations + snapshots (0000 hand-prepended with CREATE EXTENSION vector)
scripts/
  db-check.ts          Prints PG version, checks pgvector, lists tables
drizzle.config.ts      drizzle-kit config (reads DATABASE_URL from .env.local)
vitest.config.mts      Vitest (node environment, `@` -> src)
```

## Commands

```
npm run dev            # next dev
npm run typecheck      # tsc --noEmit
npm test               # vitest run
npm run db:generate    # drizzle-kit generate (new migration from schema.ts)
npm run db:migrate     # drizzle-kit migrate (apply to DATABASE_URL)
npx tsx scripts/db-check.ts
```

npm blocks package install scripts by default. Currently unapproved and not needed: `protobufjs` (postinstall only prints a version warning) and `esbuild` (works via `@esbuild/win32-x64`). Approve per package with `--allow-scripts=<name>` only if something actually breaks; never disable the protection globally.
