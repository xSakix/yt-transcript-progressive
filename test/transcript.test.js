import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  extractVideoId,
  extractPlayerResponse,
  validateCaptionUrl,
  fetchTranscript,
  _resetConsentCache,
} from '../src/transcript.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Minimal caption tracks array */
const CAPTION_TRACKS = [
  { baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ', languageCode: 'en', name: { simpleText: 'English' } },
  { baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=ja', languageCode: 'ja', name: { simpleText: 'Japanese' } },
];

function makePlayerResponseHtml(tracks = CAPTION_TRACKS, videoId = 'dQw4w9WgXcQ') {
  const payload = {
    captions: {
      playerCaptionsTracklistRenderer: { captionTracks: tracks },
    },
  };
  return `<html><head><title>Rick Astley - YouTube</title></head><body>
<script>var ytInitialPlayerResponse = ${JSON.stringify(payload)};var x=1;</script>
</body></html>`;
}

const CAPTION_JSON = {
  events: [
    { segs: [{ utf8: 'Never gonna ' }, { utf8: 'give you up' }] },
    { segs: [{ utf8: ' Never gonna let you down' }] },
    { tStartMs: 100 }, // event without segs — should be filtered out
  ],
};

// ---------------------------------------------------------------------------
// extractVideoId()
// ---------------------------------------------------------------------------
describe('extractVideoId()', () => {
  const VALID = 'dQw4w9WgXcQ';

  it('handles standard watch URL', () => {
    expect(extractVideoId(`https://www.youtube.com/watch?v=${VALID}`)).toBe(VALID);
  });

  it('handles youtu.be short URL', () => {
    expect(extractVideoId(`https://youtu.be/${VALID}`)).toBe(VALID);
  });

  it('handles /embed/ URL', () => {
    expect(extractVideoId(`https://www.youtube.com/embed/${VALID}`)).toBe(VALID);
  });

  it('handles /v/ URL', () => {
    expect(extractVideoId(`https://www.youtube.com/v/${VALID}`)).toBe(VALID);
  });

  it('handles /shorts/ URL', () => {
    expect(extractVideoId(`https://www.youtube.com/shorts/${VALID}`)).toBe(VALID);
  });

  it('handles watch URL with extra query params', () => {
    expect(extractVideoId(`https://www.youtube.com/watch?v=${VALID}&t=30s&list=PLxxx`)).toBe(VALID);
  });

  it('handles URL without protocol prefix', () => {
    expect(extractVideoId(`youtube.com/watch?v=${VALID}`)).toBe(VALID);
  });

  it('returns null for a non-YouTube URL', () => {
    expect(extractVideoId('https://vimeo.com/123456')).toBeNull();
  });

  it('returns null for an empty string', () => {
    expect(extractVideoId('')).toBeNull();
  });

  it('returns null when video ID is too short', () => {
    expect(extractVideoId('https://www.youtube.com/watch?v=short')).toBeNull();
  });

  it('returns null for a plain YouTube homepage', () => {
    expect(extractVideoId('https://www.youtube.com/')).toBeNull();
  });

  it('accepts underscores and hyphens in video ID', () => {
    const id = 'abc_DEF-123'; // exactly 11 characters (a b c _ D E F - 1 2 3)
    expect(extractVideoId(`https://youtu.be/${id}`)).toBe(id);
  });
});

// ---------------------------------------------------------------------------
// extractPlayerResponse()
// ---------------------------------------------------------------------------
describe('extractPlayerResponse()', () => {
  it('extracts the JSON object from valid HTML', () => {
    const result = extractPlayerResponse(makePlayerResponseHtml());
    expect(result).not.toBeNull();
    expect(result.captions.playerCaptionsTracklistRenderer.captionTracks).toHaveLength(2);
  });

  it('returns null when the marker is absent', () => {
    expect(extractPlayerResponse('<html>no player here</html>')).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(extractPlayerResponse('')).toBeNull();
  });

  it('handles escaped double-quotes inside string values', () => {
    const payload = { title: 'He said \\"hello\\"', captions: null };
    const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify(payload)};</script>`;
    const result = extractPlayerResponse(html);
    // Should parse without throwing even though content has escaped quotes
    expect(result).not.toBeNull();
  });

  it('handles deeply nested JSON correctly', () => {
    const nested = { a: { b: { c: { d: { e: 'deep' } } } } };
    const html = `var ytInitialPlayerResponse = ${JSON.stringify(nested)};`;
    const result = extractPlayerResponse(html);
    expect(result.a.b.c.d.e).toBe('deep');
  });

  it('stops at the correct closing brace when multiple objects follow', () => {
    const first = { key: 'first' };
    const second = { key: 'second' };
    const html = `var ytInitialPlayerResponse = ${JSON.stringify(first)};var other = ${JSON.stringify(second)};`;
    const result = extractPlayerResponse(html);
    expect(result.key).toBe('first');
  });

  it('returns null when JSON is malformed', () => {
    const html = 'var ytInitialPlayerResponse = { broken json ;;';
    expect(extractPlayerResponse(html)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// validateCaptionUrl()
// ---------------------------------------------------------------------------
describe('validateCaptionUrl()', () => {
  it('accepts a valid youtube.com HTTPS baseUrl', () => {
    const result = validateCaptionUrl('https://www.youtube.com/api/timedtext?v=ID');
    expect(result).not.toBeNull();
    expect(result).toContain('fmt=json3');
    expect(result).toMatch(/^https:/);
  });

  it('accepts subdomain of youtube.com', () => {
    expect(validateCaptionUrl('https://sub.youtube.com/timedtext?v=ID')).not.toBeNull();
  });

  it('accepts googlevideo.com domain', () => {
    expect(validateCaptionUrl('https://r1---sn-xyz.googlevideo.com/timedtext?v=ID')).not.toBeNull();
  });

  it('accepts ytimg.com domain', () => {
    expect(validateCaptionUrl('https://i.ytimg.com/caption?v=ID')).not.toBeNull();
  });

  it('rejects HTTP (non-HTTPS) URLs — SSRF / downgrade protection', () => {
    expect(validateCaptionUrl('http://www.youtube.com/api/timedtext?v=ID')).toBeNull();
  });

  it('rejects an arbitrary attacker domain', () => {
    expect(validateCaptionUrl('https://evil.com/steal?v=ID')).toBeNull();
  });

  it('rejects a domain that looks similar but is not allowed (youtube.com.evil.com)', () => {
    expect(validateCaptionUrl('https://youtube.com.evil.com/timedtext?v=ID')).toBeNull();
  });

  it('rejects a file:// protocol', () => {
    expect(validateCaptionUrl('file:///etc/passwd')).toBeNull();
  });

  it('returns null for an invalid/malformed URL', () => {
    expect(validateCaptionUrl('not a url at all')).toBeNull();
  });

  it('returns null for an empty string', () => {
    expect(validateCaptionUrl('')).toBeNull();
  });

  it('appends fmt=json3 to the validated URL', () => {
    const result = validateCaptionUrl('https://www.youtube.com/api/timedtext?v=ID');
    expect(result).toContain('fmt=json3');
  });
});

// ---------------------------------------------------------------------------
// fetchTranscript() — integration with mocked fetch
// ---------------------------------------------------------------------------
describe('fetchTranscript()', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    _resetConsentCache(); // ensure consent is re-fetched each test
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Helper: sets up fetch mock for a successful transcript fetch */
  function mockSuccessfulFetch(html = makePlayerResponseHtml(), captionJson = CAPTION_JSON) {
    fetch
      // First call: youtube.com homepage (consent cookie)
      .mockResolvedValueOnce(
        new Response('', {
          status: 200,
          headers: { 'Set-Cookie': 'SOCS=ABC123; Path=/' },
        })
      )
      // Second call: youtube watch page
      .mockResolvedValueOnce(new Response(html, { status: 200 }))
      // Third call: caption timedtext JSON
      .mockResolvedValueOnce(new Response(JSON.stringify(captionJson), { status: 200 }));
  }

  it('returns transcript, title, language, videoId, availableLanguages on success', async () => {
    mockSuccessfulFetch();
    const result = await fetchTranscript('dQw4w9WgXcQ', null, {});
    expect(result.videoId).toBe('dQw4w9WgXcQ');
    expect(result.title).toBe('Rick Astley');
    expect(result.language).toBe('en');
    expect(result.transcript).toContain('Never gonna');
    expect(result.availableLanguages).toHaveLength(2);
  });

  it('picks the requested language when available', async () => {
    mockSuccessfulFetch();
    const result = await fetchTranscript('dQw4w9WgXcQ', 'ja', {});
    expect(result.language).toBe('ja');
  });

  it('falls back to English when requested language is absent', async () => {
    mockSuccessfulFetch();
    const result = await fetchTranscript('dQw4w9WgXcQ', 'de', {});
    expect(result.language).toBe('en');
  });

  it('throws when YouTube page fetch fails', async () => {
    fetch
      .mockResolvedValueOnce(new Response('', { status: 200 })) // consent
      .mockResolvedValueOnce(new Response('', { status: 500 })); // watch page fails
    await expect(fetchTranscript('dQw4w9WgXcQ', null, {}))
      .rejects.toThrow('Failed to fetch YouTube page');
  });

  it('throws when no captions are present in player response', async () => {
    const html = makePlayerResponseHtml([]); // empty tracks
    fetch
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response(html, { status: 200 }));
    await expect(fetchTranscript('dQw4w9WgXcQ', null, {}))
      .rejects.toThrow('No transcript available for this video');
  });

  it('throws when ytInitialPlayerResponse is missing', async () => {
    fetch
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response('<html><title>Video - YouTube</title></html>', { status: 200 }));
    await expect(fetchTranscript('dQw4w9WgXcQ', null, {}))
      .rejects.toThrow('No transcript available for this video');
  });

  it('throws when caption fetch returns non-OK status', async () => {
    mockSuccessfulFetch(makePlayerResponseHtml());
    // Override the third call to simulate a failed caption fetch
    fetch.mockReset();
    fetch
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response(makePlayerResponseHtml(), { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(fetchTranscript('dQw4w9WgXcQ', null, {}))
      .rejects.toThrow('Failed to fetch transcript content');
  });

  it('throws when transcript text is empty after joining', async () => {
    const emptyCaption = { events: [{ segs: [{ utf8: '' }] }] };
    mockSuccessfulFetch(makePlayerResponseHtml(), emptyCaption);
    await expect(fetchTranscript('dQw4w9WgXcQ', null, {}))
      .rejects.toThrow('Transcript is empty');
  });

  it('returns cached result when TRANSCRIPT_CACHE KV returns a hit', async () => {
    const cached = { transcript: 'cached text', title: 'Cached', language: 'en', videoId: 'dQw4w9WgXcQ', availableLanguages: [] };
    const env = {
      TRANSCRIPT_CACHE: {
        get: vi.fn().mockResolvedValue(cached),
        put: vi.fn(),
      },
    };
    const result = await fetchTranscript('dQw4w9WgXcQ', null, env);
    expect(result.fromCache).toBe(true);
    expect(result.transcript).toBe('cached text');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stores result in KV cache after a live fetch', async () => {
    const putMock = vi.fn().mockResolvedValue(undefined);
    const env = {
      TRANSCRIPT_CACHE: {
        get: vi.fn().mockResolvedValue(null), // cache miss
        put: putMock,
      },
    };
    mockSuccessfulFetch();
    await fetchTranscript('dQw4w9WgXcQ', null, env);
    expect(putMock).toHaveBeenCalledOnce();
    // Verify TTL is set (24 hours)
    const [, , opts] = putMock.mock.calls[0];
    expect(opts.expirationTtl).toBe(86400);
  });

  it('proceeds without caching when TRANSCRIPT_CACHE is absent', async () => {
    mockSuccessfulFetch();
    // Should not throw even though there is no KV binding
    await expect(fetchTranscript('dQw4w9WgXcQ', null, {})).resolves.toBeDefined();
  });

  it('uses video title from <title> tag', async () => {
    mockSuccessfulFetch();
    const result = await fetchTranscript('dQw4w9WgXcQ', null, {});
    expect(result.title).toBe('Rick Astley');
  });

  it('falls back to videoId as title when <title> tag is absent', async () => {
    const htmlNoTitle = `<html><body>
<script>var ytInitialPlayerResponse = ${JSON.stringify({ captions: { playerCaptionsTracklistRenderer: { captionTracks: CAPTION_TRACKS } } })};</script>
</body></html>`;
    fetch
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response(htmlNoTitle, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(CAPTION_JSON), { status: 200 }));
    const result = await fetchTranscript('dQw4w9WgXcQ', null, {});
    expect(result.title).toBe('dQw4w9WgXcQ');
  });
});
