if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const form = document.getElementById('url-form');
const urlInput = document.getElementById('youtube-url');
const fetchBtn = document.getElementById('fetch-btn');
const btnLabel = document.getElementById('btn-label');
const btnSpinner = document.getElementById('btn-spinner');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const transcriptEl = document.getElementById('transcript');
const titleEl = document.getElementById('video-title');
const langBadge = document.getElementById('lang-badge');
const saveBtn = document.getElementById('save-btn');
const copyBtn = document.getElementById('copy-btn');

let currentData = null;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;

  setLoading(true);
  hideResult();
  showStatus('', '');

  try {
    const res = await fetch('/api/transcript', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    const data = await res.json();

    if (!res.ok) {
      showStatus(data.error || 'Failed to fetch transcript', 'error');
      return;
    }

    currentData = data;
    titleEl.textContent = data.title;
    langBadge.textContent = data.language?.toUpperCase() || 'UNKNOWN';
    transcriptEl.value = data.transcript;
    resultEl.classList.remove('hidden');
  } catch {
    showStatus('Network error. Check your connection and try again.', 'error');
  } finally {
    setLoading(false);
  }
});

saveBtn.addEventListener('click', () => {
  if (!currentData) return;
  const content = `${currentData.title}\n${'='.repeat(currentData.title.length)}\n\n${currentData.transcript}`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `transcript-${currentData.videoId}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);
});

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

function setLoading(loading) {
  fetchBtn.disabled = loading;
  btnLabel.textContent = loading ? 'Fetching...' : 'Get Transcript';
  btnSpinner.classList.toggle('hidden', !loading);
}

function showStatus(message, type) {
  if (!message) {
    statusEl.classList.add('hidden');
    return;
  }
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;
  statusEl.classList.remove('hidden');
}

function hideResult() {
  resultEl.classList.add('hidden');
  currentData = null;
}
