# Fix Plan — 14 GitHub Issues

> Derived from `Improvements_log.md` and the current source files. Every change is traced to an exact file and line. Issues are sequenced to respect code dependencies and minimise merge conflicts.

---

## Dependency graph

```
IMP-001  IMP-002              ← fix first (critical, self-contained)
    ↓
IMP-011  (module split)       ← refactor before adding features on top
    ├── IMP-006 (KV cache)
    └── IMP-007 (lang select) → IMP-014 (lang in filename)

IMP-003  IMP-009              ← manifest changes, batch together
IMP-004  IMP-005              ← security, no code dependency
IMP-008  IMP-010  IMP-013     ← frontend housekeeping, independent
IMP-012                       ← manual testing, last
```

---

## Phase 1 — Critical reliability  
*Issues: #1 (IMP-001), #2 (IMP-002)*  
**Files changed:** `src/worker.js` only

### IMP-001 — Structured `ytInitialPlayerResponse` extraction

**Current code (`worker.js` lines 84–95):**
```js
const captionSplit = html.split('"captions":');
const rawJson = captionSplit[1].split(',"videoDetails"')[0];
const captionsJson = JSON.parse(rawJson);
```

**Replace with a bracket-counting JSON extractor:**

Add a new helper function `extractPlayerResponse(html)` above `fetchTranscript()`:

```js
function extractPlayerResponse(html) {
  const marker = 'var ytInitialPlayerResponse = ';
  const start = html.indexOf(marker);
  if (start === -1) return null;

  let depth = 0, inStr = false, escape = false;
  const from = start + marker.length;

  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (escape)          { escape = false; continue; }
    if (ch === '\\' && inStr) { escape = true;  continue; }
    if (ch === '"')      { inStr = !inStr;  continue; }
    if (inStr)           continue;
    if (ch === '{')      depth++;
    if (ch === '}' && --depth === 0) return JSON.parse(html.slice(from, i + 1));
  }
  return null;
}
```

Replace the split/parse block in `fetchTranscript()` (lines 83–101) with:

```js
const playerResponse = extractPlayerResponse(html);
if (!playerResponse) {
  throw new Error('No transcript available for this video');
}
const captionTracks =
  playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
if (!captionTracks || captionTracks.length === 0) {
  throw new Error('No transcript available for this video');
}
```

---

### IMP-002 — Dynamic CONSENT / SOCS cookie

**Current code (`worker.js` line 68):**
```js
Cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+119; ...',
```

**Two-part fix:**

1. Add `&gl=US` to the watch page URL to request US locale (lowest-friction GDPR bypass):
   ```js
   `https://www.youtube.com/watch?v=${videoId}&hl=en&gl=US`
   ```

2. Replace the hardcoded cookie with a live prefetch of the consent cookie. Add a new helper `fetchConsentCookie()` and call it once per `fetchTranscript()` invocation:

   ```js
   async function fetchConsentCookie() {
     try {
       const res = await fetch('https://www.youtube.com/', {
         headers: { 'User-Agent': CHROME_UA },
         redirect: 'follow',
       });
       const raw = res.headers.get('set-cookie') || '';
       const socs = raw.match(/SOCS=([^;,\s]+)/);
       if (socs) return `SOCS=${socs[1]}`;
       const consent = raw.match(/CONSENT=([^;,\s]+)/);
       if (consent) return `CONSENT=${consent[1]}`;
     } catch { /* fall through */ }
     return 'CONSENT=YES+1';
   }
   ```

   Extract the User-Agent string to a named constant at the top of the file:
   ```js
   const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
   ```

   In `fetchTranscript()`, replace the hardcoded cookie line:
   ```js
   const cookie = await fetchConsentCookie();
   // then use cookie in the fetch headers
   Cookie: cookie,
   ```

---

## Phase 2 — Architecture refactor (enables phases 4–5)
*Issue: #11 (IMP-011)*  
**Files changed:** `src/worker.js` split into `src/worker.js` + `src/transcript.js` + `src/utils.js`

No behaviour change — pure module extraction.

### New file layout

**`src/utils.js`** — extract `corsHeaders()` and `jsonResponse()`:
```js
export const CHROME_UA = 'Mozilla/5.0 ...';

export function corsHeaders(origin = '*') {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

export function jsonResponse(data, status = 200, origin = '*') {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) },
  });
}
```

**`src/transcript.js`** — extract `extractVideoId()`, `extractPlayerResponse()`, `fetchConsentCookie()`, `fetchTranscript()`:
```js
import { CHROME_UA } from './utils.js';

