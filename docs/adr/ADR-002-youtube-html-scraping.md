# ADR-002 — YouTube HTML Scraping for Transcript Extraction

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

To extract a transcript for a YouTube video, the application needs access to YouTube's caption data. YouTube embeds caption track metadata directly in the HTML of every watch page as part of the `ytInitialPlayerResponse` JavaScript object. The actual timed-text content is available at a URL (`baseUrl`) embedded within that metadata.

---

## Decision

Fetch the YouTube watch page server-side and extract caption data by **splitting the raw HTML on the literal string `"captions":`** to locate the embedded JSON fragment, then split that fragment on `,"videoDetails"` to isolate it, and finally `JSON.parse` the result. The extracted `baseUrl` from the selected caption track is then fetched with `&fmt=json3` appended to retrieve the timed-text as structured JSON.

**Extraction logic (`src/worker.js`, lines 83–128):**
```js
// Step 1: locate captions JSON fragment
const captionSplit = html.split('"captions":');
const rawJson = captionSplit[1].split(',"videoDetails"')[0];
const captionsJson = JSON.parse(rawJson);

// Step 2: select track
const captionTracks = captionsJson?.playerCaptionsTracklistRenderer?.captionTracks;
const track = captionTracks.find(t => t.languageCode === 'en') || captionTracks[0];

// Step 3: fetch timed-text JSON
const captionUrl = `${track.baseUrl}&fmt=json3`;
const captionData = await fetch(captionUrl);

// Step 4: join text segments
const transcript = captionData.events
  .filter(e => e.segs)
  .map(e => e.segs.map(s => s.utf8 || '').join(''))
  .join(' ')
  .replace(/\s+/g, ' ')
  .trim();
```

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| YouTube Data API v3 (official) | Requires a Google Cloud project, API key management, and is subject to quota limits (10,000 units/day free). The Captions resource requires OAuth for non-CC videos. Adds operational dependency. |
| Third-party transcript APIs (e.g., RapidAPI services) | Adds cost, a third-party dependency, and a secret to manage. |
| `youtube-transcript` npm package | This package uses the same HTML-split approach internally but targets Node.js runtime. Cloudflare Workers run on V8 isolates (not Node.js), so Node.js-specific APIs (`http`, `https`, `stream`) are not available. The logic was reproduced directly using the `fetch` API available in Workers. |
| `yt-dlp` / `youtube-dl` subprocess | Cannot run subprocesses inside a Cloudflare Worker. |

---

## Consequences

**Positive:**
- No API key, no quota, no Google Cloud project required.
- Works for any video that has captions available (auto-generated or manual).
- No per-request cost to a third party.

**Negative:**
- **Fragile by design.** The `html.split('"captions":')` approach is not a structured parse. YouTube is under no obligation to keep this field name or its position in the page. Any change to key ordering, field naming, or JSON embedding format silently breaks all transcript fetches.
- The GDPR consent gate is bypassed with a hardcoded cookie value (`CONSENT=YES+cb.20210328-17-p0.en+FX+119`, `worker.js` line 68) that embeds a 2021 date. If YouTube's consent mechanism changes, requests from GDPR regions will fail.
- YouTube may block requests based on User-Agent fingerprinting or IP range. The current mitigation is spoofing a Chrome browser User-Agent (line 65), which is not guaranteed to remain effective.
- This approach has no mechanism for bot-detection bypass (e.g., Cloudflare Turnstile challenges that YouTube may issue).
