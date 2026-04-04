# Security Review — YT Transcript PWA

**Reviewer role:** Security Architect  
**Date:** 2026-04-04  
**Codebase revision:** `7308ff1` (branch `claude/youtube-transcript-pwa-qPEZ9`)  
**Scope:** All source files in this repository.  
**Methodology:** Manual code review + STRIDE threat modelling.

> Every finding is traced to a specific file and line. No speculative threats are included — only those grounded in the actual code.

---

## 1. Executive Summary

The application is a Cloudflare Worker that proxies YouTube transcript extraction and serves a vanilla-JS PWA. It has a small attack surface and no user accounts, no payments, and no sensitive personal data. The primary security risks fall into three categories:

1. **Open API with no active rate limiting** — the transcript endpoint is unauthenticated and the KV-based rate limiter is currently disabled by default configuration.
2. **Unvalidated outbound URL (SSRF)** — the Worker fetches a URL (`track.baseUrl`) sourced from a third-party JSON payload without verifying the destination domain.
3. **Missing HTTP security response headers** — no CSP, no `X-Frame-Options`, no `X-Content-Type-Options` on any response.

One finding is rated **High**, four are **Medium**, and the remainder are **Low** or **Informational**. No Critical vulnerabilities were identified.

---

## 2. Scope and Assets

| Asset | Location | Sensitivity |
|---|---|---|
| Cloudflare Worker (API + static host) | `src/worker.js` `src/transcript.js` `src/utils.js` | Medium — processes outbound HTTP |
| PWA frontend | `public/` | Low — no user credentials |
| Service worker cache | Browser Cache API | Low — cached static files only |
| KV namespace `TRANSCRIPT_CACHE` | Cloudflare KV (optional) | Low — public transcript text |
| KV namespace `RATE_KV` | Cloudflare KV (optional) | Low — IP-keyed counters |
| `wrangler.toml` | Repository root | Low — no secrets currently present |

---

## 3. System Architecture and Trust Boundaries

```
┌──────────────────────────────────────────────────────────┐
│ TRUST BOUNDARY 1: User Device                            │
│                                                          │
│  ┌─────────────────────────────────┐                     │
│  │ Browser                         │                     │
│  │  ├─ PWA Shell (HTML/CSS/JS)     │                     │
│  │  └─ Service Worker (Cache API)  │                     │
│  └──────────────┬──────────────────┘                     │
│                 │ HTTPS POST /api/transcript              │
└─────────────────┼────────────────────────────────────────┘
                  │
┌─────────────────▼────────────────────────────────────────┐
│ TRUST BOUNDARY 2: Cloudflare Edge                        │
│                                                          │
│  ┌─────────────────────────────────────────────────────┐ │
│  │ Cloudflare Worker                                   │ │
│  │  ├─ Router (worker.js)                              │ │
│  │  ├─ Rate limiter (worker.js:57) — inactive default  │ │
│  │  ├─ Transcript fetcher (transcript.js)              │ │
│  │  └─ Static asset proxy (env.ASSETS)                 │ │
│  └──────────────┬──────────────────────────────────────┘ │
│                 │ HTTPS (3 sequential outbound requests)  │
└─────────────────┼────────────────────────────────────────┘
                  │
┌─────────────────▼────────────────────────────────────────┐
│ TRUST BOUNDARY 3: YouTube (external, untrusted)          │
│  ├─ youtube.com/       (consent cookie prefetch)         │
│  ├─ youtube.com/watch  (watch page HTML)                 │
│  └─ {track.baseUrl}    (timedtext caption JSON) ◄── SSRF │
└──────────────────────────────────────────────────────────┘
```

**Data flows carrying user-supplied input:**

| # | Flow | User input | Sanitised? |
|---|---|---|---|
| 1 | Browser → Worker `body.url` | YouTube URL | `extractVideoId()` regex — `[a-zA-Z0-9_-]{11}` only |
| 2 | Browser → Worker `body.lang` | Language code | Type-checked, not length/pattern validated |
| 3 | Worker → YouTube `videoId` in URL | Derived from 1 | Regex-validated — safe |
| 4 | Worker → KV cache key | `videoId:lang` | videoId safe; lang uncapped |
| 5 | YouTube JSON → Worker `track.baseUrl` | Third-party | **Not validated** — see SEC-002 |

---

## 4. STRIDE Threat Model

### 4.1 Spoofing