export function extractVideoId(url) { ... }
function extractPlayerResponse(html) { ... }
async function fetchConsentCookie() { ... }
export async function fetchTranscript(videoId, lang = null) { ... }
```

**`src/worker.js`** — becomes router only:
```js
import { jsonResponse, corsHeaders } from './utils.js';
import { extractVideoId, fetchTranscript } from './transcript.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS')
      return new Response(null, { headers: corsHeaders(origin) });

    if (request.method === 'POST' && url.pathname === '/api/transcript')
      return handleTranscript(request, env, origin);

    return env.ASSETS.fetch(request);
  },
};
```

*Note: the `origin` parameter is threaded through here in preparation for IMP-004 (CORS restriction) in Phase 3.*

---

## Phase 3 — Security
*Issues: #4 (IMP-004), #5 (IMP-005)*  
**Files changed:** `src/worker.js`, `src/utils.js`, `wrangler.toml`

### IMP-004 — Restrict CORS to same-origin

After the Phase 2 module split, `corsHeaders()` in `src/utils.js` already accepts an `origin` parameter. Now add the allowlist check in `src/worker.js`:

```js
// wrangler.toml — add:
[vars]
ALLOWED_ORIGIN = "https://yt-transcript-pwa.YOUR_ACCOUNT.workers.dev"
```

```js
// src/worker.js
function getAllowedOrigin(requestOrigin, env) {
  const allowed = [
    env.ALLOWED_ORIGIN,
    'http://localhost:8787',  // wrangler dev
  ].filter(Boolean);
  return allowed.includes(requestOrigin) ? requestOrigin : '';
}
```

Pass the resolved origin down to `jsonResponse()` and `corsHeaders()`.

### IMP-005 — Rate limiting

**Recommended approach (no code change):** Configure a Cloudflare WAF Rate Limiting rule in the dashboard:
- Path: `/api/transcript`
- Method: `POST`
- Threshold: 20 requests per minute per IP
- Action: Block (return 429)

**Optional in-Worker fallback** using KV (can be implemented alongside IMP-006's KV namespace):
```js
async function checkRateLimit(ip, env) {
  const key = `rate:${ip}`;
  const count = parseInt(await env.CACHE_KV.get(key) || '0');
  if (count >= 20) return false;
  await env.CACHE_KV.put(key, String(count + 1), { expirationTtl: 60 });
  return true;
}
```

---

## Phase 4 — PWA correctness
*Issues: #3 (IMP-003), #9 (IMP-009)*  
**Files changed:** `public/manifest.json`, `public/icons/`, `scripts/generate-icons.js`

### IMP-003 — PNG icons

Add a one-time icon generation script (run once, commit outputs):

```js
// scripts/generate-icons.js  (requires: npm install --save-dev sharp)
import sharp from 'sharp';
import { readFileSync } from 'fs';

const svg192 = readFileSync('public/icons/icon-192.svg');
const svg512 = readFileSync('public/icons/icon-512.svg');

