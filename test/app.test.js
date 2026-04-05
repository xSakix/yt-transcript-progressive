/**
 * Frontend (app.js) unit tests.
 *
 * Runs in the jsdom environment to simulate the browser DOM.
 * The fetch API is stubbed via vi.stubGlobal so no real HTTP requests are made.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dir = dirname(__filename);

// ---------------------------------------------------------------------------
// Load index.html into jsdom before each test
// ---------------------------------------------------------------------------

function loadDOM() {
  const html = readFileSync(join(__dir, '../public/index.html'), 'utf8');
  document.open();
  document.write(html);
  document.close();
}

// Minimal service worker stub so app.js registration doesn't throw
function stubServiceWorker() {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn().mockResolvedValue({}) },
  });
}

// Load and execute app.js inside the jsdom context
async function loadApp() {
  // We can't import it as a module (it directly references DOM globals at top level),
  // so we evaluate the source in the current jsdom context.
  const src = readFileSync(join(__dir, '../public/app.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  new Function(src)();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSuccessResponse(overrides = {}) {
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        transcript: 'Never gonna give you up',
        title: 'Rick Astley',
        videoId: 'dQw4w9WgXcQ',
        language: 'en',
        availableLanguages: [
          { code: 'en', name: 'English' },
          { code: 'ja', name: 'Japanese' },
        ],
        ...overrides,
      }),
  };
}

function makeErrorResponse(error = 'No transcript available for this video', status = 404) {
  return {
    ok: false,
    status,
    json: () => Promise.resolve({ error }),
  };
}

async function submitForm(url) {
  const input = document.getElementById('youtube-url');
  const form = document.getElementById('url-form');
  input.value = url;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  // Flush promises
  await new Promise((r) => setTimeout(r, 0));
}

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

beforeEach(async () => {
  loadDOM();
  stubServiceWorker();
  vi.stubGlobal('fetch', vi.fn());
  // Stub clipboard
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  await loadApp();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Form submission
// ---------------------------------------------------------------------------

describe('Form submission', () => {
  it('calls fetch with POST /api/transcript and the entered URL', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    expect(fetch).toHaveBeenCalledOnce();
    const [url, opts] = fetch.mock.calls[0];
    expect(url).toBe('/api/transcript');
    expect(opts.method).toBe('POST');
    const body = JSON.parse(opts.body);
    expect(body.url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });

  it('does not include lang in the initial request body', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.lang).toBeUndefined();
  });

  it('does nothing when input is empty', async () => {
    await submitForm('');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('trims whitespace from the URL before sending', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('  https://youtu.be/dQw4w9WgXcQ  ');

    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.url).toBe('https://youtu.be/dQw4w9WgXcQ');
  });
});

// ---------------------------------------------------------------------------
// Loading state
// ---------------------------------------------------------------------------

describe('Loading state', () => {
  it('disables the fetch button during a request', async () => {
    let resolveRequest;
    fetch.mockReturnValue(
      new Promise((r) => { resolveRequest = r; })
    );
    const input = document.getElementById('youtube-url');
    const btn   = document.getElementById('fetch-btn');
    input.value = 'https://youtu.be/dQw4w9WgXcQ';
    document.getElementById('url-form').dispatchEvent(new Event('submit', { bubbles: true }));

    await new Promise((r) => setTimeout(r, 0));
    expect(btn.disabled).toBe(true);

    resolveRequest(makeSuccessResponse());
    await new Promise((r) => setTimeout(r, 20));
    expect(btn.disabled).toBe(false);
  });

  it('shows the spinner during a request and hides it after', async () => {
    let resolveRequest;
    fetch.mockReturnValue(new Promise((r) => { resolveRequest = r; }));
    const spinner = document.getElementById('btn-spinner');
    const input   = document.getElementById('youtube-url');
    input.value = 'https://youtu.be/dQw4w9WgXcQ';
    document.getElementById('url-form').dispatchEvent(new Event('submit', { bubbles: true }));

    await new Promise((r) => setTimeout(r, 0));
    expect(spinner.classList.contains('hidden')).toBe(false);

    resolveRequest(makeSuccessResponse());
    await new Promise((r) => setTimeout(r, 20));
    expect(spinner.classList.contains('hidden')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Result rendering
// ---------------------------------------------------------------------------

describe('Result rendering', () => {
  it('shows the result panel after a successful fetch', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const result = document.getElementById('result');
    expect(result.classList.contains('hidden')).toBe(false);
  });

  it('displays the video title', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    expect(document.getElementById('video-title').textContent).toBe('Rick Astley');
  });

  it('displays the language badge in uppercase', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    expect(document.getElementById('lang-badge').textContent).toBe('EN');
  });

  it('populates the transcript textarea', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    expect(document.getElementById('transcript').value).toBe('Never gonna give you up');
  });

  it('shows the language selector when >1 track available', async () => {
    fetch.mockResolvedValue(makeSuccessResponse()); // returns EN + JA
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    expect(document.getElementById('lang-row').classList.contains('hidden')).toBe(false);
    const opts = document.getElementById('lang-select').querySelectorAll('option');
    expect(opts.length).toBe(2);
  });

  it('hides the language selector when only one track is available', async () => {
    fetch.mockResolvedValue(makeSuccessResponse({ availableLanguages: [{ code: 'en', name: 'English' }] }));
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    expect(document.getElementById('lang-row').classList.contains('hidden')).toBe(true);
  });

  it('marks the current language as selected in the dropdown', async () => {
    fetch.mockResolvedValue(makeSuccessResponse({ language: 'ja' }));
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const select = document.getElementById('lang-select');
    expect(select.value).toBe('ja');
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('Error handling', () => {
  it('shows an error status when the API returns a non-OK response', async () => {
    fetch.mockResolvedValue(makeErrorResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const status = document.getElementById('status');
    expect(status.classList.contains('hidden')).toBe(false);
    expect(status.textContent).toBe('No transcript available for this video');
  });

  it('keeps result panel hidden on error', async () => {
    fetch.mockResolvedValue(makeErrorResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    expect(document.getElementById('result').classList.contains('hidden')).toBe(true);
  });

  it('shows a network error message when fetch throws', async () => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const status = document.getElementById('status');
    expect(status.textContent).toContain('Network error');
  });
});

// ---------------------------------------------------------------------------
// Language selector re-fetch (IMP-007)
// ---------------------------------------------------------------------------

describe('Language selector re-fetch (IMP-007)', () => {
  it('re-fetches with the selected lang when the user changes language', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    fetch.mockClear();
    fetch.mockResolvedValue(makeSuccessResponse({ language: 'ja', transcript: 'Japanese text' }));

    const select = document.getElementById('lang-select');
    select.value = 'ja';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    expect(fetch).toHaveBeenCalledOnce();
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.lang).toBe('ja');
  });

  it('updates the transcript textarea after language change', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    fetch.mockResolvedValue(makeSuccessResponse({ language: 'ja', transcript: 'Japanese text' }));
    const select = document.getElementById('lang-select');
    select.value = 'ja';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    expect(document.getElementById('transcript').value).toBe('Japanese text');
  });
});

// ---------------------------------------------------------------------------
// Save button (IMP-014)
// ---------------------------------------------------------------------------

describe('Save button', () => {
  it('triggers a file download with correct filename including language code', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    // Stub URL.createObjectURL / revokeObjectURL
    const createObjectURL = vi.fn().mockReturnValue('blob:fake-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    // Track anchor appended to body
    const originalAppendChild = document.body.appendChild.bind(document.body);
    const anchors = [];
    vi.spyOn(document.body, 'appendChild').mockImplementation((el) => {
      anchors.push(el);
      return el;
    });
    vi.spyOn(document.body, 'removeChild').mockImplementation(() => {});

    document.getElementById('save-btn').click();
    await new Promise((r) => setTimeout(r, 0));

    expect(anchors.length).toBeGreaterThan(0);
    const anchor = anchors[0];
    expect(anchor.download).toBe('transcript-dQw4w9WgXcQ-en.txt');
  });

  it('includes the title header in the downloaded blob content', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    let capturedBlob;
    const createObjectURL = vi.fn().mockImplementation((blob) => {
      capturedBlob = blob;
      return 'blob:fake';
    });
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(document.body, 'appendChild').mockImplementation((el) => el);
    vi.spyOn(document.body, 'removeChild').mockImplementation(() => {});

    document.getElementById('save-btn').click();
    await new Promise((r) => setTimeout(r, 0));

    const text = await capturedBlob.text();
    expect(text).toContain('Rick Astley');
    expect(text).toContain('Never gonna give you up');
  });

  it('does nothing if no transcript is loaded yet', () => {
    const createObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
    document.getElementById('save-btn').click();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('uses unknown as language fallback when language is missing', async () => {
    fetch.mockResolvedValue(makeSuccessResponse({ language: undefined }));
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const createObjectURL = vi.fn().mockReturnValue('blob:fake');
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
    const anchors = [];
    vi.spyOn(document.body, 'appendChild').mockImplementation((el) => { anchors.push(el); return el; });
    vi.spyOn(document.body, 'removeChild').mockImplementation(() => {});

    document.getElementById('save-btn').click();
    await new Promise((r) => setTimeout(r, 0));

    expect(anchors[0]?.download).toBe('transcript-dQw4w9WgXcQ-unknown.txt');
  });
});

// ---------------------------------------------------------------------------
// Copy button
// ---------------------------------------------------------------------------

describe('Copy button', () => {
  it('copies transcript text to clipboard', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    document.getElementById('copy-btn').click();
    await new Promise((r) => setTimeout(r, 0));

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Never gonna give you up');
  });

  it('shows "Copied!" feedback after successful copy', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const btn = document.getElementById('copy-btn');
    btn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(btn.textContent).toBe('Copied!');
  });

  it('shows "Copy failed" when clipboard is denied', async () => {
    navigator.clipboard.writeText = vi.fn().mockRejectedValue(new Error('Permission denied'));
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    const btn = document.getElementById('copy-btn');
    btn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(btn.textContent).toBe('Copy failed');
  });

  it('does nothing when no transcript is loaded', () => {
    document.getElementById('copy-btn').click();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// currentData persistence (IMP-010)
// ---------------------------------------------------------------------------

describe('currentData not cleared during in-flight requests (IMP-010)', () => {
  it('keeps previous transcript visible while a new request is in-flight', async () => {
    fetch.mockResolvedValue(makeSuccessResponse());
    await submitForm('https://youtu.be/dQw4w9WgXcQ');

    // Start a second request that does not resolve yet
    let resolveSecond;
    fetch.mockReturnValue(new Promise((r) => { resolveSecond = r; }));
    document.getElementById('youtube-url').value = 'https://youtu.be/dQw4w9WgXcQ';
    document.getElementById('url-form').dispatchEvent(new Event('submit', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    // Result panel is hidden (hideResultPanel called), but save/copy still work on old data
    const copyBtn = document.getElementById('copy-btn');
    // currentData is still set — clicking copy should call writeText
    // (result panel hidden but data not null)
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Never gonna give you up');

    resolveSecond(makeSuccessResponse());
  });
});