| ID | Threat | Asset targeted | Likelihood | Impact | Rating |
|---|---|---|---|---|---|
| S1 | Non-browser clients set arbitrary `Origin` header, bypassing CORS allowlist | `/api/transcript` | High | Low | **Low** |
| S2 | Worker impersonates a Chrome browser to YouTube (`CHROME_UA`) | YouTube scraping | High | Low | Informational |
| S3 | `CF-Connecting-IP` spoofing to defeat rate limiter | Rate limiter | Low | Medium | **Low** |

**S1 detail — CORS as authentication:**
`getAllowedOrigin()` (`src/utils.js` lines 28–34) checks the `Origin` request header against an allowlist. CORS headers prevent cross-origin browser requests. They do **not** prevent server-side scripts, `curl`, or mobile apps from setting `Origin: https://yt-transcript-pwa.example.workers.dev` and accessing the API freely. CORS is not an authentication mechanism.

*Impact:* Anyone who discovers the deployed URL can call the API regardless of `ALLOWED_ORIGIN`. This is acceptable for a personal tool but must be understood as such.

**S3 detail — CF-Connecting-IP:**
`isRateLimited()` (`src/worker.js` line 59) uses `CF-Connecting-IP`. On Cloudflare Workers, this header is set by Cloudflare infrastructure and **cannot** be overridden by the caller. Not a real risk, but documented for completeness.

---

### 4.2 Tampering

| ID | Threat | Asset targeted | Likelihood | Impact | Rating |
|---|---|---|---|---|---|
| T1 | `track.baseUrl` from YouTube JSON used in outbound fetch without domain validation — SSRF | Worker outbound HTTP | Low | Medium | **Medium** |
| T2 | `lang` parameter: no length or character-set validation | KV cache key, track lookup | Low | Low | **Low** |
| T3 | Malicious video title/transcript content injected into DOM | Browser | Very Low | Low | **Low** |
| T4 | KV rate-limit counter TOCTOU race allows burst above threshold | Rate limiter | Medium | Low | **Low** |

**T1 detail — SSRF via `track.baseUrl`:**
`src/transcript.js` line 105:
```js
const captionUrl = `${track.baseUrl}&fmt=json3`;
const captionResponse = await fetch(captionUrl);   // ← unvalidated URL
```
`track.baseUrl` originates from YouTube's embedded `ytInitialPlayerResponse` JSON, extracted by `extractPlayerResponse()`. Under normal conditions this is always a `*.youtube.com` or `*.googlevideo.com` timedtext URL. However, if YouTube's JSON were compromised (e.g., via a BGP hijack or if the bracket-counting extractor inadvertently over-parses into attacker-injected content), the Worker would make an arbitrary outbound request to the embedded URL.

Cloudflare Workers block private/loopback IP ranges by default, limiting lateral movement. The real risk is using the Worker as an open relay to probe external infrastructure.

*Recommended fix:*
```js
// Before fetching captionUrl, validate the destination domain
const parsedCaption = new URL(captionUrl);
const allowed = ['youtube.com', 'googlevideo.com', 'ytimg.com', 'google.com'];
const hostOk = allowed.some(d => parsedCaption.hostname === d || parsedCaption.hostname.endsWith(`.${d}`));
if (!parsedCaption.protocol === 'https:' || !hostOk) {
  throw new Error('No transcript available for this video');
}
```

**T3 detail — DOM injection:**
YouTube video titles and transcript text are rendered using `textContent` and `textarea.value` (`public/app.js` lines 78, 80), not `innerHTML`. Language names use `opt.textContent` (line 88). These are safe DOM write APIs — no XSS vector exists here. The download filename (`a.download`, line 111) uses the regex-validated `videoId` and the YouTube-sourced `language` code. Safe.

**T4 detail — Rate limiter race condition:**
`src/worker.js` lines 62–64:
```js
const count = parseInt((await env.RATE_KV.get(key)) || '0', 10);  // read
if (count >= 20) return true;
await env.RATE_KV.put(key, String(count + 1), { expirationTtl: 60 }); // write
```
KV is eventually consistent. Concurrent requests that read before any write will all see the same count and all pass the check, allowing a burst exceeding the 20 req/min limit. Since rate limiting is currently disabled (KV not configured), this is a latent defect that will manifest when RATE_KV is activated.

*Recommended fix:* Use Cloudflare Durable Objects for atomic counters, or rely on the Cloudflare WAF rate limiting rule (no TOCTOU issue) instead of in-Worker KV logic.

---

### 4.3 Repudiation

| ID | Threat | Asset targeted | Likelihood | Impact | Rating |
|---|---|---|---|---|---|
| R1 | No request logging — abuse cannot be investigated after the fact | All | High | Low | **Low** |
| R2 | `predeploy` script modifies `sw.js` without creating a git commit, creating deployment/source drift | Build pipeline | Medium | Low | **Low** |

