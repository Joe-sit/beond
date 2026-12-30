# Deploy — Phase 0 (single Supabase = prod)

Get the LINE rich-menu → LIFF scan flow live fast. Harden (staging/CI) later.

## 1. Frontend → Vercel
Vercel auto-detects Vite. Set these **Environment Variables** (Production) — all
are public/client-safe (RLS protects the DB):

| var | source |
|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon (publishable) key |
| `VITE_LIFF_ID` | LINE LIFF app id (step 2) |
| `VITE_LOGODEV_TOKEN` | logo.dev publishable token |

- Import the GitHub repo in Vercel → Deploy. `vercel.json` handles SPA routing
  (so `/admin` works on refresh).
- Note the prod URL, e.g. `https://beond.vercel.app` (or a custom domain).

## 2. LIFF (LINE console)
- LINE Developers → your Messaging channel → LIFF → **Add**.
- Endpoint URL = the Vercel prod URL.
- Size = Full. Scope = profile, openid.
- Copy the **LIFF ID** → put in Vercel `VITE_LIFF_ID`, redeploy.

## 3. Rich menu
- Build the 6-button menu (portfolio / scan / calendar / tax-credit / account / help).
- "scan" button action = URI → `https://liff.line.me/<LIFF_ID>` (opens the web app).
  (Sending a slip photo straight into the chat also works — that path is the
  Typhoon `line-webhook`, already live, no deploy needed.)

## 4. Browser extension (e-filing)
- Add the Vercel prod domain to the extension `manifest.json` host/match list.

## 5. Database and admin check
- Do not run `supabase db push`: prod's migration history does not match the file
  names here, so it may try to re-run old migrations. Use the SQL editor.
- `bonds` is read-only for browsers (0043 + 0044). New symbols go through the
  `create_bond` function; 0044 must run only after the web app that calls it is live.
- Support chat (`/admin/support`): migration `0039_support_messages.sql` plus edge
  function `support-admin`, which uses the `ADMIN_LINE_IDS` secret.
- Live updates: migration `0041_support_realtime.sql`. Needs public channels allowed in
  Realtime settings (the Supabase default); without it the chat falls back to polling.
- New support messages push to the admins' LINE through `support-notify` (migration
  `0040_support_notified_at.sql`). One push per message. Counts towards the LINE official account's monthly quota.
- `qa_threads` (0038) and the `qa-admin` function on prod are leftovers from a
  removed Q&A feature. Both can be deleted.

## Already done / no action
- Edge fns `line-webhook` (Typhoon OCR), `health`, `ocr-extract`, `line-auth`
  deployed; secrets set; CORS = `*`.
- Slip images deleted after OCR (no national-ID retention).

## Phase 1 (later)
Staging Supabase project + Vercel preview + test OA; GitHub Actions CI
(typecheck/lint/build → deploy fns + `db push` + health smoke test); custom domain.

## Phase 2 (later)
Sentry error tracking; OCR rate-limit / queue for spikes; DB indexes
(`holdings(user)`, `tax_documents(user,tax_year)`); pgBouncer pooling review.
