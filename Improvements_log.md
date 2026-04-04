# Improvements Log

> Improvements identified through architectural evaluation of the codebase as it exists in this repository. Each item is traced to a specific file and line. Items are grouped by risk/priority: **Critical** (breaks functionality), **High** (security or reliability risk), **Medium** (user experience or maintainability), **Low** (polish).

---

## Critical

### IMP-001 — Replace brittle HTML string-split with structured JSON extraction
**File:** `src/worker.js` lines 84–95  
**Problem:** Transcript extraction splits raw HTML on the literal token `"captions":` and then on `,"videoDetails"`. Any change to key ordering in YouTube's embedded JSON silently breaks all transcript fetches.  
**Suggested fix:** Extract the full `ytInitialPlayerResponse` JSON using a bracket-counting parser or by locating the variable declaration boundary (`var ytInitialPlayerResponse = {...};`), rather than relying on neighbouring key names as delimiters. This is more resilient to YouTube reordering top-level keys.  
**Related ADR:** ADR-002

---

### IMP-002 — Replace hardcoded 2021 CONSENT cookie
**File:** `src/worker.js` line 68  
**Problem:** `Cookie: CONSENT=YES+cb.20210328-17-p0.en+FX+119` contains a hardcoded date from 2021. If YouTube's consent mechanism changes format, all requests from GDPR-applicable IPs (EU, UK, etc.) will receive a consent gate page instead of the watch page, silently breaking transcript fetches for those users.  
**Suggested fix:** Fetch `https://www.youtube.com/` first to obtain a live `CONSENT` cookie via the `Set-Cookie` response header, and forward that cookie on the subsequent watch page request. Alternatively, append `&gl=US` to the watch page URL to request the US locale and reduce GDPR exposure.  
**Related ADR:** ADR-002

---

## High

### IMP-003 — Add PNG icons to the PWA manifest
**File:** `public/manifest.json` lines 11–23; `public/icons/`  
**Problem:** Both manifest icons are `image/svg+xml`. Android Chrome's install prompt historically requires at least one PNG icon (192×192 minimum). On Android versions or OEM browsers that do not support SVG in manifests, the install prompt will not appear.  
**Suggested fix:** Generate `icon-192.png` and `icon-512.png` (can be done with a one-time Node.js script using `sharp` or `@squoosh/lib`) and add them to the manifest icons array alongside or replacing the SVG entries. The SVG files can remain as source assets.  
**Related ADR:** ADR-006

---

### IMP-004 — Restrict CORS to the same origin or an explicit allowlist
**File:** `src/worker.js` lines 17–23  
**Problem:** `Access-Control-Allow-Origin: *` makes the transcript API publicly accessible from any origin. Combined with no rate limiting, the Worker's Cloudflare free-tier quota can be exhausted by third-party abuse.  
**Suggested fix:** Since the PWA and Worker share the same origin, CORS headers are not needed for the PWA's own requests. Either remove CORS headers entirely (same-origin restriction), or restrict to the specific deployed `workers.dev` URL using the `request.headers.get('Origin')` value. For `wrangler dev`, check for `localhost`.  
**Related ADR:** ADR-007

---

### IMP-005 — Add request rate limiting
**File:** `src/worker.js` — not present  
**Problem:** There is no rate limiting on `POST /api/transcript`. An automated client can exhaust the Cloudflare free tier (100,000 requests/day) or trigger YouTube bot-detection by making rapid requests from the same Worker egress IP range.  
**Suggested fix:** Use [Cloudflare Rate Limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/) (configurable in the Cloudflare dashboard without code changes) to cap requests per IP. Alternatively, add a simple in-Worker token bucket using the Worker's Durable Objects if per-IP tracking is needed.  
**Related ADR:** ADR-007, ADR-008

---

## Medium

### IMP-006 — Add Cloudflare KV transcript caching
**File:** `src/worker.js` — not present; `wrangler.toml` — no KV binding  
**Problem:** Every request for the same video ID re-fetches ~200–400KB of YouTube HTML and the caption file. Under repeated use, this increases latency, consumes CF CPU budget, and makes repeated requests to YouTube from the same IP range more likely to trigger bot-detection.  
**Suggested fix:** Add a KV namespace binding in `wrangler.toml` (`[[kv_namespaces]] binding = "TRANSCRIPT_CACHE"`). In `fetchTranscript()`, check `env.TRANSCRIPT_CACHE.get(videoId)` before fetching; on cache miss, store the result with a TTL of e.g. 24 hours: `env.TRANSCRIPT_CACHE.put(videoId, JSON.stringify(result), { expirationTtl: 86400 })`.  
**Related ADR:** ADR-008

---

### IMP-007 — Expose available caption languages to the user
**File:** `src/worker.js` lines 97–107; `public/app.js` — no language selector  
**Problem:** The Worker automatically selects the `en` track (or first available) and discards the list of available languages. Users who need a non-English transcript for a multi-language video have no way to request a specific language.  
**Suggested fix:** Return `availableLanguages: captionTracks.map(t => ({ code: t.languageCode, name: t.name?.simpleText }))` in the API response. Render a `<select>` dropdown in the UI (shown only when more than one language is available) and re-fetch or re-select the track client-side or by sending the preferred language code back to the API.

