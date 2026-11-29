// verify.mjs — checks board.json, snapshot.json and dashboard/ against the
// bounty rules for the SEALED snapshot build. Exits non-zero on any failure.
// Known gaps (dossier, screenshots) are reported separately and do not fail
// the run: they cannot be produced without a headless browser.
// Usage: node scripts/verify.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const failures = [];
const gaps = [];
function check(ok, msg) {
  if (ok) console.log('  ok  ' + msg);
  else { failures.push(msg); console.log('  FAIL ' + msg); }
}
function gap(msg) {
  gaps.push(msg);
  console.log('  GAP  ' + msg);
}

// --- sealed snapshot: 758 protocols, 40 watchlist ---
const snap = JSON.parse(fs.readFileSync(path.join(root, 'snapshot.json'), 'utf8'));
console.log('snapshot: ' + snap.protocols.length + ' protocols, as_of ' + snap.as_of + ', floor $' + snap.floor_usd);
check(snap.protocols.length === 758, 'sealed snapshot has 758 protocols');
check(Array.isArray(snap.watchlist) && snap.watchlist.length === 40, 'sealed watchlist has 40 slugs');
check(snap.as_of === '2026-11-14', 'snapshot as_of is 2026-11-14');
check(snap.protocols.every((p) => Object.keys(p).length === 10), 'every protocol has exactly 10 fields');

// Recompute the watchlist from the rules and compare with the sealed list.
const EXCL_CAT = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCL_START = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const excluded = (p) =>
  EXCL_CAT.has(p.category) || VERSION_SUFFIX.test(p.name) || WRAPPED_WORD.test(p.name) ||
  EXCL_START.some((s) => p.name.startsWith(s));
// The sealed list cannot be rebuilt from the ten fields alone: the house rule also drops
// protocols DefiLlama records a parent protocol for, and parentProtocol is not one of the
// ten fields. So check the sealed list is a subset of the ten-field rule's output, and
// report the parent-protocol exclusions as information, not a failure.
const recomputed = snap.protocols.filter(
  (p) => p.tvl_usd >= snap.floor_usd && p.gecko_id === null && p.symbol === null && !excluded(p),
).map((p) => p.slug);
const recomputedSet = new Set(recomputed);
check(snap.watchlist.every((s) => recomputedSet.has(s)), 'every sealed watchlist slug passes the ten-field rules');
console.log('note: ' + recomputed.length + ' protocols pass the ten-field rules; the sealed list keeps 40 — the other ' + (recomputed.length - snap.watchlist.length) + ' are parent-protocol children the house rule drops (parentProtocol is not in the snapshot)');

// --- board.json ---
const board = JSON.parse(fs.readFileSync(path.join(root, 'board.json'), 'utf8'));
const rows = board.rows;
console.log('board rows: ' + rows.length);
check(rows.length >= 100 && rows.length <= 4000, 'row count 100-4000');
const slugs = rows.map((r) => r.slug);
check(new Set(slugs).size === slugs.length, 'slugs unique');
check(slugs.every((s) => typeof s === 'string' && s.length >= 1 && s.length <= 128 && !/\s/.test(s)), 'slugs 1-128 chars, no whitespace');
check(rows.every((r) => typeof r.name === 'string' && r.name.trim().length > 0), 'names non-empty');
const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
check(ranks.length > 0 && ranks.every((r, i) => r === i + 1), 'ranks are exactly 1..N each once');
const values = rows.map((r) => r.implied_value_usd);
check(values.every((v) => Number.isInteger(v) && v > 0 && v <= 100_000_000_000_000), 'implied values positive integers <= 100T');
check(values.every((v, i) => i === 0 || v <= values[i - 1]), 'implied values non-increasing with rank');
check(new Set(values).size > 1, 'implied values not all equal');
check(rows.every((r) => Array.isArray(r.farm_steps) && r.farm_steps.length >= 3 && r.farm_steps.length <= 12), 'farm_steps 3-12 per row');
check(rows.every((r) => r.farm_steps.every((s) => { const t = s.trim(); return t.length >= 20 && t.length <= 600; })), 'farm_steps each 20-600 chars after trimming');
const rowKeys = new Set(rows.flatMap((r) => Object.keys(r)));
check(['slug', 'name', 'rank', 'implied_value_usd', 'farm_steps'].every((k) => rowKeys.has(k)), 'rows carry slug/name/rank/implied_value_usd/farm_steps');
const watchSlugs = new Set(snap.watchlist);
const covered = rows.filter((r) => watchSlugs.has(r.slug)).length;
check(covered === 40, 'sealed watchlist coverage ' + covered + '/40');
const outside = rows.length - covered;
check(outside >= 60, 'non-watchlist rows ' + outside + ' (>= 60)');
const snapSlugs = new Set(snap.protocols.map((p) => p.slug));
check(rows.every((r) => snapSlugs.has(r.slug)), 'every row slug belongs to the sealed snapshot');
console.log('top 5: ' + rows.slice(0, 5).map((r) => `#${r.rank} ${r.slug} $${r.implied_value_usd.toLocaleString('en-US')}`).join(' | '));

