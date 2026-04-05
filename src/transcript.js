import { CHROME_UA } from './utils.js';

export function extractVideoId(url) {
  const pattern = /(?:v=|\/v\/|youtu\.be\/|\/embed\/|\/shorts\/)([a-zA-Z0-9_-]{11})/;
  const match = url.match(pattern);
  return match ? match[1] : null;
}

/**
 * IMP-001: bracket-counting extractor — robust against YouTube key reordering.
 * Exported for unit testing.
 */
export function extractPlayerResponse(html) {
  const marker = 'var ytInitialPlayerResponse = ';
  const start = html.indexOf(marker);
  if (start === -1) return null;

  let depth = 0, inStr = false, escape = false;
  const from = start + marker.length;

  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (escape)               { escape = false; continue; }
    if (ch === '\\' && inStr) { escape = true;  continue; }
    if (ch === '"')           { inStr = !inStr;  continue; }
    if (inStr)                continue;
    if (ch === '{')           depth++;
    if (ch === '}' && --depth === 0) {
      try { return JSON.parse(html.slice(from, i + 1)); }
      catch { return null; }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// SEC-D3: in-memory consent cookie cache (1-hour TTL).
// Worker isolates are recycled periodically so this is best-effort;
// a cold isolate simply re-fetches the cookie on the first request.
// ---------------------------------------------------------------------------
const CONSENT_TTL_MS = 60 * 60 * 1000; // 1 hour
let _consentCache = { value: /** @type {string|null} */ (null), fetchedAt: 0 };

/** Reset the consent cache. Exported for test isolation only. */
export function _resetConsentCache() { _consentCache = { value: null, fetchedAt: 0 }; }

async function fetchConsentCookie() {
  if (_consentCache.value && (Date.now() - _consentCache.fetchedAt) < CONSENT_TTL_MS) {
    return _consentCache.value;
  }

  let cookie = 'CONSENT=YES+1';
  try {
    const res = await fetch('https://www.youtube.com/', {
      headers: { 'User-Agent': CHROME_UA },
      redirect: 'follow',
    });
    const raw = res.headers.get('set-cookie') || '';
    const socs    = raw.match(/SOCS=([^;,\s]+)/);
    const consent = raw.match(/CONSENT=([^;,\s]+)/);
    if (socs)    cookie = `SOCS=${socs[1]}`;
    else if (consent) cookie = `CONSENT=${consent[1]}`;
  } catch { /* fall through to safe default */ }

  _consentCache = { value: cookie, fetchedAt: Date.now() };
  return cookie;
}

// ---------------------------------------------------------------------------
// SEC-T1: allowed domains for caption file fetches (SSRF mitigation).
// track.baseUrl originates from YouTube's embedded JSON; validate it before
// making an outbound request.
// ---------------------------------------------------------------------------
const ALLOWED_CAPTION_HOSTS = ['youtube.com', 'googlevideo.com', 'ytimg.com'];

/** Exported for unit testing. */
export function validateCaptionUrl(baseUrl) {
  let parsed;
  try { parsed = new URL(`${baseUrl}&fmt=json3`); }
  catch { return null; }

  const hostOk = ALLOWED_CAPTION_HOSTS.some(
    (h) => parsed.hostname === h || parsed.hostname.endsWith(`.${h}`)
  );
  return (parsed.protocol === 'https:' && hostOk) ? parsed.toString() : null;
}

/**
 * Core YouTube fetch.
 * @param {string}      videoId
 * @param {string|null} lang  - BCP-47 language code requested by the user
 */
async function fetchTranscriptFromYouTube(videoId, lang) {
  const cookie = await fetchConsentCookie();

  const pageResponse = await fetch(
    `https://www.youtube.com/watch?v=${videoId}&hl=en&gl=US`,
    {
      headers: {
        'User-Agent': CHROME_UA,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Cookie: cookie,
      },
    }
  );

  if (!pageResponse.ok) {
    throw new Error('Failed to fetch YouTube page');
  }

  const html = await pageResponse.text();

  const titleMatch = html.match(/<title>(.+?) - YouTube<\/title>/);
  const title = titleMatch ? titleMatch[1] : videoId;

  const playerResponse = extractPlayerResponse(html);
  if (!playerResponse) {
    throw new Error('No transcript available for this video');
  }

  const captionTracks =
    playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!captionTracks || captionTracks.length === 0) {
    throw new Error('No transcript available for this video');
  }

  const track =
    (lang && captionTracks.find((t) => t.languageCode === lang)) ||
    captionTracks.find((t) => t.languageCode === 'en') ||
    captionTracks.find((t) => t.languageCode?.startsWith('en')) ||
    captionTracks[0];

  // SEC-T1: validate caption URL domain before fetching
  const captionUrl = validateCaptionUrl(track.baseUrl);
  if (!captionUrl) {
    throw new Error('No transcript available for this video');
  }

  const captionResponse = await fetch(captionUrl);
  if (!captionResponse.ok) {
    throw new Error('Failed to fetch transcript content');
  }

  const captionData = await captionResponse.json();

  const transcript = (captionData.events || [])
    .filter((e) => e.segs)
    .map((e) => e.segs.map((s) => s.utf8 || '').join(''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!transcript) {
    throw new Error('Transcript is empty');
  }

  const availableLanguages = captionTracks.map((t) => ({
    code: t.languageCode,
    name: t.name?.simpleText || t.languageCode,
  }));

  return { transcript, title, language: track.languageCode, videoId, availableLanguages };
}

/**
 * Public API — wraps fetchTranscriptFromYouTube with optional KV caching.
 * Caching is a no-op when env.TRANSCRIPT_CACHE is not bound.
 */
export async function fetchTranscript(videoId, lang, env) {
  const cacheKey = lang ? `${videoId}:${lang}` : videoId;

  if (env?.TRANSCRIPT_CACHE) {
    try {
      const cached = await env.TRANSCRIPT_CACHE.get(cacheKey, 'json');
      if (cached) return { ...cached, fromCache: true };
    } catch { /* cache miss or KV error — proceed to fetch */ }
  }

  const result = await fetchTranscriptFromYouTube(videoId, lang);

  if (env?.TRANSCRIPT_CACHE) {
    try {
      await env.TRANSCRIPT_CACHE.put(cacheKey, JSON.stringify(result), {
        expirationTtl: 86400,
      });
    } catch { /* non-fatal */ }
  }

  return result;
}
