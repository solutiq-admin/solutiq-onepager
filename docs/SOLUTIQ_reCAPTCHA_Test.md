# SOLUTIQ reCAPTCHA v3: Test and Fix Guide

Feature: invisible reCAPTCHA v3 on the contact form (commit `5de7f78`, branch `feat/recaptcha`).
Files: `src/app/api/contact/route.ts` · `src/components/onepager/ContactForm.tsx` · `src/app/globals.css`

Symptom: submitting the form returns **HTTP 500**.

---

## How the feature works (what you're testing)

1. On Send, the form asks Google for a token (`grecaptcha.execute`, action `contact`).
2. It POSTs `{ name, email, organisation, message, recaptchaToken }` to `/api/contact`.
3. The route checks the fields, then checks that `RECAPTCHA_SECRET_KEY`, `RESEND_API_KEY` and `CONTACT_TO_EMAIL` all exist.
4. It verifies the token with Google (`success`, action `contact`, score ≥ 0.5).
5. It sends the email through Resend.

| Response | Meaning |
|---|---|
| 200 | Passed everything and Resend accepted the email |
| 400 | Bad fields, missing token, or reCAPTCHA rejected the token |
| 502 | Resend refused the email (bad key, unverified sender domain, etc.) |
| **500** | **Only two causes:** an env var is missing (step 3), or something threw (the Google call or Resend) |

**A failed reCAPTCHA check returns 400, never 500.** So a 500 doesn't mean the score was too low or the keys don't match. It means a config problem or a crash.

> The form shows the same wording, "Something didn't send. Try again, or email hello@solutiq.africa.", for a 500, a 400 and a client-side token failure. Don't diagnose from the message. Use the Network tab and the server log.

---

## Part A: Find the cause of the 500

### A1. Read the server log

Reproduce the 500, then read the server log, not the browser console:

- **Local:** the terminal running `npm run dev`
- **Vercel:** Project → Deployments → the deployment → Logs (or Project → Logs), filtered to `/api/contact`

Match the line you see:

| Log line | Cause | Go to |
|---|---|---|
| `Missing RECAPTCHA_SECRET_KEY, RESEND_API_KEY or CONTACT_TO_EMAIL env configuration` | An env var isn't reaching the server | A2 |
| `Contact submission failed` + an error | The Google verify call or Resend threw | A3 |
| `Contact email send failed` | This is a **502**, not a 500. Resend refused the send; the log shows Resend's error name and message | Fix the Resend key or sender domain |
| `Contact reCAPTCHA check failed` | This is a **400**, not your 500. You're looking at a different request | Part B |
| Nothing for `/api/contact` | The request never reached the route (wrong deployment, or a crash before the handler) | A4 |

### A2. Env vars

**Local:** `.env.local` currently has all five set (`RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY`, `RESEND_API_KEY`, `CONTACT_TO_EMAIL`). To recheck without printing the values:

```bash
awk -F= '/^[A-Z_]+=/{v=substr($0,index($0,"=")+1); printf "%s: %s\n",$1,(length(v)?"set":"EMPTY")}' .env.local
```

- [ ] All four show `set`
- [ ] No quotes or trailing spaces around values
- [ ] Dev server **restarted** after the last `.env.local` change (Next.js reads it only at start-up)

**Vercel** (the most likely cause if the 500 is on a deployed URL): Settings → Environment Variables.

- [ ] `RECAPTCHA_SECRET_KEY` exists. It was added in this feature, so it won't be there unless you added it.
- [ ] `RECAPTCHA_SITE_KEY` exists
- [ ] `RESEND_API_KEY` and `CONTACT_TO_EMAIL` exist
- [ ] Each one is ticked for the **environment you're testing**. A deployment of `feat/recaptcha` is a **Preview** deployment, so variables scoped only to Production won't reach it.
- [ ] **Redeployed** after adding or changing any variable. Existing deployments don't pick up new values, and `NEXT_PUBLIC_*` values are baked in at build time.

### A3. Something threw

Read the error printed after `Contact submission failed`:

- `fetch failed` / `ENOTFOUND` / `ETIMEDOUT` → the server can't reach `www.google.com`. Check your network or proxy (WSL DNS is a known culprit locally).
- Anything mentioning Resend → the API key format, or the Resend SDK.