**R1 detail:**
The Worker has zero application-level logging. There are no `console.log` statements, no external log shipping (e.g., Logpush), and no request IDs. If the service is abused or experiences intermittent failures, there is no post-hoc investigation capability.

Cloudflare provides basic request analytics on the dashboard (paid plans: Logpush to R2/S3). For a personal tool this is acceptable, but worth acknowledging.

**R2 detail:**
`scripts/inject-version.js` overwrites `public/sw.js` in-place before deployment. After running `npm run deploy`, the working tree contains a modified `sw.js` with a stamped SHA that is no longer in git. If the user commits and pushes at this point, the stamped SHA becomes the committed value — immediately stale after the next commit. The git history of `sw.js` will always lag one commit behind. This is a build reproducibility concern more than a security concern, but it can complicate incident response.

---

### 4.4 Information Disclosure

| ID | Threat | Asset targeted | Likelihood | Impact | Rating |
|---|---|---|---|---|---|
| I1 | Raw `e.message` from internal errors returned to API callers | API responses | Medium | Low | **Low** |
| I2 | `fromCache: true` field exposes caching architecture | API responses | High | Very Low | Informational |
| I3 | Git SHA in `sw.js` `CACHE_NAME` exposes deployment history | Service worker | High | Very Low | Informational |
| I4 | `wrangler.toml` with `ALLOWED_ORIGIN` committed to version control | Repository | High | Low | **Low** |

**I1 detail:**
`src/worker.js` line 48:
```js
return jsonResponse({ error: e.message || 'Failed to fetch transcript' }, 404, origin);
```
The raw JavaScript error message from `fetchTranscript()` is forwarded to the caller. Current error messages (e.g., `"Failed to fetch YouTube page"`, `"No transcript available"`) are generic. However, future code changes inside the try-block could produce messages that reveal internal URLs, file paths, or YouTube API response details. Recommend wrapping in a safe, fixed message set and logging the raw error server-side (when logging is available).

**I4 detail:**
`wrangler.toml` is committed to the repository. It currently contains `ALLOWED_ORIGIN = ""` (no secret). However, the pattern of committing `wrangler.toml` means any future secret added to `[vars]` would be exposed in git history. Secrets should use Wrangler secrets (`wrangler secret put`) rather than `[vars]`.

---

### 4.5 Denial of Service

| ID | Threat | Asset targeted | Likelihood | Impact | Rating |
|---|---|---|---|---|---|
| D1 | Rate limiting disabled by default — Cloudflare free-tier quota exhaustible | Worker quota | High | High | **High** |
| D2 | 3 sequential outbound requests per API call — 3× amplification | YouTube / Worker CPU | Medium | Medium | **Medium** |
| D3 | `fetchConsentCookie()` not cached — adds a full YouTube round-trip to every request | Worker latency / YouTube | High | Medium | **Medium** |
| D4 | No request body size cap before `request.json()` | Worker memory | Low | Low | **Low** |
| D5 | Bracket-counting parser iterates over ~300 KB HTML per request | Worker CPU (10 ms limit) | Low | Low | **Low** |

**D1 detail — highest severity finding:**
`src/worker.js` line 58: `if (!env?.RATE_KV) return false;`. `wrangler.toml` has `RATE_KV` commented out. This means `isRateLimited()` returns `false` on every invocation — rate limiting is completely inactive in the current deployment configuration. Any caller can send unlimited requests. On the Cloudflare free tier this exhausts the 100,000 req/day quota. Combined with D2 (3× YouTube amplification), a modest 33,000 API calls would exhaust both the Worker quota and generate 99,000 requests to YouTube from Cloudflare's egress IP ranges, likely triggering YouTube bot-detection for all users.

*Required action:* Uncomment and configure `RATE_KV` in `wrangler.toml`, **or** create a Cloudflare WAF rate limiting rule at the dashboard level (no code required, enforced at the edge before the Worker runs).

**D3 detail — fetchConsentCookie() on every request:**
`src/transcript.js` line 63 calls `fetchConsentCookie()` unconditionally for every transcript request. `fetchConsentCookie()` makes a full HTTP GET to `https://www.youtube.com/`. This adds ~100–300ms of latency and consumes 1 extra outbound request per transcript call. The consent cookie typically has a multi-hour validity but is fetched fresh every time.

