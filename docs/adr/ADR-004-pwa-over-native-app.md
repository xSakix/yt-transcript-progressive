# ADR-004 — Progressive Web App (PWA) over Native Android App

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

The target platform is Android mobile. The two primary delivery mechanisms are a native Android application (published to Google Play or sideloaded) and a Progressive Web App (installable directly from the browser). The requirement is for the user to be able to install the app on their device from a YouTube URL.

---

## Decision

Deliver the application as a **Progressive Web App** using the standard PWA stack: a Web App Manifest (`public/manifest.json`) and a Service Worker (`public/sw.js`) registered from `public/app.js`.

**PWA installation signals present in the codebase:**
- `public/index.html` line 12: `<link rel="manifest" href="/manifest.json">`
- `public/index.html` lines 6–11: `theme-color`, Apple PWA meta tags
- `public/manifest.json`: `"display": "standalone"`, `"start_url": "/"`, icons array
- `public/app.js` lines 1–3: `navigator.serviceWorker.register('/sw.js')`

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| Native Android app (Kotlin/Java) | Requires Android SDK, separate codebase, Google Play publishing process or manual APK distribution; cannot share code with the web interface |
| React Native | Cross-platform but adds a full React Native toolchain, separate build pipeline, and native module bridging |
| Flutter | Similar cross-platform story but requires Dart knowledge and a separate codebase from the web version |
| Capacitor (web-to-native wrapper) | Would wrap the existing web code but adds a native build step and requires Android Studio |

---

## Consequences

**Positive:**
- Single codebase serves both the web and the installed mobile app.
- No app store review process; deploy updates via `wrangler deploy` and users receive them immediately (subject to service worker cache update cycle).
- No APK signing, versioning, or distribution infrastructure required.
- The installed app (`display: standalone`) appears as a native-like full-screen app on the home screen.
- Works on desktop browsers and iOS Safari (with limitations) in addition to Android Chrome.

**Negative:**
- PWA capabilities on Android are limited compared to native apps: no background processing, no access to contacts or SMS, no deep OS integration.
- The [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API) is available on Android Chrome but the current implementation uses the simpler Blob + anchor-click download pattern (`app.js` lines 55–66), which does not allow the user to choose a save location — the file goes to the default Downloads folder.
- Android Chrome PWA install prompt requires visiting the site (usually twice) and meeting installability criteria; there is no one-click install link the user can share.
- iOS support is limited: `display: standalone` works on Safari but push notifications and background sync are unavailable.
