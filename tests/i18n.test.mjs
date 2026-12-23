import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS, t, setLang } from '../web/js/core/i18n.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIR = join(ROOT, 'web', 'js');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** Collect string-literal keys passed to t(...) in every module (incl. ternaries like t(a ? 'x' : 'y')). */
function collectUsedKeys() {
  const used = new Map(); // key -> file that uses it
  for (const file of walk(JS_DIR)) {
    // i18n.js itself defines and looks up STRINGS dynamically
    if (file.replace(/\\/g, '/').endsWith('js/core/i18n.js')) continue;
    const src = readFileSync(file, 'utf8');
    const re = /(?<![\w$.])t\(/g;
    let m;
    while ((m = re.exec(src))) {
      // scan the call's top-level argument text up to the matching ')'
      let i = m.index + m[0].length, depth = 1, arg = '';
      while (i < src.length && depth > 0 && arg.length < 400) {
        const ch = src[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        if (depth > 0) arg += ch;
        i++;
      }
      // only string literals before a top-level comma belong to the key expression
      for (const lit of arg.matchAll(/'([A-Za-z][A-Za-z0-9_]*)'/g)) {
        if (!used.has(lit[1])) used.set(lit[1], file.replace(ROOT + '/', ''));
      }
    }
  }
  return used;
}

test('every literal t(key) used in web/js exists in STRINGS (zh + en, non-empty)', () => {
  const used = collectUsedKeys();
  assert.ok(used.size > 100, `expected to find many i18n keys, got ${used.size}`);
  const missing = [];
  const incomplete = [];
  for (const [key, file] of used) {
    const entry = STRINGS[key];
    if (!entry) { missing.push(`${key} (${file})`); continue; }
    if (!Array.isArray(entry) || entry.length !== 2 || entry.some((v) => typeof v !== 'string' || !v.trim())) {
      incomplete.push(`${key} (${file})`);
    }
  }
  assert.deepEqual(missing, [], `keys used in code but missing from i18n dictionary: ${missing.join(', ')}`);
  assert.deepEqual(incomplete, [], `keys with missing/empty zh or en text: ${incomplete.join(', ')}`);
});

test('camera filter key table points at valid STRINGS entries', () => {
  const cam = readFileSync(join(JS_DIR, 'ui', 'camera.js'), 'utf8');
  const block = cam.match(/CAM_FILTER_KEYS\s*=\s*\{([^}]*)\}/);
  assert.ok(block, 'CAM_FILTER_KEYS found');
  for (const m of block[1].matchAll(/:\s*'([A-Za-z0-9_]+)'/g)) {
    assert.ok(STRINGS[m[1]], `camera.js references missing i18n key ${m[1]}`);
  }
});

test('multi-select toolbar "move later" label is translated (regression: moveLater/moveLate typo)', () => {
  setLang('zh');
  assert.equal(t('moveLate'), '后移');
  setLang('en');
  assert.equal(t('moveLate'), 'Later');
  // The old code asked for t('moveLater') which fell back to the raw key name.
  const app = readFileSync(join(JS_DIR, 'app.js'), 'utf8');
  assert.ok(!app.includes("t('moveLater')"), "app.js still calls t('moveLater')");
});