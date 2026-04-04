import { jsonResponse, corsHeaders, getAllowedOrigin } from './utils.js';
import { extractVideoId, fetchTranscript } from './transcript.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // IMP-004: resolve the allowed origin for this request
    const origin = getAllowedOrigin(request.headers.get('Origin') || '', env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(origin) });
    }

    if (request.method === 'POST' && url.pathname === '/api/transcript') {
      return handleTranscript(request, env, origin);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleTranscript(request, env, origin) {
  // IMP-005: in-Worker rate limiting via KV (supplements Cloudflare WAF rules)
  const limited = await isRateLimited(request, env);
  if (limited) {
    return jsonResponse({ error: 'Too many requests — please wait a moment.' }, 429, origin);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid request body' }, 400, origin);
  }

  const videoId = extractVideoId(body.url || '');
  if (!videoId) {
    return jsonResponse({ error: 'Invalid YouTube URL' }, 400, origin);
  }

  // IMP-007: accept optional lang parameter from the client
  const lang = typeof body.lang === 'string' && body.lang.length > 0 ? body.lang : null;

  try {
    const result = await fetchTranscript(videoId, lang, env);
    return jsonResponse(result, 200, origin);
  } catch (e) {
    return jsonResponse({ error: e.message || 'Failed to fetch transcript' }, 404, origin);
  }
}

/**
 * IMP-005: simple per-IP token bucket using KV.
 * Returns true if the caller should be rate-limited.
 * Gracefully degrades (returns false) when RATE_KV is not bound.
 */
async function isRateLimited(request, env) {
  if (!env?.RATE_KV) return false;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `rate:${ip}`;
  try {
    const count = parseInt((await env.RATE_KV.get(key)) || '0', 10);
    if (count >= 20) return true;
    await env.RATE_KV.put(key, String(count + 1), { expirationTtl: 60 });
  } catch { /* KV error — fail open */ }
  return false;
}
