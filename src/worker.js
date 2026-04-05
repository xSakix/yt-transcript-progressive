import { jsonResponse, corsHeaders, getAllowedOrigin } from './utils.js';
import { extractVideoId, fetchTranscript } from './transcript.js';

// ---------------------------------------------------------------------------
// SEC-HDR: HTTP security response headers applied to every response.
// ---------------------------------------------------------------------------
const SECURITY_HEADERS = {
  'X-Content-Type-Options':  'nosniff',
  'X-Frame-Options':         'DENY',
  'Referrer-Policy':         'strict-origin-when-cross-origin',
  'Permissions-Policy':      'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; " +
    "img-src 'self' data:; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self';",
};

function withSecurityHeaders(response) {
  const secured = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    secured.headers.set(k, v);
  }
  return secured;
}

// ---------------------------------------------------------------------------
// SEC-I1: safe error messages — never leak raw internal exception text.
// ---------------------------------------------------------------------------
const SAFE_ERROR_MESSAGES = new Set([
  'No transcript available for this video',
  'Transcript is empty',
  'Failed to fetch transcript content',
  'Failed to fetch YouTube page',
]);

function safeErrorMessage(e) {
  const msg = e?.message || '';
  return SAFE_ERROR_MESSAGES.has(msg) ? msg : 'Failed to fetch transcript';
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env) {
    const url    = new URL(request.url);
    const origin = getAllowedOrigin(request.headers.get('Origin') || '', env);

    if (request.method === 'OPTIONS') {
      return withSecurityHeaders(new Response(null, { headers: corsHeaders(origin) }));
    }

    if (request.method === 'POST' && url.pathname === '/api/transcript') {
      return handleTranscript(request, env, origin);
    }

    // Serve static assets with security headers attached
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};

async function handleTranscript(request, env, origin) {
  const limited = await isRateLimited(request, env);
  if (limited) {
    return withSecurityHeaders(
      jsonResponse({ error: 'Too many requests — please wait a moment.' }, 429, origin)
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return withSecurityHeaders(jsonResponse({ error: 'Invalid request body' }, 400, origin));
  }

  const videoId = extractVideoId(body.url || '');
  if (!videoId) {
    return withSecurityHeaders(jsonResponse({ error: 'Invalid YouTube URL' }, 400, origin));
  }

  // SEC-T2: validate lang — BCP-47 pattern, max 20 chars
  const lang =
    typeof body.lang === 'string' &&
    body.lang.length > 0 &&
    body.lang.length <= 20 &&
    /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(body.lang)
      ? body.lang
      : null;

  try {
    const result = await fetchTranscript(videoId, lang, env);
    return withSecurityHeaders(jsonResponse(result, 200, origin));
  } catch (e) {
    // SEC-I1: return a safe message; never forward raw exception text
    return withSecurityHeaders(jsonResponse({ error: safeErrorMessage(e) }, 404, origin));
  }
}

/**
 * SEC-D1 / IMP-005: per-IP token bucket using KV.
 * Gracefully degrades (returns false) when RATE_KV is not bound.
 * NOTE: activate by creating a KV namespace and uncommenting the
 *       [[kv_namespaces]] RATE_KV block in wrangler.toml — or use a
 *       Cloudflare WAF rate limiting rule (preferred, no TOCTOU issue).
 */
async function isRateLimited(request, env) {
  if (!env?.RATE_KV) return false;
  const ip  = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `rate:${ip}`;
  try {
    const count = parseInt((await env.RATE_KV.get(key)) || '0', 10);
    if (count >= 20) return true;
    await env.RATE_KV.put(key, String(count + 1), { expirationTtl: 60 });
  } catch { /* KV error — fail open */ }
  return false;
}
