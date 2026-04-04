// IMP-008: updateViaCache:'none' ensures the browser always re-checks sw.js
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
}

const form        = document.getElementById('url-form');
const urlInput    = document.getElementById('youtube-url');
const fetchBtn    = document.getElementById('fetch-btn');
const btnLabel    = document.getElementById('btn-label');
const btnSpinner  = document.getElementById('btn-spinner');
const statusEl    = document.getElementById('status');
const resultEl    = document.getElementById('result');
const transcriptEl = document.getElementById('transcript');
const titleEl     = document.getElementById('video-title');
const langBadge   = document.getElementById('lang-badge');
const saveBtn     = document.getElementById('save-btn');
const copyBtn     = document.getElementById('copy-btn');
const langRow     = document.getElementById('lang-row');
const langSelect  = document.getElementById('lang-select');

// IMP-010: currentData is only assigned when a full response is ready to render;
// it is never set to null during an in-flight request.
let currentData = null;

// ---------------------------------------------------------------------------
// Form submit
// ---------------------------------------------------------------------------
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;
  await doFetch(url, null);
});

// IMP-007: re-fetch when the user picks a different language
langSelect.addEventListener('change', async () => {
  const url = urlInput.value.trim();
  if (!url) return;
  await doFetch(url, langSelect.value);
});

async function doFetch(url, lang) {
  setLoading(true);
  hideResultPanel();
  showStatus('', '');

  try {
    const body = { url };
    if (lang) body.lang = lang;

    const res  = await fetch('/api/transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json();

    if (!res.ok) {
      showStatus(data.error || 'Failed to fetch transcript', 'error');
      return;
    }

    // IMP-010: only assign currentData once the full response is ready
    currentData = data;
    renderResult(data);
  } catch {
    showStatus('Network error. Check your connection and try again.', 'error');
  } finally {
    setLoading(false);
  }
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function renderResult(data) {
  titleEl.textContent     = data.title;
  langBadge.textContent   = (data.language || 'unknown').toUpperCase();
  transcriptEl.value      = data.transcript;

  // IMP-007: populate language selector when multiple tracks are available
  if (data.availableLanguages && data.availableLanguages.length > 1) {
    langSelect.innerHTML = '';
    for (const { code, name } of data.availableLanguages) {
      const opt = document.createElement('option');
      opt.value    = code;
      opt.textContent = name;
      opt.selected = code === data.language;
      langSelect.appendChild(opt);
    }
    langRow.classList.remove('hidden');
  } else {
    langRow.classList.add('hidden');
  }

  resultEl.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------
saveBtn.addEventListener('click', () => {
  if (!currentData) return;
  const { title, transcript, videoId, language } = currentData;
  const header  = `${title}\n${'='.repeat(title.length)}\n\n`;
  const blob    = new Blob([header + transcript], { type: 'text/plain;charset=utf-8' });
  const a       = document.createElement('a');
  a.href        = URL.createObjectURL(blob);
  // IMP-014: include language code in filename
  a.download    = `transcript-${videoId}-${language || 'unknown'}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);
});

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------
copyBtn.addEventListener('click', async () => {
  if (!currentData) return;
  try {
    await navigator.clipboard.writeText(currentData.transcript);
    copyBtn.textContent = 'Copied!';
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
  } catch {
    copyBtn.textContent = 'Copy failed';
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function setLoading(loading) {
  fetchBtn.disabled       = loading;
  btnLabel.textContent    = loading ? 'Fetching...' : 'Get Transcript';
  btnSpinner.classList.toggle('hidden', !loading);
}

function showStatus(message, type) {
  if (!message) { statusEl.classList.add('hidden'); return; }
  statusEl.textContent = message;
  statusEl.className   = `status ${type}`;
  statusEl.classList.remove('hidden');
}

// IMP-010: hideResultPanel hides the panel but does NOT clear currentData,
// so save/copy still operate on the last successfully displayed transcript.
function hideResultPanel() {
  resultEl.classList.add('hidden');
}
