# ADR-001 — Cloudflare Workers as Unified API Backend and Static File Host

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

The application requires a server-side component because YouTube's watch pages cannot be fetched directly from a browser — CORS headers on `youtube.com` responses block cross-origin requests. The backend must also be reachable over HTTPS because browsers refuse to register a service worker (and therefore show the Android PWA install prompt) on HTTP origins.

Additionally, the static PWA files (HTML, CSS, JS, manifest, service worker, icons) need to be served from somewhere.

---

## Decision

Deploy the entire application as a single **Cloudflare Worker** named `yt-transcript-pwa`. The Worker handles the transcript API route (`POST /api/transcript`) and serves all static PWA files through the Workers Static Assets binding (`env.ASSETS`).

**Configuration (`wrangler.toml`):**
```toml
name = "yt-transcript-pwa"
main = "src/worker.js"
compatibility_date = "2024-09-23"

[assets]
directory = "./public"
binding = "ASSETS"
```

**Routing (`src/worker.js`):**
```js
if (request.method === 'POST' && url.pathname === '/api/transcript') {
  return handleTranscript(request);
}
return env.ASSETS.fetch(request);
```

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| Node.js / Express server on a VPS or container | Requires persistent server management, manual TLS (Let's Encrypt), manual scaling; higher operational complexity |
| Separate static host (Cloudflare Pages) + separate Worker | Two deployment targets to manage; same result achievable with one Worker + Assets binding |
| AWS Lambda + S3 + CloudFront | Significantly higher operational overhead; multiple AWS services to configure |
| Deno Deploy | Similar to CF Workers but less mature tooling at time of decision |

---

## Consequences

**Positive:**
- Zero server management; Cloudflare handles TLS, routing, and global distribution.
- Automatic HTTPS on `*.workers.dev` subdomain satisfies the PWA HTTPS requirement.
- Single deployment command (`wrangler deploy`) updates both the API and the static files atomically.
- The API and the frontend share the same origin, eliminating cross-origin complexity for API calls from `app.js`.
- No cold-start latency beyond the Worker's own startup time (no container warm-up).

**Negative:**
- Vendor lock-in to Cloudflare's Worker platform and `wrangler` toolchain.
- The Workers Static Assets binding behaviour is controlled by Cloudflare; future breaking changes would require migration.
- Local development (`wrangler dev`) emulates the CF edge environment but is not identical to production.
- Free tier limits (100,000 requests/day, 10ms CPU time per request) may be exceeded under load; the transcript fetch involves two outbound HTTP calls which may approach CPU limits.