*Recommended fix:* Cache the consent cookie value in a module-level variable with a timestamp; re-fetch only if older than, say, 1 hour:
```js
let _cookieCache = { value: null, fetchedAt: 0 };
async function fetchConsentCookie() {
  if (_cookieCache.value && (Date.now() - _cookieCache.fetchedAt) < 3_600_000) {
    return _cookieCache.value;
  }
  // ... existing fetch logic ...
  _cookieCache = { value: cookie, fetchedAt: Date.now() };
  return cookie;
}
```
Note: Cloudflare Workers isolates are recycled periodically, so this in-memory cache is best-effort, not persistent. A KV entry with a short TTL would be more reliable.

---

### 4.6 Elevation of Privilege

| ID | Threat | Asset targeted | Likelihood | Impact | Rating |
|---|---|---|---|---|---|
| E1 | No authentication — any caller has full API access | Entire API | High | Low | **Low** |
| E2 | `lang` parameter accepted as a raw string with no length cap | KV key, Worker memory | Low | Low | **Low** |
| E3 | No `wrangler secret` usage pattern — risk of future secrets in `[vars]` | Repository security | Low | High | **Low** |

**E2 detail:**
`src/worker.js` line 42:
```js
const lang = typeof body.lang === 'string' && body.lang.length > 0 ? body.lang : null;
```
A caller can send a 10 MB string as `body.lang`. It would be passed to `captionTracks.find()` as a comparison target and, if KV is enabled, used as part of the KV key (`${videoId}:${lang}`). KV keys are capped at 512 bytes by Cloudflare, so KV write would fail (caught and swallowed). The string comparison would succeed without issue. The practical risk is minimal but a length cap (`body.lang.length > 0 && body.lang.length <= 10`) is trivial to add.

---

## 5. Missing Security Controls

The following controls are absent from the codebase and are not compensated for elsewhere.

### 5.1 HTTP Security Response Headers

The Worker routes all non-API requests through `env.ASSETS.fetch(request)` (`src/worker.js` line 18) and returns API responses via `jsonResponse()` (`src/utils.js` lines 17–22). Neither path adds security headers.

| Header | Purpose | Current status |
|---|---|---|
| `Content-Security-Policy` | Restricts script/style/frame sources; prevents XSS | **Absent** |
| `X-Content-Type-Options: nosniff` | Prevents MIME-type sniffing attacks | **Absent** |
| `X-Frame-Options: DENY` | Prevents clickjacking via iframe embedding | **Absent** |
| `Referrer-Policy: strict-origin-when-cross-origin` | Limits referrer header leakage | **Absent** |
| `Permissions-Policy` | Restricts browser feature access (camera, geolocation, etc.) | **Absent** |
| `Strict-Transport-Security` | Forces HTTPS; prevents protocol downgrade | Provided by Cloudflare edge — not in Worker code |

*Recommended fix:* Intercept static asset responses in the Worker and add headers before returning:
```js
// In the fetch handler, after env.ASSETS.fetch(request):
const assetResponse = await env.ASSETS.fetch(request);
const response = new Response(assetResponse.body, assetResponse);
response.headers.set('X-Content-Type-Options', 'nosniff');
response.headers.set('X-Frame-Options', 'DENY');
response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
response.headers.set(
  'Content-Security-Policy',
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none';"
);
return response;
```
For HTML responses specifically, an appropriate CSP would be:
`"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none';"`
No `unsafe-inline` is required since `app.js` is a separate file and no inline event handlers are used in `index.html`.

### 5.2 No Subresource Integrity

All scripts and styles are same-origin, so SRI is not required. ✅

### 5.3 No `npm` Lock File

`package-lock.json` is absent from the repository. `wrangler` is pinned to `^3.0.0` (minor-compatible). Without a lock file, `npm install` can resolve to a different wrangler patch version on each developer machine. Recommendation: commit `package-lock.json`.

---

## 6. Legal and Compliance Notes

These are not security vulnerabilities but are material risks.

| Item | Detail |
|---|---|
| YouTube ToS | Scraping `youtube.com/watch` HTML violates YouTube's Terms of Service (Section 5.2). The service could be blocked or the Cloudflare account receive a DMCA/ToS notice. |
| Copyright | Cached transcripts (in `TRANSCRIPT_CACHE` KV) may constitute copyright-protected content. 24-hour retention may be acceptable as transient caching. |
| GDPR | The `&gl=US` parameter requests US locale from YouTube. This reduces GDPR consent gate exposure but does not eliminate it for users in the EU accessing the service. The Worker does not store personal data. |

---

## 7. Risk Register

Findings ordered by risk rating.

