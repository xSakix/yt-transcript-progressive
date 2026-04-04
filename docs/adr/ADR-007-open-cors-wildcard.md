# ADR-007 — Open CORS Wildcard on the Transcript API

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

The `POST /api/transcript` endpoint is served from a Cloudflare Worker. Because the PWA frontend and the Worker share the same origin (same `workers.dev` subdomain), CORS headers are technically not required for the PWA's own requests. However, the Worker explicitly adds CORS headers to all responses, including the API endpoint.

---

## Decision

Return `Access-Control-Allow-Origin: *` on all API responses and OPTIONS preflight responses.

**`src/worker.js`, lines 17–23:**
```js
function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}
```

This header is attached to every response via `jsonResponse()` (line 25–29) and the OPTIONS handler (line 5–7).

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| No CORS headers (same-origin only) | The PWA and Worker share the same origin, so no CORS header is needed for the PWA's own requests. However, this was likely added for potential future flexibility or during development testing. |
| Explicit origin allowlist | Would restrict the API to the `workers.dev` URL, preventing third-party abuse, but requires the exact deployed URL to be hardcoded |
| API key authentication | Adds complexity (key issuance, storage) that is disproportionate for a personal-use tool |

---

## Consequences

**Positive:**
- Allows `wrangler dev` (localhost) to call the Worker during development without origin mismatch errors.
- No need to hardcode the production `workers.dev` URL in the Worker code.

**Negative:**
- The transcript API is effectively a **public, unauthenticated, open proxy to YouTube transcript data**. Any third-party website or script can call `POST /api/transcript` from any origin without restriction.
- Combined with the absence of rate limiting (see ADR-008 context), this creates an abuse surface: the Worker's Cloudflare free-tier quota (100,000 requests/day) can be exhausted by external actors.
- Wildcard CORS prevents the use of `credentials: 'include'` in future authenticated requests; this would need to change if authentication is added.