await sharp(svg192).resize(192, 192).png().toFile('public/icons/icon-192.png');
await sharp(svg512).resize(512, 512).png().toFile('public/icons/icon-512.png');
console.log('Icons generated.');
```

Add `generate-icons` script to `package.json`:
```json
"scripts": {
  "generate-icons": "node scripts/generate-icons.js",
  "dev": "wrangler dev",
  "deploy": "wrangler deploy"
}
```

Update `public/manifest.json` to add PNG entries before the SVG ones (PNG first = Chrome prefers it):
```json
"icons": [
  { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png" },
  { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" },
  { "src": "/icons/icon-192.svg", "sizes": "192x192", "type": "image/svg+xml" },
  { "src": "/icons/icon-512.svg", "sizes": "512x512", "type": "image/svg+xml" }
]
```

### IMP-009 — Remove portrait lock

In `public/manifest.json` line 7: delete the `"orientation": "portrait"` line entirely.

---

## Phase 5 — Performance
*Issue: #6 (IMP-006)*  
**Files changed:** `wrangler.toml`, `src/transcript.js`, `src/worker.js`  
*Requires Phase 2 (module split) to be complete.*

### IMP-006 — KV transcript caching

**`wrangler.toml`** — add KV namespace:
```toml
[[kv_namespaces]]
binding = "TRANSCRIPT_CACHE"
id     = "FILL_IN_AFTER_wrangler_kv_namespace_create"
```

**`src/transcript.js`** — wrap `fetchTranscript()` with cache read/write:
```js
export async function fetchTranscript(videoId, lang, env) {
  const cacheKey = lang ? `${videoId}:${lang}` : videoId;

  if (env?.TRANSCRIPT_CACHE) {
    const cached = await env.TRANSCRIPT_CACHE.get(cacheKey, 'json');
    if (cached) return { ...cached, fromCache: true };
  }

  const result = await fetchTranscriptFromYouTube(videoId, lang);

  if (env?.TRANSCRIPT_CACHE) {
    await env.TRANSCRIPT_CACHE.put(cacheKey, JSON.stringify(result), {
      expirationTtl: 86400, // 24 hours
    });
  }

  return result;
}
```

Rename existing `fetchTranscript()` to `fetchTranscriptFromYouTube()` internally.

Pass `env` from `src/worker.js` → `handleTranscript()` → `fetchTranscript()`.

---

## Phase 6 — Language selection feature
*Issues: #7 (IMP-007), #14 (IMP-014)*  
**Files changed:** `src/transcript.js`, `public/app.js`, `public/index.html`, `public/style.css`  
*Requires Phase 2 (module split) to be complete. IMP-014 is bundled here.*

### IMP-007 — Backend: expose available languages + accept `lang` param

In `src/transcript.js`, update return value:
```js
return {
  transcript,
  title,
  language: track.languageCode,
  videoId,
  availableLanguages: captionTracks.map(t => ({
    code: t.languageCode,
    name: t.name?.simpleText || t.languageCode,
  })),
};
```

Accept optional `lang` in request body (`src/worker.js` → `handleTranscript()`):
```js
const lang = body.lang || null;
const result = await fetchTranscript(videoId, lang, env);
```

### IMP-007 — Frontend: language selector

In `public/index.html`, add a `<select>` below the result meta section:
```html
<div id="lang-row" class="lang-row hidden">
  <label class="label" for="lang-select">Language</label>
  <select id="lang-select" class="input"></select>
</div>
```

In `public/app.js`:
- After receiving response, if `availableLanguages.length > 1`, populate the `<select>` and show `#lang-row`.
- On `change`, re-submit with the selected `lang` value included in the POST body.

### IMP-014 — Language code in saved filename

In `public/app.js` line 61, change:
```js
// before:
a.download = `transcript-${currentData.videoId}.txt`;
// after:
a.download = `transcript-${currentData.videoId}-${currentData.language || 'unknown'}.txt`;
```

---

## Phase 7 — Frontend housekeeping
*Issues: #8 (IMP-008), #10 (IMP-010), #13 (IMP-013)*  
**Files changed:** `public/sw.js`, `public/app.js`, `public/index.html`, `wrangler.toml`

### IMP-008 — Automated SW cache versioning

Add a `[vars]` entry to `wrangler.toml`:
```toml
[vars]
CACHE_VERSION = "v1"   # bump on every static-file deployment
```

Add a pre-deploy step in `package.json` that injects the current git SHA into `sw.js`:
```json
"predeploy": "node scripts/inject-version.js"
```

`scripts/inject-version.js`:
```js
import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';

const sha = execSync('git rev-parse --short HEAD').toString().trim();
const sw = readFileSync('public/sw.js', 'utf8');
writeFileSync('public/sw.js', sw.replace(
  /const CACHE_NAME = 'yt-transcript-[^']+'/,
  `const CACHE_NAME = 'yt-transcript-${sha}'`
));
```

Also update the SW registration in `public/app.js` line 2 to pass `updateViaCache: 'none'`:
```js
navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
```

### IMP-010 — Encapsulate state in app.js

In `public/app.js`, change `hideResult()` to not clear `currentData`:
```js
// before (line 96–99):
function hideResult() {
  resultEl.classList.add('hidden');
  currentData = null;       // ← remove this line
}
```

Only assign `currentData` after the full response is ready to render, just before `resultEl.classList.remove('hidden')` (line 47). This ensures save/copy always operate on the last successfully displayed transcript.

### IMP-013 — `<noscript>` fallback

In `public/index.html`, add inside `<main>` before the `<form>`:
```html
<noscript>
  <div class="status error" style="margin-top:0;margin-bottom:16px;">
    This app requires JavaScript to function.
  </div>
</noscript>
```

---

## Phase 8 — Manual testing
*Issue: #12 (IMP-012)*  
**No code change.** Verification task.

Test matrix to execute after all phases are deployed:

| Test | Video to use | Expected result |
|---|---|---|
| Japanese captions | Any Japanese YT video with captions | Kanji/hiragana renders correctly in textarea and saved .txt |
| Arabic captions | Any Arabic YT video with captions | RTL text in textarea; correct encoding in .txt file |
| Emoji in auto-captions | Any video known to have emoji in ASR | Emoji survive join + Blob download |
| Multi-language video | Any video with EN + ES captions | Language selector appears; selecting ES fetches Spanish transcript |

If encoding issues appear, add the UTF-8 BOM fix from the issue description (`public/app.js` line 58).

---

## Execution order summary

| Phase | Issues | Files | Notes |
|---|---|---|---|
| 1 | #1 #2 | `src/worker.js` | Critical — do first |
| 2 | #11 | `src/worker.js` → 3 files | Pure refactor, no behaviour change |
| 3 | #4 #5 | `src/worker.js` `src/utils.js` `wrangler.toml` | Security; IMP-005 is mainly a CF dashboard config |
| 4 | #3 #9 | `public/manifest.json` `public/icons/` | One `npm run generate-icons` then commit PNGs |
| 5 | #6 | `wrangler.toml` `src/transcript.js` | Needs Phase 2 done; requires `wrangler kv:namespace create` |
| 6 | #7 #14 | `src/transcript.js` `public/app.js` `public/index.html` | Needs Phase 2 done |
| 7 | #8 #10 #13 | `public/sw.js` `public/app.js` `public/index.html` | Independent; can batch into one PR |
| 8 | #12 | — | Manual testing |
