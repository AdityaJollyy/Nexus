# Nexus

A personal memory assistant that lives in WhatsApp. Forward it a note, a link, a screenshot, a PDF or a voice note, and it saves what the thing is about and offers to put any date it finds on your Google Calendar.

Nexus is built for a small allowlist of people (1 to 5 WhatsApp numbers). There is no app and no login: WhatsApp is the only interface, and your WhatsApp number is your identity.

> **Status:** work in progress. Saving, understanding, clarifying questions and calendar reminders work today. Searching your saved items and creating reminders from a plain "remind me…" message are not built yet: Nexus currently answers those with a placeholder reply. See [What's next](#whats-next).

## What it does today

- **Saves anything you send:**
  - **Text notes:** stored as you wrote them.
  - **Links:** web pages are read with Readability. YouTube videos are watched by Gemini and described in 120 to 180 words (falling back to title and channel). Instagram links are never fetched, so your note is what makes them findable.
  - **Images and screenshots:** text in the image (OCR) plus a description.
  - **PDFs:** the key text, up to 8,000 characters.
  - **Voice notes:** transcribed in any language, with an English translation when needed. Every reply to a voice note starts with what Nexus heard.
- **Understands each item:** Gemini returns a title, a short summary, a topic, a kind (article, video, note, receipt, ticket, study, idea, task, other), a priority, named entities, action items and any future date it spots.
- **Replies in WhatsApp:** `✅ Saved: *title*`, the summary, and the topic and priority.
- **Asks only when in doubt:** when Nexus isn't sure what you meant, it saves first and then asks one short question with tap buttons (or a numbered list). Ignoring a question is always safe: it falls back to a sensible default. The cases are:
  - your message could be a note, a search or a reminder,
  - a saved item has a clear future date ("Add reminder?"),
  - a date is ambiguous ("next Monday at 8": which day, AM or PM?),
  - a link had nothing readable and you sent no note,
  - a voice note was hard to hear.
- **Puts reminders on your own Google Calendar:** connect your calendar from a one-time link, and Nexus creates 30-minute events (or all-day events) with pop-up alerts 10 minutes before and at the start.
- **Respects WhatsApp's 24-hour rule:** Nexus never messages you more than 24 hours after your last message. Anything it couldn't send is held and added to its next reply.

### Commands

Send these as a WhatsApp message (case does not matter). Voice notes work too.

| Command | What it does |
| --- | --- |
| `connect calendar` | Sends a link (valid 10 minutes) to connect your Google Calendar |
| `calendar status` | Shows which Google account is connected, checking with Google first |
| `disconnect calendar` | Revokes access. Existing calendar events stay |
| `test reminder` | Adds a test event 3 minutes from now |
| `remind` | Adds the last date Nexus found to your calendar |
| `help` | Lists the commands |
| `skip` | Drops the open question and uses its default |

## Tech stack

| Part | Tools |
| --- | --- |
| App | Next.js 16 (App Router, route handlers), React 19, TypeScript (strict) |
| Database | Neon Postgres with pgvector, Drizzle ORM over `@neondatabase/serverless` (HTTP) |
| Background jobs | Inngest |
| AI | Google Gemini via `@google/genai`, with JSON output checked by Zod schemas |
| Messaging | WhatsApp Cloud API (Meta Graph API) |
| Calendar | Google OAuth 2.0 with PKCE via `google-auth-library`, Google Calendar API |
| Reading links | Mozilla Readability, jsdom, YouTube oEmbed |
| Tests | Vitest |

## How it works

```mermaid
sequenceDiagram
  participant U as You (WhatsApp)
  participant M as Meta Cloud API
  participant W as /api/whatsapp/webhook
  participant DB as Postgres
  participant I as Inngest
  participant G as Gemini
  participant C as Google Calendar

  U->>M: message
  M->>W: webhook (signed)
  W->>W: check signature and allowlist
  W->>DB: store user + inbound message
  W->>I: message.received
  W-->>M: 200 OK
  I->>G: transcribe / read / classify / understand
  I->>DB: save item
  I->>M: "✅ Saved" reply, then any question
  M->>U: reply
  I->>C: create event (when a reminder is added)
```

1. **Webhook:** checks Meta's `X-Hub-Signature-256`, ignores numbers not on the allowlist, stores the message once per WhatsApp message id, and hands it to Inngest. It answers fast, and Meta's retries are safe.
2. **`process-message` (Inngest):** runs one message per user at a time. A voice note is transcribed first and then treated like typed text. The order is: button taps, then commands, then an answer to the open question, then a new message.
3. **New message:** a link is read, a file is read by Gemini, and plain text is classified as `save_note`, `question`, `reminder` or `smalltalk`. Anything uncertain is saved as a note.
4. **Save and reply:** the item is stored, the reply is sent, and a follow-up question is asked if one applies.
5. **Calendar:** adding a reminder emits `reminder/created`, and `create-calendar-event` puts it on Google Calendar using the reminder id as the event id, so retries never make duplicates.

### Background functions

| Function | Trigger | What it does |
| --- | --- | --- |
| `process-whatsapp-message` | `whatsapp/message.received` | Everything above, 3 retries, sends a short "something went wrong" if it finally fails |
| `create-calendar-event` | `reminder/created` | Adds one reminder to Google Calendar and confirms with "📅 Added" |
| `flush-pending-reminders` | `calendar/connected` | After a (re)connect, adds every future reminder that was waiting |
| `calendar-health-check` | Daily at 09:00 Asia/Kolkata | Refreshes each connection's token and warns you if access was revoked |

### Security choices

- Webhook signatures are checked in constant time, and only allowlisted numbers are served or messaged.
- Google tokens are encrypted at rest with AES-256-GCM. Calendar connect links are one-time, last 10 minutes, and only their hash is stored. The OAuth flow uses state, PKCE and short-lived cookies.
- Link fetching blocks private, loopback, link-local and other internal addresses, pins the checked address, re-checks every redirect (3 at most), and stops at 10 seconds or 3 MB.
- Everything a user sends is fenced as data in prompts, and every model answer is validated in code.
- Logs never contain tokens, keys, media URLs or message text.

## Data model

| Table | Holds |
| --- | --- |
| `users` | WhatsApp id, name, time zone, time of the last message (for the 24-hour rule) |
| `inbound_messages` | Every received message, raw, with its processing status |
| `items` | Saved items: source, title, summary, text, topic, kind, priority, entities, action items, suggested reminder, a generated full-text search column and an `embedding` column (768 dimensions, HNSW index, not filled yet) |
| `reminders` | Reminders and their Google Calendar status |
| `google_connections` | Encrypted Google tokens per user |
| `connect_tokens` | Hashes of one-time calendar connect links |
| `pending_notes` | Messages held for your next reply |
| `conversation_questions` | Clarifying questions, at most one open per user |

## Project structure

```
src/
  app/
    api/whatsapp/webhook/   Meta webhook (GET handshake, POST messages)
    api/inngest/            Inngest endpoint
    api/google/start|callback/  Google OAuth
    connect/, connect/done/ Pages for the calendar connect link
  inngest/
    client.ts               Inngest client and typed events
    functions/              process-message, calendar functions
  lib/
    ai/                     Gemini client, intent, understanding, media readers, date checks, prompt helpers
    ingest/                 link reading, URL safety, media routing, building and saving items
    calendar/               OAuth, token encryption, connect links, events, reminders
    conversation/           clarifying questions: kinds, matching answers, routing
    commands/               WhatsApp commands
    whatsapp/               signature check, payload parsing, sending, media download, 24-hour window
    db/                     Drizzle schema and client
    env.ts                  the only place that reads environment variables
drizzle/                    SQL migrations
scripts/                    database check, voice test, understanding eval
```

## Running it locally

### What you need

- Node.js 20 or newer and npm
- A Postgres database with the `pgvector` extension available (the project uses Neon)
- A Meta developer app with WhatsApp Cloud API set up (a test number works)
- A Google Cloud project with an OAuth client (web application) and the Calendar API enabled. Add `<APP_URL>/api/google/callback` as an authorised redirect URI.
- A Gemini API key from Google AI Studio
- A public HTTPS URL for your local server, so Meta can reach the webhook (any tunnel works)

### Steps

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create `.env.local` in the project root with the variables below. The scripts and `drizzle-kit` read this file too.

3. Create the tables (the first migration also enables `pgvector`):

   ```bash
   npm run db:migrate
   npx tsx scripts/db-check.ts
   ```

4. Start the app and the Inngest dev server in two terminals:

   ```bash
   npm run dev
   ```

   ```bash
   npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
   ```

5. In the Meta app, set the webhook URL to `<your public URL>/api/whatsapp/webhook`, use your `WHATSAPP_VERIFY_TOKEN`, and subscribe to `messages`.

6. Send `help` to your WhatsApp number from an allowlisted phone.

### Environment variables

| Variable | What it is |
| --- | --- |
| `APP_URL` | Public base URL of the app, used for calendar links and the OAuth redirect |
| `ALLOWED_WA_IDS` | Comma-separated WhatsApp numbers allowed to use Nexus (country code, digits only) |
| `DEFAULT_TIMEZONE` | Time zone for new users. Default `Asia/Kolkata` |
| `DATABASE_URL` | Postgres connection string |
| `WHATSAPP_TOKEN` | Cloud API access token |
| `WHATSAPP_PHONE_NUMBER_ID` | The sending phone number's id |
| `WHATSAPP_APP_SECRET` | Meta app secret, used to check webhook signatures |
| `WHATSAPP_VERIFY_TOKEN` | Any string you choose, used for the webhook handshake |
| `GRAPH_API_VERSION` | Graph API version. Default `v23.0` |
| `GEMINI_API_KEY` | Gemini API key |
| `MODEL_FAST` | Gemini model used for every AI step today |
| `MODEL_SMART` | Gemini model reserved for later phases (required, not used yet) |
| `EMBEDDING_MODEL` | Embedding model for search (required, not used yet) |
| `EMBEDDING_DIM` | Embedding size. Must stay `768` to match the schema |
| `GOOGLE_CLIENT_ID` | Google OAuth client id |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `GOOGLE_OAUTH_TESTING` | `true` while the OAuth app is in Google's Testing mode. Nexus then reminds you to reconnect before the 7-day token expiry |
| `TOKEN_ENCRYPTION_KEY` | Base64 key that decodes to 32 bytes, for encrypting Google tokens |
| `INNGEST_EVENT_KEY` | Inngest event key (production) |
| `INNGEST_SIGNING_KEY` | Inngest signing key (production) |

For local development with the Inngest dev server, also set `INNGEST_DEV=1`.

To make an encryption key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Variables are checked the first time one is read. A missing or invalid one stops the app with its name, never its value.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Next.js dev server |
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |
| `npm test` | Vitest unit tests (35 test files) |
| `npm run db:generate` | New migration from `src/lib/db/schema.ts` |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL` |
| `npx tsx scripts/db-check.ts` | Print the Postgres version, check pgvector, list tables |
| `npx tsx scripts/test-voice.ts [path]` | Transcribe a voice note with the app's code (default `samples/voice.ogg`) |
| `npx tsx scripts/eval-understand.ts` | Run real Gemini calls on fixed examples to check dates and summary length |

The two Gemini scripts make real API calls.

## Deployment

The app is set up for Vercel: the webhook, the Inngest endpoint and the OAuth routes are all Next.js route handlers. Connect the deployment to Inngest, set `APP_URL` to the production URL, and point the Meta webhook and the Google redirect URI at it.

## What's next

The code leaves these as clear placeholders:

- **Search:** asking "what was that cafe called?" currently replies "Search arrives in Phase 6." The schema already has the full-text column and the vector column and index for hybrid search.
- **Reminders from text:** "remind me to call mom at 6" currently replies "Reminders from text arrive in Phase 7." Reminders work today through the date questions and the `remind` command.

## Author

Built by **Aditya Jolly**. [GitHub](https://github.com/AdityaJollyy)
