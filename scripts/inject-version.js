/**
 * inject-version.js  (IMP-008)
 * Stamps the current git short SHA into sw.js's CACHE_NAME before deploy,
 * ensuring users always receive the latest static assets after a deployment.
 *
 * Run automatically via the "predeploy" script in package.json.
 * Can also be run manually: node scripts/inject-version.js
 */

import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const swPath = join(__dirname, '../public/sw.js');

let version;
try {
  version = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // Not in a git repo (e.g. CI with shallow clone) — fall back to timestamp
  version = `ts${Date.now()}`;
}

const sw = readFileSync(swPath, 'utf8');
const updated = sw.replace(
  /const CACHE_NAME = 'yt-transcript-[^']+';/,
  `const CACHE_NAME = 'yt-transcript-${version}';`
);

if (updated === sw) {
  console.warn('inject-version: CACHE_NAME pattern not found in sw.js — skipping.');
} else {
  writeFileSync(swPath, updated);
  console.log(`inject-version: sw.js CACHE_NAME set to yt-transcript-${version}`);
}
