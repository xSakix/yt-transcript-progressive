# ADR-003 — Vanilla JavaScript/HTML/CSS with No Build Step

**Status:** Accepted  
**Date:** 2026-04-04

---

## Context

The frontend of the PWA needs to be served as static files. A build pipeline (bundler, transpiler, minifier) is one option; serving raw source files is another. The choice affects developer experience, deployment complexity, and long-term maintainability.

---

## Decision

Write the frontend in **plain HTML, CSS, and JavaScript with no build tooling**. Files are served directly from the `public/` directory as authored, with no compilation, transpilation, or bundling step.

**Evidence of this choice:**
- `public/index.html` loads scripts with `<script src="/app.js">` (line 69) — no module bundler entry point.
- `package.json` has no `build` script and no dependencies such as Webpack, Vite, Rollup, Babel, or TypeScript.
- `public/app.js` uses no `import` statements; all DOM references are via `getElementById`.
- CSS is plain CSS with custom properties (variables); no preprocessor (Sass, Less, PostCSS).

---

## Alternatives Considered

| Alternative | Reason not chosen |
|---|---|
| React / Vue / Svelte | Adds a full build pipeline and component model for what is currently a single-screen app with ~100 lines of JS |
| TypeScript | Adds a compilation step and tsconfig for marginal benefit at this codebase size |
| Vite + vanilla JS | Would provide HMR for development and a minified production build, but adds `node_modules` build dependencies and a `dist/` output directory |
| Web Components | Standards-based but adds boilerplate for a codebase that has no reuse cases yet |

---

## Consequences

**Positive:**
- No build step means any change to `public/` is live immediately after `wrangler deploy`.
- The entire frontend can be understood by reading three files (`index.html`, `app.js`, `style.css`) without understanding a build graph.
- No `devDependencies` beyond `wrangler` itself.
- Deployed files are identical to source files — no source-map complexity, no minified code to debug.

**Negative:**
- No tree-shaking or minification; all JS and CSS is delivered as-is (currently small enough that this is not a performance concern).
- No type checking; errors in `app.js` are only caught at runtime.
- As the codebase grows (e.g., language selector, history view, settings), a single `app.js` file without modules will become harder to navigate.
- No hot module replacement during development; changes require a manual browser refresh.
