# ADR-006 — SVG Icons in the PWA Manifest

**Status:** Accepted (with noted risk)  
**Date:** 2026-04-04

---

## Context

The Web App Manifest requires icons for Android home screen installation. Icons can be provided as PNG (most widely supported), WebP, or SVG. PNG requires one file per resolution (typically 192×192 and 512×512 at minimum). SVG is resolution-independent and requires only one file per logical icon, but browser support in manifest contexts varies.

---

## Decision

Use **SVG icons** referenced in `public/manifest.json` with `type: "image/svg+xml"`.

**`public/manifest.json` lines 11–23:**
```json
"icons": [
  {
    "src": "/icons/icon-192.svg",
    "sizes": "192x192",
    "type": "image/svg+xml"
  },
  {
    "src": "/icons/icon-512.svg",
    "sizes": "512x512",
    "type": "image/svg+xml",
    "purpose": "any maskable"
  }
]
```

Icons are simple SVG files with a red rounded rectangle and white "YT" text (`public/icons/icon-192.svg`, `public/icons/icon-512.svg`).

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| PNG icons (multiple sizes) | Requires either a graphics tool or a code-based PNG generation script (e.g., using `canvas`, `sharp`, or `jimp`); adds a build dependency or manual asset creation step |
| Inline base64 PNG in manifest | Non-standard; not supported by all browsers |
| Single PNG at 512×512 only | Would satisfy Chrome's minimum requirement but provides no 192×192 for legacy Android |

---

## Consequences

**Positive:**
- No build step required to generate multiple PNG sizes.
- A single SVG file scales correctly to any resolution the OS requests.
- Icons are human-readable and editable in any text editor.

**Negative:**
- **Android Chrome's PWA install criteria have historically required at least one PNG icon.** SVG support in Web App Manifests was introduced in Chrome 93 (September 2021) but has had inconsistent behaviour across Android versions and OEM browser implementations. On older Android devices or non-Chrome browsers, the install prompt may not appear.
- The `purpose: "any maskable"` on the 512px SVG icon assumes the icon design is safe within the maskable safe zone (a centred circle covering ~80% of the image). The current "YT" text design may be clipped on devices that apply an aggressive circular mask.
- No fallback PNG is provided, so if SVG is not recognised, there is no icon at all — which is worse than a generic placeholder.
