import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * Verifies that all npm packages in package-lock.json use approved licenses.
 * - Production dependencies must use strictly permissive licenses compatible with MIT-0.
 * - Dev-only build/test tooling may also use weak-copyleft/data licenses (MPL-2.0, CC-BY-4.0, etc.).
 * - Strong copyleft (GPL/LGPL/AGPL) and non-commercial licenses are always rejected.
 */

const PROD_ALLOWED = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
]);

const DEV_ALLOWED = new Set([
  ...PROD_ALLOWED,
  'MPL-2.0',
  'BlueOak-1.0.0',
  'Python-2.0',
  'CC-BY-4.0',
]);

// Build-time WGSL bundler packages whose published package.json omits the top-level
// SPDX string in package-lock.json (upstream repository is dual-licensed MIT OR Apache-2.0).
const DEV_UNSPECIFIED_ALLOWLIST = new Set([
  'node_modules/wesl-link',
  'node_modules/wesl-tooling',
]);

function parseSimpleOrExpression(expr) {
  return expr
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isAllowed(license, isDev, pkgPath) {
  if (!license) {
    return isDev && DEV_UNSPECIFIED_ALLOWLIST.has(pkgPath);
  }
  const allowedSet = isDev ? DEV_ALLOWED : PROD_ALLOWED;
  if (allowedSet.has(license)) {
    return true;
  }
  // Handle simple "A OR B" SPDX expressions (any branch permitted).
  if (/\s+OR\s+/i.test(license) && !/\s+AND\s+/i.test(license)) {
    return parseSimpleOrExpression(license).some((branch) => allowedSet.has(branch));
  }
  return false;
}

const lockPath = path.resolve(process.cwd(), 'package-lock.json');
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));

const violations = [];
let prodCount = 0;
let devCount = 0;

for (const [pkgPath, info] of Object.entries(lock.packages ?? {})) {
  if (!pkgPath) continue; // root package
  const isDev = Boolean(info.dev);
  if (isDev) devCount++;
  else prodCount++;

  if (!isAllowed(info.license, isDev, pkgPath)) {
    violations.push({
      pkgPath,
      scope: isDev ? 'dev' : 'prod',
      license: info.license ?? 'UNSPECIFIED',
    });
  }
}

if (violations.length > 0) {
  console.error('❌ Disallowed npm dependency license(s) detected:');
  for (const v of violations) {
    console.error(`  - [${v.scope}] ${v.pkgPath}: ${v.license}`);
  }
  process.exit(1);
}

console.log(`✅ License check passed (${prodCount} prod, ${devCount} dev packages verified).`);
