import { describe, it, expect } from 'vitest';
import { corsHeaders, getAllowedOrigin, jsonResponse } from '../src/utils.js';

// ---------------------------------------------------------------------------
// corsHeaders()
// ---------------------------------------------------------------------------
describe('corsHeaders()', () => {
  it('returns ACAO header when a truthy origin is passed', () => {
    const h = corsHeaders('https://example.workers.dev');
    expect(h['Access-Control-Allow-Origin']).toBe('https://example.workers.dev');
  });

  it('omits ACAO header when origin is empty string (SEC-CORS fix)', () => {
    const h = corsHeaders('');
    expect(h['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('defaults to wildcard when no argument supplied', () => {
    const h = corsHeaders();
    expect(h['Access-Control-Allow-Origin']).toBe('*');
  });

  it('always includes methods and headers regardless of origin', () => {
    for (const origin of ['', 'https://foo.com', '*']) {
      const h = corsHeaders(origin);
      expect(h['Access-Control-Allow-Methods']).toBe('POST, OPTIONS');
      expect(h['Access-Control-Allow-Headers']).toBe('Content-Type');
    }
  });
});

// ---------------------------------------------------------------------------
// getAllowedOrigin()
// ---------------------------------------------------------------------------
describe('getAllowedOrigin()', () => {
  const env = { ALLOWED_ORIGIN: 'https://my-worker.example.workers.dev' };

  it('allows the ALLOWED_ORIGIN env var', () => {
    expect(getAllowedOrigin('https://my-worker.example.workers.dev', env))
      .toBe('https://my-worker.example.workers.dev');
  });

  it('allows localhost:8787', () => {
    expect(getAllowedOrigin('http://localhost:8787', env)).toBe('http://localhost:8787');
  });

  it('allows 127.0.0.1:8787', () => {
    expect(getAllowedOrigin('http://127.0.0.1:8787', env)).toBe('http://127.0.0.1:8787');
  });

  it('rejects an unknown origin', () => {
    expect(getAllowedOrigin('https://evil.com', env)).toBe('');
  });

  it('rejects empty string origin', () => {
    expect(getAllowedOrigin('', env)).toBe('');
  });

  it('rejects origin with injected whitespace', () => {
    expect(getAllowedOrigin(' https://my-worker.example.workers.dev', env)).toBe('');
  });

  it('is case-sensitive', () => {
    expect(getAllowedOrigin('HTTPS://MY-WORKER.EXAMPLE.WORKERS.DEV', env)).toBe('');
  });

  it('works when env is undefined (no bindings)', () => {
    // Only localhost origins should match when env is missing
    expect(getAllowedOrigin('http://localhost:8787', undefined)).toBe('http://localhost:8787');
    expect(getAllowedOrigin('https://any.com', undefined)).toBe('');
  });

  it('works when ALLOWED_ORIGIN is empty string (default wrangler.toml)', () => {
    // Empty string should be filtered out by .filter(Boolean), not added to allowlist
    expect(getAllowedOrigin('', { ALLOWED_ORIGIN: '' })).toBe('');
    expect(getAllowedOrigin('https://anything.com', { ALLOWED_ORIGIN: '' })).toBe('');
  });
});

// ---------------------------------------------------------------------------
// jsonResponse()
// ---------------------------------------------------------------------------
describe('jsonResponse()', () => {
  it('returns a Response with Content-Type application/json', async () => {
    const r = jsonResponse({ ok: true }, 200, '');
    expect(r.headers.get('Content-Type')).toBe('application/json');
  });

  it('serialises data to JSON body', async () => {
    const r = jsonResponse({ foo: 'bar' }, 200, '');
    const body = await r.json();
    expect(body).toEqual({ foo: 'bar' });
  });

  it('sets the status code', () => {
    expect(jsonResponse({}, 404, '').status).toBe(404);
    expect(jsonResponse({}, 429, '').status).toBe(429);
    expect(jsonResponse({}, 400, '').status).toBe(400);
  });

  it('includes ACAO header when origin is provided', () => {
    const r = jsonResponse({}, 200, 'https://foo.com');
    expect(r.headers.get('Access-Control-Allow-Origin')).toBe('https://foo.com');
  });

  it('omits ACAO header when origin is empty string', () => {
    const r = jsonResponse({}, 200, '');
    expect(r.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('defaults status to 200', () => {
    expect(jsonResponse({}).status).toBe(200);
  });
});