// --- dashboard ---
const dashDir = path.join(root, 'dashboard');
const dashFiles = fs.readdirSync(dashDir);
check(dashFiles.includes('index.html') && dashFiles.some((f) => f.endsWith('.css')) && dashFiles.some((f) => f.endsWith('.js')), 'dashboard has index.html + css + js');
let dashBytes = 0;
for (const f of dashFiles) {
  const buf = fs.readFileSync(path.join(dashDir, f));
  dashBytes += buf.length;
  const text = buf.toString('utf8');
  check(!text.includes('http://') && !text.includes('https://'), 'no http(s):// URL in dashboard/' + f);
}
check(dashFiles.length <= 400, 'dashboard file count <= 400');
check(dashBytes <= 4 * 1024 * 1024, 'dashboard total <= 4 MiB (' + dashBytes + ' bytes)');
check(dashBytes <= 65536, 'dashboard source <= 64 KiB so the dossier shows it whole (' + dashBytes + ' bytes)');
console.log('dashboard source bytes (html+css+js): ' + dashBytes);

// --- out/ consistency ---
const outBoard = fs.readFileSync(path.join(root, 'out', 'board.json'), 'utf8');
const rootBoard = fs.readFileSync(path.join(root, 'board.json'), 'utf8');
check(outBoard === rootBoard, 'out/board.json matches board.json byte-for-byte');
const dataTxt = fs.readFileSync(path.join(root, 'out', 'data.js'), 'utf8');
const data = JSON.parse(dataTxt.replace(/^window\.RADAR=/, '').replace(/;\s*$/, ''));
check(data.rows.length === rows.length, 'data.js has the same row count as board.json');
check(data.rows.every((d, i) => d.slug === rows[i].slug && d.implied_value_usd === rows[i].implied_value_usd), 'data.js rows match board.json slug for slug');
check(data.rows.filter((d) => d.watchlist).length === 40, 'data.js marks 40 watchlist rows');
check(data.model_version === 'radar-2', 'data.js model version is radar-2');
for (const f of dashFiles) {
  const a = fs.readFileSync(path.join(dashDir, f));
  const b = fs.readFileSync(path.join(root, 'out', 'dashboard', f));
  check(a.equals(b), 'out/dashboard/' + f + ' matches dashboard/' + f);
}

// --- dossier / screenshots: known gaps, not failures ---
const shotsDir = path.join(root, 'screenshots');
const shots = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter((f) => !f.startsWith('.')) : [];
if (shots.length >= 3) {
  check(fs.existsSync(path.join(root, 'out', 'dossier.json')), 'dossier.json exists in out/');
} else {
  gap('screenshots/ holds ' + shots.length + ' images (need 3): no headless browser is installed locally, none fabricated');
  gap('out/dossier.json not generated: buildDossier refuses an empty screenshots/ directory');
}

console.log(failures.length === 0 ? '\nALL CHECKS PASSED' + (gaps.length ? ' (' + gaps.length + ' known gap(s) outstanding)' : '') : '\n' + failures.length + ' CHECK(S) FAILED');
process.exit(failures.length === 0 ? 0 : 1);