| ID | STRIDE | Title | Severity | Effort to fix | Status |
|---|---|---|---|---|---|
| D1 | DoS | Rate limiting inactive by default | **High** | Low (configure KV or WAF rule) | Open |
| T1 | Tampering | `track.baseUrl` fetched without domain validation (SSRF) | **Medium** | Low (3-line URL check) | Open |
| D3 | DoS | `fetchConsentCookie()` not cached — round-trip on every request | **Medium** | Low (in-memory cache) | Open |
| D2 | DoS | 3 outbound requests per API call amplifies DoS impact | **Medium** | Depends on D3 fix + KV cache | Partially mitigated by KV cache (when enabled) |
| SEC-HDR | Info Disclosure / Tampering | Missing HTTP security headers (CSP, X-Frame-Options, etc.) | **Medium** | Low (add header middleware in worker.js) | Open |
| I1 | Info Disclosure | Raw `e.message` returned to API callers | **Low** | Low (wrap in fixed message set) | Open |
| T4 | Tampering | TOCTOU race in KV rate limiter | **Low** | Medium (Durable Objects or WAF rule) | Latent (rate limiting inactive) |
| T2 | Tampering | `lang` parameter not length-capped | **Low** | Trivial (add `.length <= 10` check) | Open |
| S1 | Spoofing | CORS not enforced for non-browser clients | **Low** | Accepted (CORS is browser-only) | By design |
| E3 | Elevation | Future secrets risk if added to `[vars]` in wrangler.toml | **Low** | Low (document pattern, use `wrangler secret`) | Open |
| R2 | Repudiation | `predeploy` modifies sw.js without git commit | **Low** | Medium (change build pipeline) | Open |
| I4 | Info Disclosure | `wrangler.toml` with ALLOWED_ORIGIN committed to git | **Low** | Accepted (no secret currently) | Monitored |
| R1 | Repudiation | No request logging | **Low** | Medium (Cloudflare Logpush) | Accepted |
| I2 | Info Disclosure | `fromCache: true` exposes caching internals | Informational | Trivial (remove field) | Open |
| I3 | Info Disclosure | Git SHA in sw.js CACHE_NAME | Informational | Accepted | By design |
| S2 | Spoofing | Worker spoofs Chrome User-Agent to YouTube | Informational | Accepted (inherent to approach) | By design |

---

## 8. Prioritised Remediation Recommendations

### Immediate (before exposing to any audience beyond personal use)

**R1. Activate rate limiting (D1)**  
Uncomment `RATE_KV` in `wrangler.toml`, run `wrangler kv:namespace create RATE_KV`, fill in the IDs. Alternatively, create a Cloudflare WAF rate limiting rule in the dashboard — this is enforced at the edge before the Worker runs and has no TOCTOU issue.

**R2. Validate `track.baseUrl` domain before fetching (T1)**  
`src/transcript.js`, after line 105. Add:
```js
const parsedCaption = new URL(`${track.baseUrl}&fmt=json3`);
const ALLOWED_CAPTION_HOSTS = ['youtube.com', 'googlevideo.com', 'ytimg.com'];
const hostAllowed = ALLOWED_CAPTION_HOSTS.some(
  (h) => parsedCaption.hostname === h || parsedCaption.hostname.endsWith(`.${h}`)
);
if (parsedCaption.protocol !== 'https:' || !hostAllowed) {
  throw new Error('No transcript available for this video');
}
const captionUrl = parsedCaption.toString();
```

**R3. Add HTTP security headers to all responses (SEC-HDR)**  
In `src/worker.js`, replace the `env.ASSETS.fetch(request)` return with a header-augmented response. Wrap API responses similarly.

### Short-term

**R4. Cache the consent cookie in-memory (D3)**  
Add a module-level `{ value, fetchedAt }` cache in `src/transcript.js` to avoid the extra YouTube round-trip on every request.

**R5. Limit `lang` parameter length (T2)**  
`src/worker.js` line 42: add `&& body.lang.length <= 20` to the validation predicate.

**R6. Wrap internal errors before returning (I1)**  
`src/worker.js` line 48: map known error messages to safe responses and log (or discard) the raw message.

**R7. Commit `package-lock.json`**  
Run `npm install` and commit `package-lock.json` to pin the exact wrangler version.

### Long-term / Operational

**R8. Add Cloudflare Logpush for audit logging (R1)**  
Push Worker request logs to R2 or an external SIEM for incident response capability.

**R9. Move to WAF rate limiting as primary defence (T4)**  
Replace the TOCTOU-vulnerable in-Worker KV counter with a Cloudflare WAF rate limiting rule as the primary rate-limiting mechanism. Keep the KV fallback as secondary.

**R10. Document `wrangler secret` pattern (E3)**  
Add a comment to `wrangler.toml` explicitly warning that future secrets must use `wrangler secret put`, not `[vars]`, to keep them out of git history.
