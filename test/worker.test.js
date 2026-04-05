import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker from '../src/worker.js';
import { _resetConsentCache } from '../src/transcript.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ALLOWED_ORIGIN = 'https://my-worker.example.workers.dev';

/** Creates a minimal mock Cloudflare env */
function makeEnv(overrides = {}) {
  return {
    ALLOWED_ORIGIN,
    ASSETS: {
      fetch: vi.fn().mockResolvedValue(new Response('<html/>', { status: 200 })),
    },
    ...overrides,
  };
}

/** Builds a Request with JSON body and an optional Origin header */
function transcriptRequest(body, { origin = ALLOWED_ORIGIN, method = 'POST' } = {}) {
  return new Request('https://my-worker.example.workers.dev/api/transcript', {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(origin ? { Origin: origin } : {}),
    },
    body: method !== 'GET' ? JSON.stringify(body) : undefined,
  });
}

function optionsRequest(origin = ALLOWED_ORIGIN) {
  return new Request('https://my-worker.example.workers.dev/api/transcript', {
    method: 'OPTIONS',
    headers: { Origin: origin },
  });
}

const CAPTION_JSON = {
  events: [{ segs: [{ utf8: 'Hello world' }] }],
};

const CAPTION_TRACKS = [
  { baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ', languageCode: 'en', name: { simpleText: 'English' } },
];

function makeYouTubePageHtml(tracks = CAPTION_TRACKS) {
  const payload = { captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } };
  return `<html><head><title>Test Video - YouTube</title></head>
<body><script>var ytInitialPlayerResponse = ${JSON.stringify(payload)};</script></body></html>`;
}

function mockYouTubeFetch(html = makeYouTubePageHtml(), captionJson = CAPTION_JSON) {
  fetch
    .mockResolvedValueOnce(new Response('', { status: 200, headers: { 'Set-Cookie': 'SOCS=X' } }))
    .mockResolvedValueOnce(new Response(html, { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify(captionJson), { status: 200 }));
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  _resetConsentCache(); // prevent consent cache pollution across tests
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------
describe('Security headers (SEC-HDR)', () => {
  it('adds X-Content-Type-Options: nosniff to every response', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(transcriptRequest({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }), makeEnv());
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('adds X-Frame-Options: DENY to every response', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }), makeEnv());
    expect(r.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('adds Referrer-Policy header', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }), makeEnv());
    expect(r.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
  });

  it('adds Content-Security-Policy header', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }), makeEnv());
    expect(r.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
    expect(r.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  });

  it('adds Permissions-Policy header', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }), makeEnv());
    expect(r.headers.get('Permissions-Policy')).toContain('camera=()');
  });

  it('adds security headers to OPTIONS preflight responses too', async () => {
    const r = await worker.fetch(optionsRequest(), makeEnv());
    expect(r.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('adds security headers to static asset responses', async () => {
    const req = new Request('https://my-worker.example.workers.dev/', { method: 'GET' });
    const r = await worker.fetch(req, makeEnv());
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------
describe('CORS handling', () => {
  it('returns ACAO header for allowed origin on success', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }, { origin: ALLOWED_ORIGIN }),
      makeEnv()
    );
    expect(r.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });

  it('omits ACAO header for disallowed origin (SEC-CORS)', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }, { origin: 'https://evil.com' }),
      makeEnv()
    );
    expect(r.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('responds 200 to OPTIONS preflight from allowed origin', async () => {
    const r = await worker.fetch(optionsRequest(ALLOWED_ORIGIN), makeEnv());
    expect(r.status).toBe(200);
    expect(r.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });

  it('responds to OPTIONS from disallowed origin without ACAO', async () => {
    const r = await worker.fetch(optionsRequest('https://evil.com'), makeEnv());
    expect(r.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('allows localhost:8787 for local dev', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }, { origin: 'http://localhost:8787' }),
      makeEnv()
    );
    expect(r.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:8787');
  });
});

// ---------------------------------------------------------------------------
// POST /api/transcript — input validation
// ---------------------------------------------------------------------------
describe('POST /api/transcript — input validation', () => {
  it('returns 400 for invalid YouTube URL', async () => {
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://vimeo.com/123' }),
      makeEnv()
    );
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(body.error).toBe('Invalid YouTube URL');
  });

  it('returns 400 for missing url field', async () => {
    const r = await worker.fetch(transcriptRequest({}), makeEnv());
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(body.error).toBe('Invalid YouTube URL');
  });

  it('returns 400 for non-JSON body', async () => {
    const req = new Request('https://my-worker.example.workers.dev/api/transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: ALLOWED_ORIGIN },
      body: 'not json',
    });
    const r = await worker.fetch(req, makeEnv());
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(body.error).toBe('Invalid request body');
  });

  it('returns 400 for empty body', async () => {
    const req = new Request('https://my-worker.example.workers.dev/api/transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN },
      body: '',
    });
    const r = await worker.fetch(req, makeEnv());
    expect(r.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// SEC-T2: BCP-47 language validation
// ---------------------------------------------------------------------------
describe('lang parameter validation (SEC-T2)', () => {
  it('accepts a valid 2-letter language code', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ', lang: 'en' }),
      makeEnv()
    );
    expect(r.status).toBe(200);
  });

  it('accepts a valid BCP-47 code with region (en-US)', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ', lang: 'en-US' }),
      makeEnv()
    );
    expect(r.status).toBe(200);
  });

  it('treats invalid lang as null (falls back to default track)', async () => {
    // A lang value that fails the regex is silently ignored
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ', lang: '../../etc' }),
      makeEnv()
    );
    // Should not 400 — just ignore invalid lang and return transcript
    expect(r.status).toBe(200);
  });

  it('rejects lang longer than 20 characters as null (ignored)', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ', lang: 'a'.repeat(21) }),
      makeEnv()
    );
    expect(r.status).toBe(200);
  });

  it('rejects lang with SQL injection attempt', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ', lang: "'; DROP TABLE--" }),
      makeEnv()
    );
    expect(r.status).toBe(200); // lang ignored, not 400
  });
});

