/**
 * Service Worker unit tests.
 *
 * The SW runs in a browser context. We simulate it here by creating a minimal
 * in-memory implementation of the Cache / CacheStorage APIs and a fake `self`
 * global, then directly importing the install / activate / fetch event logic
 * by re-executing the SW source as a module with stubbed globals.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dir = dirname(__filename);
const SW_SRC = readFileSync(join(__dir, '../public/sw.js'), 'utf8');

// ---------------------------------------------------------------------------
// In-memory cache / cacheStorage mock
// ---------------------------------------------------------------------------

function makeCacheStore() {
  const store = new Map(); // cacheName → Map<url, Response>

  const cacheApi = (name) => ({
    addAll: async (urls) => {
      const m = store.get(name) ?? new Map();
      for (const url of urls) m.set(url, new Response('stub'));
      store.set(name, m);
    },
    put: async (req, res) => {
      const m = store.get(name) ?? new Map();
      const key = typeof req === 'string' ? req : req.url;
      m.set(key, res);
      store.set(name, m);
    },
    match: async (req) => {
      const m = store.get(name);
      if (!m) return undefined;
      const key = typeof req === 'string' ? req : req.url;
      return m.get(key);
    },
    delete: async () => true,
  });

  const caches = {
    open: vi.fn().mockImplementation(async (name) => cacheApi(name)),
    keys: vi.fn().mockImplementation(async () => [...store.keys()]),
    match: vi.fn().mockImplementation(async (req) => {
      for (const m of store.values()) {
        const key = typeof req === 'string' ? req : req.url;
        if (m.has(key)) return m.get(key);
      }
      return undefined;
    }),
    delete: vi.fn().mockImplementation(async (name) => {
      store.delete(name);
      return true;
    }),
    _store: store,
  };

  return caches;
}

// ---------------------------------------------------------------------------
// Evaluate the SW source with provided globals
// ---------------------------------------------------------------------------

function loadSW(caches, fetchImpl = vi.fn()) {
  const listeners = {};
  const selfMock = {
    addEventListener: (event, cb) => { listeners[event] = cb; },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  };

  // Execute SW source with mocked globals in scope
  // We wrap it in an IIFE so that `self` and `caches` resolve correctly.
  const wrapped = `(function(self, caches, fetch) { ${SW_SRC} })(selfMock, caches, fetchImpl)`;
  // eslint-disable-next-line no-new-func
  new Function('selfMock', 'caches', 'fetchImpl', `(function(self, caches, fetch) { ${SW_SRC} })(selfMock, caches, fetchImpl)`)(
    selfMock, caches, fetchImpl
  );

  return { listeners, selfMock };
}

// ---------------------------------------------------------------------------
// Install event
// ---------------------------------------------------------------------------

describe('SW install event', () => {
  it('opens a versioned cache and calls addAll with shell files', async () => {
    const caches = makeCacheStore();
    const { listeners, selfMock } = loadSW(caches);

    let resolveWait;
    const waitUntil = vi.fn().mockImplementation((p) => { resolveWait = p; });
    listeners.install({ waitUntil });

    await resolveWait;

    expect(caches.open).toHaveBeenCalledOnce();
    // Cache name should include the git SHA stamp
    const cacheName = caches.open.mock.calls[0][0];
    expect(cacheName).toMatch(/^yt-transcript-/);
    // Shell files should have been cached
    expect(caches._store.get(cacheName)?.has('/')).toBe(true);
    expect(caches._store.get(cacheName)?.has('/app.js')).toBe(true);
    expect(caches._store.get(cacheName)?.has('/manifest.json')).toBe(true);
  });

  it('calls skipWaiting to activate immediately', async () => {
    const caches = makeCacheStore();
    const { listeners, selfMock } = loadSW(caches);

    const waitUntil = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.install({ waitUntil });
    await waitUntil.mock.calls[0][0];

    expect(selfMock.skipWaiting).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Activate event
// ---------------------------------------------------------------------------

describe('SW activate event', () => {
  it('deletes stale caches on activate', async () => {
    const caches = makeCacheStore();
    // Pre-populate two old cache entries
    caches._store.set('yt-transcript-old1', new Map());
    caches._store.set('yt-transcript-old2', new Map());

    const { listeners, selfMock } = loadSW(caches);

    // Run install first to create the current cache entry
    const installWait = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.install({ waitUntil: installWait });
    await installWait.mock.calls[0][0];

    const CURRENT_CACHE = caches.open.mock.calls[0][0];

    const activateWait = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.activate({ waitUntil: activateWait });
    await activateWait.mock.calls[0][0];

    // Old caches should have been deleted
    expect(caches._store.has('yt-transcript-old1')).toBe(false);
    expect(caches._store.has('yt-transcript-old2')).toBe(false);
    // Current cache should remain
    expect(caches._store.has(CURRENT_CACHE)).toBe(true);
  });

  it('claims all clients on activate', async () => {
    const caches = makeCacheStore();
    const { listeners, selfMock } = loadSW(caches);

    // Install first
    const installWait = vi.fn().mockImplementation(async (p) => p);
    listeners.install({ waitUntil: installWait });

    const activateWait = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.activate({ waitUntil: activateWait });
    await activateWait.mock.calls[0][0];

    expect(selfMock.clients.claim).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Fetch event
// ---------------------------------------------------------------------------

describe('SW fetch event', () => {
  /** Helper: fires the fetch event and returns what respondWith was called with */
  async function swFetch(listeners, url, networkResponse) {
    const fetchImpl = vi.fn().mockResolvedValue(networkResponse ?? new Response('from network'));
    // Re-load SW with the fetch mock so the inner fetch reference is correct
    // Instead, we pass fetchImpl when building the SW, so we re-build per test
    let respondWithValue;
    const event = {
      request: new Request(url),
      respondWith: vi.fn().mockImplementation((p) => { respondWithValue = p; }),
    };
    listeners.fetch(event);
    return respondWithValue instanceof Promise ? await respondWithValue : respondWithValue;
  }

  it('returns a cached response when available (cache-first strategy)', async () => {
    const caches = makeCacheStore();
    const { listeners } = loadSW(caches);

    // Pre-populate install cache
    const installWait = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.install({ waitUntil: installWait });
    await installWait.mock.calls[0][0];
    const cacheName = caches.open.mock.calls[0][0];

    // Manually inject a cached response
    const cachedResponse = new Response('from cache');
    caches._store.get(cacheName)?.set('https://example.com/app.js', cachedResponse);

    let respondWithValue;
    const event = {
      request: new Request('https://example.com/app.js'),
      respondWith: (p) => { respondWithValue = p; },
    };
    listeners.fetch(event);
    const response = await respondWithValue;

    expect(response).toBe(cachedResponse);
  });

  it('does NOT intercept /api/ requests — always goes to network', () => {
    const caches = makeCacheStore();
    const { listeners } = loadSW(caches);

    const event = {
      request: new Request('https://example.com/api/transcript'),
      respondWith: vi.fn(),
    };
    listeners.fetch(event);

    // respondWith should NOT be called for API requests
    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it('fetches from network on cache miss and stores response', async () => {
    const caches = makeCacheStore();
    const networkFetch = vi.fn().mockResolvedValue(new Response('from network', { status: 200 }));
    const { listeners } = loadSW(caches, networkFetch);

    // Install to create the cache
    const installWait = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.install({ waitUntil: installWait });
    await installWait.mock.calls[0][0];

    let respondWithValue;
    const event = {
      request: new Request('https://example.com/new-file.js'),
      respondWith: (p) => { respondWithValue = p; },
    };
    listeners.fetch(event);
    const response = await respondWithValue;

    expect(response).toBeDefined();
    expect(networkFetch).toHaveBeenCalled();
  });

  it('does not cache non-GET network responses', async () => {
    const caches = makeCacheStore();
    const networkFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    const { listeners } = loadSW(caches, networkFetch);

    const installWait = vi.fn().mockImplementation(async (p) => { await p; });
    listeners.install({ waitUntil: installWait });
    await installWait.mock.calls[0][0];
    const cacheName = caches.open.mock.calls[0][0];
    const initialSize = caches._store.get(cacheName)?.size ?? 0;

    let respondWithValue;
    const event = {
      request: new Request('https://example.com/data', { method: 'POST', body: '{}' }),
      respondWith: (p) => { respondWithValue = p; },
    };
    listeners.fetch(event);
    await respondWithValue;

    // POST responses are not cached
    const afterSize = caches._store.get(cacheName)?.size ?? 0;
    expect(afterSize).toBe(initialSize);
  });
});

// ---------------------------------------------------------------------------
// Cache name versioning (IMP-008 / SEC-R2)
// ---------------------------------------------------------------------------

describe('CACHE_NAME versioning (IMP-008)', () => {
  it('CACHE_NAME contains the git SHA prefix', () => {
    expect(SW_SRC).toMatch(/CACHE_NAME = 'yt-transcript-[0-9a-f]{7,}'/);
  });

  it('CACHE_NAME is not the placeholder string', () => {
    expect(SW_SRC).not.toContain("CACHE_NAME = 'yt-transcript-GITSHA'");
  });
});
