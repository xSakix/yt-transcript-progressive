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

async function fetchTranscript(videoId) {
  const pageResponse = await fetch(
    `https://www.youtube.com/watch?v=${videoId}&hl=en`,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+119; YSC=placeholder; VISITOR_INFO1_LIVE=placeholder',
      },
    }
  );

  if (!pageResponse.ok) {
    throw new Error('Failed to fetch YouTube page');
  }

  const html = await pageResponse.text();

  // Extract video title
  const titleMatch = html.match(/<title>(.+?) - YouTube<\/title>/);
  const title = titleMatch ? titleMatch[1] : videoId;

  // Extract captions data using the same approach as youtube-transcript package
  const captionSplit = html.split('"captions":');
  if (captionSplit.length < 2) {
    throw new Error('No transcript available for this video');
  }

  let captionsJson;
  try {
    const rawJson = captionSplit[1].split(',"videoDetails"')[0];
    captionsJson = JSON.parse(rawJson);
  } catch {
    throw new Error('Failed to parse transcript data from YouTube page');
  }

  const captionTracks =
    captionsJson?.playerCaptionsTracklistRenderer?.captionTracks;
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