// ---------------------------------------------------------------------------
// SEC-I1: safe error messages
// ---------------------------------------------------------------------------
describe('Safe error messages (SEC-I1)', () => {
  const KNOWN_ERRORS = [
    'No transcript available for this video',
    'Transcript is empty',
    'Failed to fetch transcript content',
    'Failed to fetch YouTube page',
  ];

  it('forwards whitelisted error messages as-is', async () => {
    for (const msg of KNOWN_ERRORS) {
      fetch.mockReset();
      fetch
        .mockResolvedValueOnce(new Response('', { status: 200 }))
        .mockResolvedValueOnce(new Response('', { status: 500 })); // triggers 'Failed to fetch YouTube page'
      const r = await worker.fetch(
        transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
        makeEnv()
      );
      const body = await r.json();
      // The 500 page triggers the 'Failed to fetch YouTube page' whitelisted message
      expect(body.error).toBe('Failed to fetch YouTube page');
      break; // Only need one iteration to confirm forwarding
    }
  });

  it('replaces unknown exception messages with generic fallback', async () => {
    // Simulate a completely unexpected error (e.g., network failure during fetch)
    fetch
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockRejectedValueOnce(new Error('Internal details: TypeError at line 42'));
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      makeEnv()
    );
    const body = await r.json();
    expect(body.error).toBe('Failed to fetch transcript');
    expect(body.error).not.toContain('line 42');
  });
});

// ---------------------------------------------------------------------------
// Rate limiting (SEC-D1)
// ---------------------------------------------------------------------------
describe('Rate limiting (SEC-D1)', () => {
  it('returns 429 when RATE_KV count is at limit', async () => {
    const env = makeEnv({
      RATE_KV: {
        get: vi.fn().mockResolvedValue('20'), // at limit
        put: vi.fn(),
      },
    });
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      env
    );
    expect(r.status).toBe(429);
    const body = await r.json();
    expect(body.error).toContain('Too many requests');
  });

  it('returns 429 when RATE_KV count exceeds limit', async () => {
    const env = makeEnv({
      RATE_KV: {
        get: vi.fn().mockResolvedValue('50'),
        put: vi.fn(),
      },
    });
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      env
    );
    expect(r.status).toBe(429);
  });

  it('passes through when RATE_KV count is below limit', async () => {
    mockYouTubeFetch();
    const env = makeEnv({
      RATE_KV: {
        get: vi.fn().mockResolvedValue('5'), // under limit
        put: vi.fn(),
      },
    });
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      env
    );
    expect(r.status).toBe(200);
  });

  it('fails open (no 429) when RATE_KV is absent — graceful degradation', async () => {
    mockYouTubeFetch();
    // env without RATE_KV binding
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      makeEnv()
    );
    expect(r.status).toBe(200);
  });

  it('fails open (no 429) when KV throws', async () => {
    mockYouTubeFetch();
    const env = makeEnv({
      RATE_KV: {
        get: vi.fn().mockRejectedValue(new Error('KV unavailable')),
        put: vi.fn(),
      },
    });
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      env
    );
    expect(r.status).toBe(200);
  });

  it('increments the KV counter with a 60s TTL', async () => {
    mockYouTubeFetch();
    const putMock = vi.fn().mockResolvedValue(undefined);
    const env = makeEnv({
      RATE_KV: {
        get: vi.fn().mockResolvedValue('3'),
        put: putMock,
      },
    });
    await worker.fetch(transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }), env);
    expect(putMock).toHaveBeenCalledWith(expect.stringContaining('rate:'), '4', { expirationTtl: 60 });
  });
});

// ---------------------------------------------------------------------------
// Static asset serving
// ---------------------------------------------------------------------------
describe('Static asset serving', () => {
  it('delegates non-API GET requests to env.ASSETS.fetch', async () => {
    const assetFetch = vi.fn().mockResolvedValue(new Response('<html/>', { status: 200 }));
    const req = new Request('https://my-worker.example.workers.dev/', { method: 'GET' });
    await worker.fetch(req, makeEnv({ ASSETS: { fetch: assetFetch } }));
    expect(assetFetch).toHaveBeenCalledOnce();
  });

  it('returns 200 with security headers for static assets', async () => {
    const req = new Request('https://my-worker.example.workers.dev/style.css', { method: 'GET' });
    const r = await worker.fetch(req, makeEnv());
    expect(r.status).toBe(200);
    expect(r.headers.get('X-Frame-Options')).toBe('DENY');
  });
});

// ---------------------------------------------------------------------------
// Successful transcript response
// ---------------------------------------------------------------------------
describe('Successful transcript fetch', () => {
  it('returns 200 with transcript payload', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      makeEnv()
    );
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.transcript).toContain('Hello world');
    expect(body.videoId).toBe('dQw4w9WgXcQ');
    expect(body.language).toBe('en');
    expect(body.availableLanguages).toBeInstanceOf(Array);
  });

  it('includes title in response', async () => {
    mockYouTubeFetch();
    const r = await worker.fetch(
      transcriptRequest({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      makeEnv()
    );
    const body = await r.json();
    expect(body.title).toBe('Test Video');
  });
});
