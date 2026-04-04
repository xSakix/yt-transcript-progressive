# ADR-005 — Cache-First Service Worker Strategy for App Shell

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

The service worker (`public/sw.js`) must decide how to handle fetch events for both static shell files and the transcript API. Several caching strategies are available: cache-first, network-first, stale-while-revalidate, and network-only.

---

## Decision

Apply a **cache-first** strategy for all requests **except** those whose URL contains `/api/`. API requests are passed directly to the network (no caching).

**Implementation (`public/sw.js`, lines 27–44):**
```js
self.addEventListener('fetch', (event) => {
  if (event.request.url.includes('/api/')) {
    return; // no respondWith — browser handles normally
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      return cached || fetch(event.request).then((response) => {
        if (response.ok && event.request.method === 'GET') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});
```

The app shell (`'/', '/app.js', '/style.css', '/manifest.json', '/icons/icon-192.svg', '/icons/icon-512.svg'`) is pre-cached during the `install` event (`sw.js` lines 11–15).

Old caches are purged on `activate` (`sw.js` lines 18–24) by deleting any entry whose key does not match `CACHE_NAME = 'yt-transcript-v1'`.

---

## Alternatives Considered

| Strategy | Reason not chosen |
|---|---|
| Network-first | Slower on repeat visits; defeats the primary goal of fast shell loads |
| Stale-while-revalidate | More complex to implement; marginal benefit for a shell that changes rarely |
| Network-only | Provides no offline capability; fails when the device is offline |
| Cache-only | Too aggressive; would never update the shell even after a deployment |

---

## Consequences

**Positive:**
- The app shell loads from cache instantly on every repeat visit, regardless of network conditions.
- On Android, the installed PWA opens immediately without waiting for a network round-trip.
- Transcript API responses are never cached, ensuring users always receive fresh transcripts.

**Negative:**
- The `CACHE_NAME` constant (`'yt-transcript-v1'`) must be manually incremented on every deployment that changes static files. If this is forgotten, users receive stale JS/CSS until they clear their browser cache or open the app with a fresh service worker.
- There is no stale-while-revalidate behaviour: a user who cached `v1` of `app.js` and then a `v1` deployment updates the file will not receive the update until the cache name is bumped and the new service worker activates.
- The cache grows unbounded for any static files fetched that are not in the pre-cached `SHELL_FILES` list (e.g., if new icon sizes are added later). The activate handler only cleans up old cache _names_, not old entries within the current cache.
