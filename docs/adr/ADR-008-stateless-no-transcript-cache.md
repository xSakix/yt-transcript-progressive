# ADR-008 — Stateless Worker with No Transcript Caching

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

Each request to `POST /api/transcript` causes the Worker to perform two sequential outbound HTTPS fetches: one to the YouTube watch page (~200–400KB HTML) and one to the timed-text caption endpoint. If the same video is requested multiple times (e.g., the user reloads the page, or different users request the same popular video), these fetches are repeated each time.

Cloudflare Workers provide two storage primitives that could be used for caching: **KV** (key-value, eventually consistent, global) and **R2** (object storage). The **Cache API** is also available within Workers.

---

## Decision

**No transcript caching is implemented.** Every request fetches from YouTube in real-time. The Worker is fully stateless.

**Evidence:** `src/worker.js` — no `caches.open()`, no `env.KV`, no `env.R2`, no `env.CACHE` usage anywhere in the file.

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| Cloudflare KV cache | Would cache transcript text keyed by `videoId`; requires adding a KV namespace binding in `wrangler.toml` and cache TTL management; not implemented |
| Cloudflare Cache API | `caches.default.put()` available in Workers; could cache the formatted JSON response for a given video ID; not implemented |
| R2 object storage | Persistent; could store transcript `.txt` files; heavier infrastructure than needed for a simple cache |
| In-memory Worker cache | Workers do not share memory between invocations; in-memory caches are useless across requests |

---

## Consequences

**Positive:**
- Simplest possible implementation — no storage bindings, no TTL logic, no cache invalidation.
- Transcripts are always fresh; a video whose captions were recently corrected will immediately reflect the update.
- No privacy concern about retaining transcript data beyond the request lifecycle.

**Negative:**
- Every request for the same `videoId` re-fetches ~200–400KB of YouTube HTML, consuming both Worker CPU time and Cloudflare egress.
- Slower response times for repeated requests — the YouTube watch page fetch is the dominant latency in the request path.
- Increased risk of YouTube rate-limiting or bot-detection triggering for Workers IPs under load, because the same IP range (Cloudflare egress) is making repeated requests.
- On Cloudflare's free tier, Worker CPU time is capped at 10ms per request; two sequential network fetches + HTML parsing may approach or exceed this on large watch pages.
