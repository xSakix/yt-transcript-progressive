/**
 * inject-version.js  (IMP-008 / SEC-R2)
 *
 * Stamps the current git short SHA into sw.js's CACHE_NAME, then commits
 * the change so git history accurately reflects each deployed version.
 *
 * Run automatically via the "predeploy" script in package.json.
 * Can also be run manually: node scripts/inject-version.js
 */

import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const swPath    = join(__dirname, '../public/sw.js');

// Determine version string
let version;
try {
  version = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // Not in a git repo or shallow clone — fall back to timestamp
  version = `ts${Date.now()}`;
}

// Stamp the CACHE_NAME
const original = readFileSync(swPath, 'utf8');
const stamped  = original.replace(
  /const CACHE_NAME = 'yt-transcript-[^']+';/,
  `const CACHE_NAME = 'yt-transcript-${version}';`
);

if (stamped === original) {
  console.warn('inject-version: CACHE_NAME pattern not found in sw.js — skipping stamp.');
  process.exit(0);
}

writeFileSync(swPath, stamped);
console.log(`inject-version: sw.js CACHE_NAME set to yt-transcript-${version}`);

// SEC-R2: commit the stamped file so git history stays accurate.
// This prevents source drift between the deployed file and what is in git.
try {
  execSync('git add public/sw.js', { encoding: 'utf8' });

  // Only commit if there is actually a staged change (avoids empty commits)
  const diff = execSync('git diff --cached --name-only', { encoding: 'utf8' }).trim();
  if (diff.includes('public/sw.js')) {
    execSync(
      `git commit -m "chore: stamp sw.js cache version to yt-transcript-${version}"`,
      { encoding: 'utf8' }
    );
    console.log('inject-version: committed stamped sw.js to git');
  }
} catch (e) {
  console.warn(`inject-version: could not commit sw.js — ${e.message}`);
  // Non-fatal: deployment continues even if commit fails
}
