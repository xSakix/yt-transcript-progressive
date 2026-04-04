export const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/**
 * Returns CORS headers. Pass the resolved allowed origin (or '' to deny).
 */
export function corsHeaders(origin = '*') {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

export function jsonResponse(data, status = 200, origin = '*') {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) },
  });
}

/**
 * Returns the request origin if it is in the allowlist, otherwise ''.
 * ALLOWED_ORIGIN env var holds the production workers.dev URL.
 */
export function getAllowedOrigin(requestOrigin, env) {
  const allowed = [
    env?.ALLOWED_ORIGIN,
    'http://localhost:8787',
    'http://127.0.0.1:8787',
  ].filter(Boolean);
  return allowed.includes(requestOrigin) ? requestOrigin : '';
}
