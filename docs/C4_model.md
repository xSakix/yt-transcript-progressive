# C4 Architecture Model — YT Transcript PWA

> Diagrams use [Mermaid](https://mermaid.js.org/) syntax. All descriptions are derived exclusively from the source files in this repository.

---

## Level 1 — System Context

Who uses the system and what external systems does it interact with.

```mermaid
C4Context
    title System Context — YT Transcript PWA

    Person(user, "User", "A person on an Android mobile device (or any browser) who wants to extract the transcript of a YouTube video.")

    System(pwa, "YT Transcript PWA", "A Progressive Web App deployed as a single Cloudflare Worker. Accepts a YouTube URL, fetches and displays the transcript, and allows saving it as a .txt file.")

    System_Ext(youtube, "YouTube", "google.com/youtube. Hosts video watch pages that embed caption track metadata and serves the timed-text caption files.")

    Rel(user, pwa, "Visits app URL in browser / launches from home screen, submits a YouTube URL, reads transcript, saves .txt file")
    Rel(pwa, youtube, "HTTP GET watch page + timed-text caption file", "HTTPS")
```

**Key facts from code:**
- The user interacts via `public/index.html` loaded in a browser.
- The only external system is YouTube (`youtube.com/watch` page + `baseUrl` caption endpoint extracted from page HTML).
- There is no user authentication and no database. The system is stateless.

---

## Level 2 — Containers

The major deployable/runnable units inside the system.

```mermaid
C4Container
    title Container Diagram — YT Transcript PWA

    Person(user, "User", "Mobile or desktop browser")

    Container_Boundary(cf, "Cloudflare Edge (yt-transcript-pwa.workers.dev)") {
        Container(worker, "Cloudflare Worker", "JavaScript ES Module (src/worker.js)", "Routes HTTP requests. Handles POST /api/transcript; delegates all other requests to the Static Asset binding.")
        Container(assets, "Workers Static Assets", "Cloudflare Static Asset Binding (./public/)", "Serves the PWA shell: index.html, app.js, style.css, manifest.json, sw.js, icons. Configured via wrangler.toml [assets] binding.")
    }

    Container(browser_pwa, "Browser PWA Client", "Vanilla HTML + CSS + JS (public/)", "Runs in the user's browser. Registers a Service Worker, renders the UI, calls /api/transcript, and triggers .txt file download via Blob + anchor click.")
    Container(sw, "Service Worker", "public/sw.js (Cache API)", "Intercepts browser fetch events. Cache-first for static shell files; network pass-through for /api/ requests.")

    System_Ext(youtube, "YouTube", "External — watch page HTML + timed-text JSON endpoint")

    Rel(user, browser_pwa, "Loads app, pastes YouTube URL, clicks buttons")
    Rel(browser_pwa, sw, "All outbound fetches intercepted by")
    Rel(sw, assets, "Cache miss → GET static files", "HTTPS")
    Rel(browser_pwa, worker, "POST /api/transcript {url}", "HTTPS / JSON")
    Rel(worker, youtube, "GET watch page + GET caption file", "HTTPS")
    Rel(worker, assets, "Non-API requests forwarded via env.ASSETS.fetch()", "internal CF binding")
```

**Key facts from code:**
- `wrangler.toml`: `main = "src/worker.js"`, `[assets] directory = "./public"`, `binding = "ASSETS"`.
- Worker routes: `OPTIONS` → CORS preflight; `POST /api/transcript` → `handleTranscript()`; everything else → `env.ASSETS.fetch(request)`.
- Service worker scope is `/` (registered at root in `app.js` line 2).
- Static assets cached on SW `install` event: `'/', '/app.js', '/style.css', '/manifest.json', '/icons/icon-192.svg', '/icons/icon-512.svg'` (`sw.js` lines 2–9).

---

## Level 3 — Components

Internal components of the **Cloudflare Worker** container (`src/worker.js`).

```mermaid
C4Component
    title Component Diagram — Cloudflare Worker (src/worker.js)

    Container_Boundary(worker, "Cloudflare Worker") {
        Component(router, "Request Router", "fetch() default export", "Entry point for every HTTP request. Dispatches OPTIONS to CORS handler, POST /api/transcript to Transcript Handler, all else to Asset Proxy.")

        Component(cors, "CORS Header Factory", "corsHeaders()", "Returns the Access-Control-Allow-* headers object. Origin is wildcard (*). Used by every outbound response.")

        Component(json_resp, "JSON Response Factory", "jsonResponse(data, status)", "Constructs a Response with Content-Type: application/json and CORS headers attached.")

        Component(handler, "Transcript Request Handler", "handleTranscript(request)", "Parses the JSON request body. Delegates video ID extraction and transcript fetch. Returns JSON success/error response.")

        Component(extractor, "Video ID Extractor", "extractVideoId(url)", "Applies a single regex pattern to the supplied URL string. Matches v=, /v/, youtu.be/, /embed/, /shorts/ forms. Returns 11-char ID or null.")

        Component(fetcher, "YouTube Transcript Fetcher", "fetchTranscript(videoId)", "1. Fetches youtube.com/watch page with browser User-Agent + CONSENT cookie. 2. Splits HTML on the '\"captions\":' token to locate embedded JSON. 3. Selects caption track (prefers 'en'). 4. Fetches track's baseUrl with &fmt=json3. 5. Joins event.segs[].utf8 text. Returns {transcript, title, language, videoId}.")

        Component(asset_proxy, "Static Asset Proxy", "env.ASSETS.fetch(request)", "Cloudflare Workers Assets binding. Serves public/ directory files for all non-API routes.")
    }

    Rel(router, cors, "OPTIONS request")
    Rel(router, handler, "POST /api/transcript")
    Rel(router, asset_proxy, "all other requests")
    Rel(handler, extractor, "extract video ID from URL")
    Rel(handler, fetcher, "fetch transcript for videoId")
    Rel(handler, json_resp, "build success/error response")
    Rel(fetcher, json_resp, "")
```

---

## Level 4 — Code (Key Algorithm)

The transcript extraction algorithm inside `fetchTranscript()` (`src/worker.js`, lines 59–129).

```
fetchTranscript(videoId)
│
├── 1. HTTP GET https://www.youtube.com/watch?v={videoId}&hl=en
│        Headers:
│          User-Agent: Chrome/120 desktop spoof
│          Accept-Language: en-US,en;q=0.9
│          Cookie: CONSENT=YES+cb... (bypass GDPR gate)
│
├── 2. Extract title
│        Regex: /<title>(.+?) - YouTube<\/title>/
│        Fallback: videoId
│
├── 3. Locate caption metadata in HTML
│        html.split('"captions":')   → parts[1]
│        parts[1].split(',"videoDetails"')[0]   → rawJson
│        JSON.parse(rawJson)
│          └── .playerCaptionsTracklistRenderer.captionTracks[]
│
├── 4. Select caption track
│        Priority: languageCode === 'en'
│               → languageCode.startsWith('en')
│               → captionTracks[0]
│
├── 5. Fetch caption data
│        GET {track.baseUrl}&fmt=json3   → JSON
│          └── .events[].segs[].utf8
│
└── 6. Assemble transcript text
         events.filter(e => e.segs)
           .map(e => e.segs.map(s => s.utf8 || '').join(''))
           .join(' ')
           .replace(/\s+/g, ' ')
           .trim()
         → return { transcript, title, language, videoId }
```

**Data flow from browser to file:**

```
[User types URL]
      ↓
[app.js] POST /api/transcript { url }
      ↓
[Worker] extractVideoId() → fetchTranscript()
      ↓
[YouTube] GET watch page → GET caption JSON
      ↓
[Worker] → JSON { transcript, title, language, videoId }
      ↓
[app.js] renders transcript in <textarea>
      ↓
[User clicks "Save as .txt"]
      ↓
[app.js] Blob('text/plain') → URL.createObjectURL → <a download> click
      ↓
[Device filesystem] transcript-{videoId}.txt
```
