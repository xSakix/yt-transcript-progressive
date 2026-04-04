import { CHROME_UA } from './utils.js';

export function extractVideoId(url) {
  const pattern = /(?:v=|\/v\/|youtu\.be\/|\/embed\/|\/shorts\/)([a-zA-Z0-9_-]{11})/;
  const match = url.match(pattern);
  return match ? match[1] : null;
}

/**
 * IMP-001: bracket-counting extractor — robust against YouTube key reordering.
 * Locates `var ytInitialPlayerResponse = {...}` and extracts the JSON object
 * by tracking brace/string depth rather than splitting on neighbour key names.
 */
function extractPlayerResponse(html) {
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

/**
 * IMP-002: fetch a live CONSENT/SOCS cookie from youtube.com instead of
 * using a hardcoded value from 2021.
 */
async function fetchConsentCookie() {
  try {
    const res = await fetch('https://www.youtube.com/', {
      headers: { 'User-Agent': CHROME_UA },
      redirect: 'follow',
    });
    const raw = res.headers.get('set-cookie') || '';
    const socs = raw.match(/SOCS=([^;,\s]+)/);
    if (socs) return `SOCS=${socs[1]}`;
    const consent = raw.match(/CONSENT=([^;,\s]+)/);
    if (consent) return `CONSENT=${consent[1]}`;
  } catch { /* fall through */ }
  return 'CONSENT=YES+1';
}

/**
 * Core YouTube fetch. Separated from the caching wrapper so each concern
 * is independently testable.
 * @param {string} videoId
 * @param {string|null} lang  - BCP-47 language code requested by the user
 */
async function fetchTranscriptFromYouTube(videoId, lang) {
  const cookie = await fetchConsentCookie();

  // &gl=US requests US locale, reducing GDPR consent-gate exposure (IMP-002)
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

  // IMP-007: honour explicit language request; fall back to en then first available
  const track =
    (lang && captionTracks.find((t) => t.languageCode === lang)) ||
    captionTracks.find((t) => t.languageCode === 'en') ||
    captionTracks.find((t) => t.languageCode?.startsWith('en')) ||
    captionTracks[0];

  const captionUrl = `${track.baseUrl}&fmt=json3`;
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

  // IMP-007: include available languages so the client can offer a selector
  const availableLanguages = captionTracks.map((t) => ({
    code: t.languageCode,
    name: t.name?.simpleText || t.languageCode,
  }));

  return { transcript, title, language: track.languageCode, videoId, availableLanguages };
}

/**
 * Public API. Wraps fetchTranscriptFromYouTube with optional KV caching (IMP-006).
 * Caching is a no-op when env.TRANSCRIPT_CACHE is not bound.
 * @param {string} videoId
 * @param {string|null} lang
 * @param {object|null} env  - Cloudflare Worker env bindings
 */
export async function fetchTranscript(videoId, lang, env) {
  const cacheKey = lang ? `${videoId}:${lang}` : videoId;

  // IMP-006: read from KV cache when available
  if (env?.TRANSCRIPT_CACHE) {
    try {
      const cached = await env.TRANSCRIPT_CACHE.get(cacheKey, 'json');
      if (cached) return { ...cached, fromCache: true };
    } catch { /* cache miss or KV error — proceed to fetch */ }
  }

  const result = await fetchTranscriptFromYouTube(videoId, lang);

  // IMP-006: write to KV cache with 24-hour TTL
  if (env?.TRANSCRIPT_CACHE) {
    try {
      await env.TRANSCRIPT_CACHE.put(cacheKey, JSON.stringify(result), {
        expirationTtl: 86400,
      });
    } catch { /* non-fatal cache write failure */ }
  }

  return result;
}