---

### IMP-008 — Implement stale-while-revalidate or cache versioning for the service worker
**File:** `public/sw.js` line 1, lines 33–43  
**Problem:** The cache name `'yt-transcript-v1'` must be manually bumped on every deployment that changes static files. If the cache name is not updated, users continue receiving the old `app.js` or `style.css` until they manually clear browser data.  
**Suggested fix:** Inject the deployment version (e.g., a git commit hash or timestamp) into `CACHE_NAME` at deploy time using a `wrangler.toml` variable or a small build script. Alternatively, switch `app.js` and `style.css` to a stale-while-revalidate strategy: serve from cache immediately, but always fetch the latest in the background and update the cache.

---

### IMP-009 — Remove portrait-only orientation lock
**File:** `public/manifest.json` line 7  
**Problem:** `"orientation": "portrait"` prevents the app from rotating to landscape on tablets or when the user rotates their phone. For a text-reading app, landscape orientation is useful.  
**Suggested fix:** Remove the `"orientation"` key entirely (defaults to no restriction) or set it to `"any"`.

---

### IMP-010 — Encapsulate mutable state in app.js
**File:** `public/app.js` line 18  
**Problem:** `let currentData = null` is a module-level mutable variable mutated by three separate event handlers (submit, save, copy). Rapid sequential submissions can leave `currentData` in an inconsistent state where the displayed transcript and the saved file correspond to different requests.  
**Suggested fix:** Disable the form during a pending request (already done for the button, but the `hideResult()` call sets `currentData = null` before the new response arrives, which means if the user somehow triggers save during the in-flight request, `currentData` is null). Consider tying `currentData` strictly to the displayed result and only updating it atomically when the full response is rendered.

---

### IMP-011 — Split Worker into separate modules
**File:** `src/worker.js` — 130 lines, 6 functions  
**Problem:** All logic (routing, CORS, request parsing, video ID extraction, HTML scraping, caption parsing, response formatting) is in a single file. This will become difficult to test and maintain as features are added.  
**Suggested fix:** Extract into modules: `src/router.js` (routing + CORS), `src/transcript.js` (YouTube fetch + parse), `src/utils.js` (extractVideoId, jsonResponse). Cloudflare Workers support ES module imports natively.

---

## Low

### IMP-012 — Add a `charset=utf-8` to the `<meta charset>` (already present — verify Blob encoding)
**File:** `public/app.js` line 58  
**Problem:** The Blob is created with `{ type: 'text/plain;charset=utf-8' }`. This is correct. However, multi-language transcripts containing CJK, Arabic, or emoji characters depend on the browser honouring this charset declaration. This is a low-risk item — modern browsers handle it correctly — but worth a note for future testing with non-Latin scripts.

---

### IMP-013 — Add a `<noscript>` fallback in index.html
**File:** `public/index.html` — not present  
**Problem:** If JavaScript is disabled, the page renders an empty form with non-functional buttons and no explanation.  
**Suggested fix:** Add `<noscript>This app requires JavaScript.</noscript>` inside `<main>`.

---

### IMP-014 — Include all available caption languages in the saved .txt filename or header
**File:** `public/app.js` lines 57–58  
**Problem:** The saved file is named `transcript-{videoId}.txt`. If the user saves transcripts for the same video in multiple languages (currently not possible, but after IMP-007 it would be), files would overwrite each other.  
**Suggested fix:** Include the language code in the filename: `transcript-{videoId}-{language}.txt`.

---

## Summary Table

| ID | Priority | Area | One-line description |
|---|---|---|---|
| IMP-001 | Critical | Worker / Reliability | Structured JSON extraction instead of string-split |
| IMP-002 | Critical | Worker / Reliability | Dynamic CONSENT cookie instead of hardcoded 2021 value |
| IMP-003 | High | PWA / Android install | Add PNG icons to manifest |
| IMP-004 | High | Security | Restrict CORS from wildcard `*` to same-origin |
| IMP-005 | High | Security / Stability | Add rate limiting on transcript API |
| IMP-006 | Medium | Performance | KV caching for transcript responses |
| IMP-007 | Medium | UX | Expose + let user select caption language |
| IMP-008 | Medium | Deployment | Automate service worker cache versioning |
| IMP-009 | Medium | UX | Remove portrait-only orientation lock |
| IMP-010 | Medium | Code quality | Encapsulate mutable state in app.js |
| IMP-011 | Medium | Maintainability | Split Worker into ES modules |
| IMP-012 | Low | Correctness | Verify Blob encoding for non-Latin transcripts |
| IMP-013 | Low | UX | Add `<noscript>` fallback |
| IMP-014 | Low | UX | Include language code in saved .txt filename |