### A4. Test the route without the browser

This isolates the server from the form and the reCAPTCHA script. With the dev server running:

```bash
curl -s -w '\nHTTP %{http_code}\n' -X POST http://localhost:3000/api/contact \
  -H 'Content-Type: application/json' \
  -d '{"name":"Test","email":"test@example.com","message":"curl test","recaptchaToken":"fake-token"}'
```

For a deployment, replace `http://localhost:3000` with the deployment URL.

- **Expected: `HTTP 400`.** The env vars are present, the route reached Google, and Google correctly rejected the fake token. The server is healthy. If the browser still gets 500, compare the two requests in the Network tab.
- **`HTTP 500`:** the problem is on the server. Go back to A1 and read the log line for this request.

---

## Part B: Session test (run once the 500 is fixed)

Run locally first, then on the Preview deployment, then on `solutiq.africa`.

1. **Happy path:** fill in the form with real details and submit. Confirm the success state ("Thanks — we'll be in touch shortly.") appears.
2. **Email actually arrives** at `CONTACT_TO_EMAIL` within a couple of minutes, with the subject `New enquiry from solutiq.africa — <name>`.
   The route now checks Resend's `error` result, so a refused send returns `502` and the form shows the error instead of a false success.
   To test that path: set `RESEND_API_KEY` in `.env.local` to an invalid value (for example, `re_invalid`), restart and submit. Expect `502`, the form's error message, and `Contact email send failed` in the log. **Restore the key and restart.**
3. **Network tab:** the `/api/contact` request body includes a long `recaptchaToken` string, and the response is `200 {"success":true}`.
4. **Missing token:** run the A4 curl without the `recaptchaToken` field. Expect `400`.
5. **Fake token:** run the A4 curl as written. Expect `400`, and the server log shows `Contact reCAPTCHA check failed { score: null }`.
6. **Fails closed:** comment out `RECAPTCHA_SECRET_KEY` in `.env.local`, restart, and submit. Expect `500` with the generic message, and the log shows `Missing …`. **Restore the key and restart.**
7. **Script blocked:** in DevTools → Network → Block request URL, block `www.google.com/recaptcha/*`. Reload and submit. Expect the form's error message and **no** request to `/api/contact`. Remove the block.
8. **Stale page:** load the page, wait 3 minutes or more, then submit. It should still succeed, because the token is fetched at submit time, not on page load.
9. **Badge and disclosure:** the floating reCAPTCHA badge is not visible. The disclosure text sits under Send, and both links open Google's Privacy Policy and Terms in a new tab.
10. **reCAPTCHA admin console** (google.com/recaptcha/admin):
    - Key type is **v3 (score based)**. A v2 key fails in the browser.
    - Domains include `localhost`, `solutiq.africa`, and your Vercel preview domain if you test previews there
    - After testing, Analytics shows requests with action `contact`
11. **No leaks:** in the browser console and every response body, there are no stack traces, no key values and no Google or Resend error details. Only the generic message.
12. **Real phone, live domain:** submit from your phone on `https://solutiq.africa` and confirm the email arrives. Delete the test enquiries afterwards.

**Checklist**
- [x] Root cause found and fixed locally: the site key was read as `RECAPTCHA_SITE_KEY` (in `.env.local` and `ContactForm.tsx`) instead of `NEXT_PUBLIC_RECAPTCHA_SITE_KEY`, so the browser had no key and never called the API. Fixed 18 Dec 2026, test email received.
- [ ] Live site 500: a server env var is missing in Vercel Production (most likely `RECAPTCHA_SECRET_KEY`). Add it, redeploy, then re-run A4 against `https://solutiq.africa`; expect 400
- [ ] All twelve session-test steps pass locally
- [ ] Steps 1–3, 9 and 11 pass on the Preview deployment
- [ ] Step 12 passes on `solutiq.africa`
- [ ] `RECAPTCHA_SECRET_KEY` and `RECAPTCHA_SITE_KEY` set in Vercel for Preview **and** Production
- [x] `.env.example` updated with both reCAPTCHA vars

Do not merge `feat/recaptcha` until every box is ticked.
