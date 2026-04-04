const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders() });
    }

    if (request.method === 'POST' && url.pathname === '/api/transcript') {
      return handleTranscript(request);
    }

    return env.ASSETS.fetch(request);
  },
};

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  });
}

async function handleTranscript(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid request body' }, 400);
  }

  const videoId = extractVideoId(body.url || '');
  if (!videoId) {
    return jsonResponse({ error: 'Invalid YouTube URL' }, 400);
  }

  try {
    const result = await fetchTranscript(videoId);
    return jsonResponse(result);
  } catch (e) {
    return jsonResponse({ error: e.message || 'Failed to fetch transcript' }, 404);
  }
}

function extractVideoId(url) {
  const pattern = /(?:v=|\/v\/|youtu\.be\/|\/embed\/|\/shorts\/)([a-zA-Z0-9_-]{11})/;
  const match = url.match(pattern);
  return match ? match[1] : null;
}

// IMP-001: bracket-counting extractor — robust against YouTube key reordering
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

// IMP-002: fetch a live CONSENT/SOCS cookie instead of using a hardcoded 2021 value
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
  } catch { /* fall through to safe default */ }
  return 'CONSENT=YES+1';
}

async function fetchTranscript(videoId) {
  const cookie = await fetchConsentCookie();

  // IMP-002: &gl=US requests the US locale, reducing GDPR consent-gate exposure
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

  // IMP-001: structured JSON parse instead of brittle string-split
  const playerResponse = extractPlayerResponse(html);
  if (!playerResponse) {
    throw new Error('No transcript available for this video');
  }

  const captionTracks =
    playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!captionTracks || captionTracks.length === 0) {
    throw new Error('No transcript available for this video');
  }

  // Prefer English; fall back to first available
  const track =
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

  return { transcript, title, language: track.languageCode, videoId };
}
