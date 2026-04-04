#!/usr/bin/env bash
# create-security-issues.sh
# Creates all 10 security review GitHub issues for xSakix/yt-transcript-progressive
# Prerequisites: gh auth login
set -euo pipefail

REPO="xSakix/yt-transcript-progressive"

echo "Creating security issues for $REPO ..."

gh issue create --repo "$REPO" \
  --title "[SEC-D1] Rate limiting inactive — RATE_KV not configured (High)" \
  --label "security,high-priority,bug" \
  --body "## Severity: High

## Finding
The in-Worker rate limiter in \`src/worker.js\` line 58 returns \`false\` immediately when \`env.RATE_KV\` is not bound:

\`\`\`js
async function isRateLimited(request, env) {
  if (!env?.RATE_KV) return false;  // ← always reached
  ...
}
\`\`\`

\`wrangler.toml\` has the \`RATE_KV\` KV namespace binding commented out, so rate limiting is **completely inactive** in the current deployment. Any caller can send unlimited requests, exhausting the Cloudflare free-tier quota (100,000 req/day). Combined with 3 outbound YouTube requests per API call, ~33,000 API calls exhaust the Worker quota and generate 99,000 requests to YouTube from Cloudflare egress IPs — likely triggering bot-detection for all users.

## Recommended Fix

**Option A (no code — recommended):** Create a Cloudflare WAF Rate Limiting rule in the dashboard:
- Path: \`/api/transcript\`, Method: \`POST\`
- Threshold: 20 requests/minute per IP
- Action: Block (429)

**Option B:** Uncomment and configure \`RATE_KV\` in \`wrangler.toml\`:
\`\`\`bash
wrangler kv:namespace create RATE_KV
wrangler kv:namespace create RATE_KV --preview
# then fill in the IDs in wrangler.toml and uncomment the [[kv_namespaces]] block
\`\`\`

## References
- \`src/worker.js\` lines 57–67
- \`wrangler.toml\` lines 25–34
- \`docs/security_review.md\` finding D1"

echo "✓ SEC-D1 created"

gh issue create --repo "$REPO" \
  --title "[SEC-T1] SSRF: track.baseUrl fetched without domain validation (Medium)" \
  --label "security,medium-priority,bug" \
  --body "## Severity: Medium

## Finding
\`src/transcript.js\` line 105–106 fetches a URL sourced from YouTube's embedded JSON without validating the destination domain:

\`\`\`js
const captionUrl = \`\${track.baseUrl}&fmt=json3\`;
const captionResponse = await fetch(captionUrl);  // ← unvalidated URL
\`\`\`

\`track.baseUrl\` is extracted from the parsed \`ytInitialPlayerResponse\` JSON. Under normal conditions this is always a \`*.youtube.com\` or \`*.googlevideo.com\` timedtext URL. However, if the JSON payload were tampered with (BGP hijack, parser over-extraction, or a crafted YouTube page), the Worker would make an outbound request to an arbitrary URL — effectively acting as an open relay.

Cloudflare Workers block private/loopback IPs, limiting lateral movement, but the Worker could be used to probe external infrastructure.

## Recommended Fix
Add domain validation before fetching in \`src/transcript.js\` after line 104:

\`\`\`js
const parsedCaption = new URL(\`\${track.baseUrl}&fmt=json3\`);
const ALLOWED_CAPTION_HOSTS = ['youtube.com', 'googlevideo.com', 'ytimg.com'];
const hostAllowed = ALLOWED_CAPTION_HOSTS.some(
  (h) => parsedCaption.hostname === h || parsedCaption.hostname.endsWith(\`.\${h}\`)
);
if (parsedCaption.protocol !== 'https:' || !hostAllowed) {
  throw new Error('No transcript available for this video');
}
const captionUrl = parsedCaption.toString();
\`\`\`

## References
- \`src/transcript.js\` lines 105–106
- \`docs/security_review.md\` finding T1"

echo "✓ SEC-T1 created"

gh issue create --repo "$REPO" \
  --title "[SEC-HDR] Missing HTTP security response headers — CSP, X-Frame-Options, nosniff (Medium)" \
  --label "security,medium-priority,enhancement" \
  --body "## Severity: Medium

## Finding
No HTTP security headers are set on any response. The Worker routes static requests through \`env.ASSETS.fetch(request)\` (\`src/worker.js\` line 18) and API responses through \`jsonResponse()\` (\`src/utils.js\` lines 17–22). Neither path adds security headers.

Missing headers:

| Header | Risk if absent |
|---|---|
| \`Content-Security-Policy\` | XSS, inline script injection |
| \`X-Frame-Options: DENY\` | Clickjacking via iframe |
| \`X-Content-Type-Options: nosniff\` | MIME-type sniffing attacks |
| \`Referrer-Policy\` | Referrer header leakage |
| \`Permissions-Policy\` | Unrestricted browser feature access |

## Recommended Fix
Intercept static asset responses in \`src/worker.js\` and add headers before returning:

\`\`\`js
// Replace the final return in fetch() handler:
const assetResponse = await env.ASSETS.fetch(request);
const secured = new Response(assetResponse.body, assetResponse);
secured.headers.set('X-Content-Type-Options', 'nosniff');
secured.headers.set('X-Frame-Options', 'DENY');
secured.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
secured.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
secured.headers.set(
  'Content-Security-Policy',
  \"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none';\"
);
return secured;
\`\`\`

No \`unsafe-inline\` is required — \`app.js\` is an external file and \`index.html\` has no inline event handlers.

## References
- \`src/worker.js\` line 18
- \`src/utils.js\` lines 17–22
- \`docs/security_review.md\` finding SEC-HDR"

echo "✓ SEC-HDR created"

gh issue create --repo "$REPO" \
  --title "[SEC-D3] fetchConsentCookie() called on every request — cache the result (Medium)" \
  --label "security,medium-priority,performance" \
  --body "## Severity: Medium

## Finding
\`src/transcript.js\` line 63 calls \`fetchConsentCookie()\` unconditionally on every transcript request:

\`\`\`js
async function fetchTranscriptFromYouTube(videoId, lang) {
  const cookie = await fetchConsentCookie();  // ← full HTTP round-trip every time
\`\`\`

\`fetchConsentCookie()\` makes a complete GET request to \`https://www.youtube.com/\`. This adds ~100–300ms of latency and means every single \`/api/transcript\` call generates at least 3 outbound YouTube requests (consent prefetch + watch page + caption file). This 3× amplification worsens the DoS impact described in SEC-D2 and increases the likelihood of YouTube rate-limiting the Worker's egress IP.

The consent cookie typically has a multi-hour validity but is fetched fresh every time.

## Recommended Fix
Add a module-level in-memory cache with a 1-hour TTL in \`src/transcript.js\`:

\`\`\`js
let _consentCache = { value: null, fetchedAt: 0 };

async function fetchConsentCookie() {
  if (_consentCache.value && (Date.now() - _consentCache.fetchedAt) < 3_600_000) {
    return _consentCache.value;
  }
  // ... existing fetch logic ...
  _consentCache = { value: cookie, fetchedAt: Date.now() };
  return cookie;
}
\`\`\`

Note: Worker isolates are recycled periodically so this is best-effort. A KV entry with short TTL (\`expirationTtl: 3600\`) is more reliable if TRANSCRIPT_CACHE is already configured.

## References
- \`src/transcript.js\` lines 41–54, 63
- \`docs/security_review.md\` findings D2, D3"

echo "✓ SEC-D3 created"

gh issue create --repo "$REPO" \
  --title "[SEC-I1] Raw internal error messages returned to API callers (Low)" \
  --label "security,low-priority,bug" \
  --body "## Severity: Low

## Finding
\`src/worker.js\` line 48 forwards the raw JavaScript error message directly to the API caller:

\`\`\`js
} catch (e) {
  return jsonResponse({ error: e.message || 'Failed to fetch transcript' }, 404, origin);
}
\`\`\`

Current error messages are generic (e.g., \`\"Failed to fetch YouTube page\"\`). However, any future exception thrown inside \`fetchTranscript()\` — including those from third-party code, network errors with URLs embedded, or Cloudflare KV errors — would be sent verbatim to the caller, potentially revealing internal implementation details, URLs, or infrastructure information.

## Recommended Fix
Map known error conditions to safe, fixed messages and log (or discard) the raw error internally:

\`\`\`js
} catch (e) {
  // Log internally when logging is available
  const SAFE_MESSAGES = new Set([
    'No transcript available for this video',
    'Transcript is empty',
  ]);
  const safeMsg = SAFE_MESSAGES.has(e.message)
    ? e.message
    : 'Failed to fetch transcript';
  return jsonResponse({ error: safeMsg }, 404, origin);
}
\`\`\`

## References
- \`src/worker.js\` line 48
- \`docs/security_review.md\` finding I1"

echo "✓ SEC-I1 created"

gh issue create --repo "$REPO" \
  --title "[SEC-T4] TOCTOU race condition in KV rate limiter (Low)" \
  --label "security,low-priority,bug" \
  --body "## Severity: Low (latent — rate limiting currently inactive)

## Finding
The in-Worker rate limiter in \`src/worker.js\` lines 62–64 is not atomic:

\`\`\`js
const count = parseInt((await env.RATE_KV.get(key)) || '0', 10);  // 1. read
if (count >= 20) return true;
await env.RATE_KV.put(key, String(count + 1), { expirationTtl: 60 }); // 2. write
\`\`\`

Cloudflare KV is eventually consistent. Concurrent requests from the same IP can all read the same counter value before any write completes, allowing a burst significantly above the 20 req/min limit. Under heavy concurrent load the effective rate limit approaches zero.

This is a latent defect — it will become exploitable when \`RATE_KV\` is activated (see SEC-D1).

## Recommended Fix

**Option A (preferred):** Use Cloudflare WAF rate limiting rules instead of in-Worker KV counters. WAF rules are enforced atomically at the edge before the Worker runs.

**Option B:** Use Cloudflare Durable Objects for strongly-consistent atomic counter storage:
\`\`\`js
// Durable Object provides atomic increment via transactions
const id = env.RATE_DO.idFromName(ip);
const stub = env.RATE_DO.get(id);
const limited = await stub.fetch('/check');
\`\`\`

## References
- \`src/worker.js\` lines 57–67
- \`docs/security_review.md\` finding T4"

echo "✓ SEC-T4 created"

gh issue create --repo "$REPO" \
  --title "[SEC-T2] lang parameter not length or pattern validated (Low)" \
  --label "security,low-priority,enhancement" \
  --body "## Severity: Low

## Finding
\`src/worker.js\` line 42 accepts the \`lang\` parameter with only a type and non-empty check:

\`\`\`js
const lang = typeof body.lang === 'string' && body.lang.length > 0 ? body.lang : null;
\`\`\`

There is no maximum length constraint and no character-set validation. A caller can send a multi-megabyte string as \`body.lang\`. It is passed to \`captionTracks.find()\` as a comparison target and, when KV caching is active, used as part of the KV key (\`\`\${videoId}:\${lang}\`\`). Cloudflare KV caps keys at 512 bytes (write fails with an error, which is caught and swallowed), but the string comparison still executes.

The practical risk is minimal but the fix is a single predicate addition.

## Recommended Fix
\`src/worker.js\` line 42 — add a length cap and BCP-47 pattern check:

\`\`\`js
const lang =
  typeof body.lang === 'string' &&
  body.lang.length > 0 &&
  body.lang.length <= 20 &&
  /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(body.lang)
    ? body.lang
    : null;
\`\`\`

## References
- \`src/worker.js\` line 42
- \`docs/security_review.md\` finding T2"

echo "✓ SEC-T2 created"

gh issue create --repo "$REPO" \
  --title "[SEC-R2] predeploy script modifies sw.js without git commit — source drift (Low)" \
  --label "security,low-priority,maintenance" \
  --body "## Severity: Low

## Finding
\`scripts/inject-version.js\` overwrites \`public/sw.js\` in-place before deployment:

\`\`\`js
// Replaces: const CACHE_NAME = 'yt-transcript-v1';
// With:     const CACHE_NAME = 'yt-transcript-{git-sha}';
writeFileSync(swPath, updated);
\`\`\`

After \`npm run deploy\`, the working tree contains a modified \`sw.js\` with a stamped SHA that is not in git history. If the developer then commits and pushes, the committed SHA immediately refers to the pre-stamp commit — one commit behind. Over time this makes \`sw.js\` git history unreliable for incident response and reproducibility audits.

## Recommended Fix

**Option A:** Use a template file and generate \`sw.js\` as a build artefact (add \`public/sw.js\` to \`.gitignore\`, track \`public/sw.template.js\` instead).

**Option B:** Commit the stamped \`sw.js\` as part of the deploy script before pushing:
\`\`\`js
// After writeFileSync in inject-version.js:
execSync('git add public/sw.js && git commit -m \"chore: stamp sw.js cache version\"', { encoding: 'utf8' });
\`\`\`

**Option C:** Use Wrangler's \`define\` or an environment variable injected at build time (if Wrangler supports it for static assets in future).

## References
- \`scripts/inject-version.js\`
- \`public/sw.js\` line 4
- \`docs/security_review.md\` finding R2"

echo "✓ SEC-R2 created"

gh issue create --repo "$REPO" \
  --title "[SEC-E3] Document wrangler secret pattern to prevent secrets in [vars] (Low)" \
  --label "security,low-priority,documentation" \
  --body "## Severity: Low (preventive)

## Finding
\`wrangler.toml\` is committed to version control and contains a \`[vars]\` block:

\`\`\`toml
[vars]
ALLOWED_ORIGIN = \"\"
\`\`\`

Currently no secrets are present. However, the existing pattern of using \`[vars]\` for configuration creates a risk that a future developer (or a future self) adds a sensitive value — an API key, a webhook secret, a token — to \`[vars]\` thinking it is safe, which would commit it to git history permanently.

## Recommended Fix

1. Add an explicit comment to \`wrangler.toml\` warning against putting secrets in \`[vars]\`:

\`\`\`toml
# [vars] is committed to git — DO NOT put secrets here.
# For secrets, use:  wrangler secret put SECRET_NAME
# Secrets are stored encrypted in Cloudflare and injected at runtime
# without appearing in wrangler.toml or git history.
[vars]
ALLOWED_ORIGIN = \"\"
\`\`\`

2. Add a note to the project README (when created) documenting this distinction.

3. Consider adding a pre-commit hook that scans \`wrangler.toml\` for known secret patterns (API keys, tokens, passwords).

## References
- \`wrangler.toml\` lines 11–12
- \`docs/security_review.md\` finding E3"

echo "✓ SEC-E3 created"

gh issue create --repo "$REPO" \
  --title "[SEC-D2] 3 outbound YouTube requests per API call — DoS amplification (Medium)" \
  --label "security,medium-priority,enhancement" \
  --body "## Severity: Medium

## Finding
Every call to \`POST /api/transcript\` triggers three sequential outbound HTTPS requests:

1. \`GET https://www.youtube.com/\` — consent cookie prefetch (\`transcript.js\` line 43)
2. \`GET https://www.youtube.com/watch?v={id}&hl=en&gl=US\` — watch page ~200–400 KB (\`transcript.js\` line 66)
3. \`GET {track.baseUrl}&fmt=json3\` — caption JSON (\`transcript.js\` line 106)

This 3× amplification means:
- An attacker sending requests at the Cloudflare free-tier limit generates 3× the outbound traffic to YouTube
- YouTube may rate-limit or block Cloudflare's egress IP ranges, breaking the service for all users
- Each request consumes Worker CPU time across three sequential awaits

The consent cookie fetch (request 1) is the most redundant — the cookie is valid for hours but fetched fresh on every call.

## Recommended Fix (in priority order)

1. **Cache the consent cookie** (SEC-D3) — eliminates request 1 for warm cache hits
2. **Enable KV transcript caching** (IMP-006) — eliminates all 3 requests for cache hits
3. **Activate rate limiting** (SEC-D1) — limits the number of times the amplification can be triggered

Together these three mitigations reduce outbound YouTube requests to near-zero for repeated video lookups.

## References
- \`src/transcript.js\` lines 41–54, 62–76, 105–106
- \`docs/security_review.md\` finding D2
- Related: SEC-D1, SEC-D3"

echo "✓ SEC-D2 created"

echo ""
echo "All 10 security issues created successfully."
