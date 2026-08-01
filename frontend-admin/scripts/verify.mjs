#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failures.push(name);
    failed++;
  }
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'assertion failed');
}

function read(relPath) {
  return readFileSync(resolve(ROOT, relPath), 'utf-8');
}

function run(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf-8', stdio: 'pipe' });
}

// ─── Phase 1: Type Check & Build ────────────────────────────────────
console.log('\n📦 Phase 1: Type check & build');

console.log('\n  Running vue-tsc --noEmit ...');
try {
  run('npm run compile');
  console.log('  ✅ Type check passed');
  passed++;
} catch (e) {
  console.log('  ❌ Type check failed');
  console.log(e.stdout || e.message);
  failures.push('Type check');
  failed++;
  process.exit(1);
}

console.log('\n  Running wxt build ...');
try {
  run('npm run build');
  console.log('  ✅ Production build passed');
  passed++;
} catch (e) {
  console.log('  ❌ Build failed');
  console.log(e.stdout || e.message);
  failures.push('Production build');
  failed++;
  process.exit(1);
}

// ─── Phase 2: Source Code Invariants ────────────────────────────────
console.log('\n🔍 Phase 2: Source code invariant checks');

const contentSrc = read('entrypoints/content.ts');
const backgroundSrc = read('entrypoints/background.ts');
const popupSrc = read('entrypoints/popup/App.vue');
const constantsSrc = read('utils/constants.ts');

// ── Scenario A: Popup reopen — stale highlight cleanup ──────────────
console.log('\n  Scenario A: Popup reopen & stale highlight cleanup');

check('pruneStaleHighlights function defined', () => {
  assert(/function pruneStaleHighlights/.test(contentSrc), 'pruneStaleHighlights not found');
});

check('pruneStaleHighlights validates textContent contains TARGET_TEXT', () => {
  assert(
    /elementContainsTarget\(el\)/.test(contentSrc) &&
    /function elementContainsTarget/.test(contentSrc),
    'elementContainsTarget not used in pruning logic'
  );
});

check('pruneStaleHighlights called at start of runScan', () => {
  const scanFn = contentSrc.match(/function runScan[\s\S]*?try \{[\s\S]*?pruneStaleHighlights/);
  assert(scanFn, 'pruneStaleHighlights not called in runScan before search');
});

check('GET_STATUS handler calls pruneStaleHighlights before responding', () => {
  assert(
    /MESSAGE_TYPES\.GET_STATUS[\s\S]{0,200}pruneStaleHighlights/.test(contentSrc),
    'GET_STATUS does not prune stale highlights'
  );
});

check('popup onMounted reads stored tab status before querying content script', () => {
  const onMountedBlock = popupSrc.match(/onMounted\(async \(\) => \{[\s\S]*?^\}\);/m);
  assert(onMountedBlock, 'onMounted block not found');
  const block = onMountedBlock[0];
  const storedIdx = block.indexOf('readStoredTabStatus');
  const checkStatusIdx = block.indexOf('checkStatus(');
  assert(storedIdx > 0, 'readStoredTabStatus not called in onMounted');
  assert(checkStatusIdx > 0, 'checkStatus not called in onMounted');
  assert(storedIdx < checkStatusIdx, 'readStoredTabStatus must be called before checkStatus');
});

check('removeHighlightFromElement cleans dataset and label', () => {
  assert(
    /delete el\.dataset\.monitor3024/.test(contentSrc) &&
    /data-monitor3024-label/.test(contentSrc),
    'highlight removal incomplete'
  );
});

// ── Scenario B: Tab switch — per-tab state isolation ────────────────
console.log('\n  Scenario B: Tab switch & per-tab state isolation');

check('STORAGE_KEYS.tabStatus generates per-tab keys', () => {
  assert(/tabStatus\(tabId/.test(constantsSrc), 'tabStatus key generator missing');
});

check('content script writes to tab-scoped storage key', () => {
  assert(/getTabStorageKey\(\)/.test(contentSrc), 'content does not use tab storage key');
});

check('background stores status per tab via enqueueTabOp', () => {
  assert(
    /enqueueTabOp\(tabId/.test(backgroundSrc) &&
    /STORAGE_KEYS\.tabStatus\(tabId\)/.test(backgroundSrc),
    'background does not store per-tab status'
  );
});

check('background has serialized per-tab operation queue', () => {
  assert(
    /tabOpQueues/.test(backgroundSrc) &&
    /Map<number,\s*Promise<void>>/.test(backgroundSrc),
    'per-tab serialized queue missing'
  );
});

check('content script has serialized state write chain', () => {
  assert(
    /stateWriteChain/.test(contentSrc) &&
    /enqueueStateWrite/.test(contentSrc),
    'content state write chain missing'
  );
});

check('popup handleTabSwitch reads stored status instantly', () => {
  assert(
    /handleTabSwitch[\s\S]{0,500}readStoredTabStatus/.test(popupSrc),
    'handleTabSwitch does not read stored status'
  );
});

check('popup filters STATUS_CHANGED by tabId', () => {
  assert(
    /message\.tabId !== currentTabId/.test(popupSrc) ||
    /msg\.tabId !== currentTabId/.test(popupSrc),
    'popup does not filter messages by tabId'
  );
});

check('background cleans tab storage on removal and navigation', () => {
  assert(
    /tabs\.onRemoved/.test(backgroundSrc) &&
    /tabs\.onUpdated/.test(backgroundSrc) &&
    /cleanupTab/.test(backgroundSrc),
    'tab cleanup listeners missing'
  );
});

check('STATUS_CHANGED broadcast includes tabId', () => {
  assert(
    /STATUS_CHANGED[\s\S]{0,200}tabId/.test(backgroundSrc),
    'broadcast missing tabId'
  );
});

// ── Scenario C: Countdown end — scan restart & race prevention ──────
console.log('\n  Scenario C: Countdown end & scan race prevention');

check('TRIGGER_SCAN calls runScan with force:true', () => {
  assert(
    /TRIGGER_SCAN[\s\S]{0,200}force:\s*true/.test(contentSrc),
    'TRIGGER_SCAN does not force scan'
  );
});

check('force flag bypasses MIN_SCAN_INTERVAL_MS throttle', () => {
  assert(
    /if \(!force\)[\s\S]{0,100}MIN_SCAN_INTERVAL_MS/.test(contentSrc),
    'force flag does not bypass throttle'
  );
});

check('popup uses scanToken to prevent stale scan responses', () => {
  assert(/scanToken/.test(popupSrc), 'scanToken race guard missing');
});

check('doAutoScan restarts countdown if not found', () => {
  assert(
    /doAutoScan[\s\S]{0,500}if \(!found\)[\s\S]{0,50}startCountdown/.test(popupSrc),
    'countdown does not restart after unsuccessful auto-scan'
  );
});

check('tick calls doAutoScan when countdown reaches zero', () => {
  assert(
    /countdown\.value === 0|countdown\.value = 0[\s\S]{0,100}doAutoScan/.test(popupSrc),
    'countdown zero does not trigger auto-scan'
  );
});

check('isAutoScanning prevents re-entrant auto scans', () => {
  assert(/isAutoScanning/.test(popupSrc), 'isAutoScanning guard missing');
});

check('debouncedScan reschedules instead of dropping (trailing edge)', () => {
  assert(
    /Math\.max\(wait/.test(contentSrc) &&
    /MIN_DEBOUNCED_SCAN_INTERVAL_MS - elapsed/.test(contentSrc),
    'debounce drops requests instead of rescheduling'
  );
});

check('isScanning/pendingScan prevents concurrent scans', () => {
  assert(/isScanning/.test(contentSrc) && /pendingScan/.test(contentSrc), 'scan concurrency guard missing');
});

// ── Scenario D: Message protocol consistency ────────────────────────
console.log('\n  Scenario D: Message protocol consistency');

check('GET_TAB_ID and SET_TAB_ID defined in MESSAGE_TYPES', () => {
  assert(
    /GET_TAB_ID/.test(constantsSrc) && /SET_TAB_ID/.test(constantsSrc),
    'GET_TAB_ID/SET_TAB_ID not in MESSAGE_TYPES'
  );
});

check('content script uses MESSAGE_TYPES.GET_TAB_ID not hardcoded string', () => {
  assert(
    /MESSAGE_TYPES\.GET_TAB_ID/.test(contentSrc),
    'GET_TAB_ID hardcoded in content'
  );
  assert(
    !/type:\s*['"]GET_TAB_ID['"]/.test(contentSrc),
    'hardcoded GET_TAB_ID string found in content'
  );
});

check('content script uses MESSAGE_TYPES.SET_TAB_ID not hardcoded string', () => {
  assert(
    /MESSAGE_TYPES\.SET_TAB_ID/.test(contentSrc),
    'SET_TAB_ID not referenced via constant'
  );
  assert(
    !/['"]SET_TAB_ID['"]/.test(contentSrc),
    'hardcoded SET_TAB_ID string found in content'
  );
});

check('background uses MESSAGE_TYPES constants for all message types', () => {
  assert(
    /MESSAGE_TYPES\.GET_TAB_ID/.test(backgroundSrc) &&
    /MESSAGE_TYPES\.STATUS_UPDATE/.test(backgroundSrc) &&
    /MESSAGE_TYPES\.STATUS_CHANGED/.test(backgroundSrc) &&
    /MESSAGE_TYPES\.GET_TAB_STATUS/.test(backgroundSrc),
    'background has hardcoded message type strings'
  );
});

check('popup uses MESSAGE_TYPES constants for all message types', () => {
  assert(
    /MESSAGE_TYPES\.TRIGGER_SCAN/.test(popupSrc) &&
    /MESSAGE_TYPES\.GET_STATUS/.test(popupSrc) &&
    /MESSAGE_TYPES\.STATUS_CHANGED/.test(popupSrc),
    'popup has hardcoded message type strings'
  );
});

check('no hardcoded status string literals outside constants.ts', () => {
  const patterns = [
    /['"]STATUS_UPDATE['"]/,
    /['"]STATUS_CHANGED['"]/,
    /['"]TRIGGER_SCAN['"]/,
    /['"]GET_STATUS['"]/,
    /['"]GET_TAB_STATUS['"]/,
  ];
  for (const p of patterns) {
    assert(!p.test(contentSrc), `hardcoded ${p} in content.ts`);
    assert(!p.test(backgroundSrc), `hardcoded ${p} in background.ts`);
    assert(!p.test(popupSrc), `hardcoded ${p} in App.vue`);
  }
});

// ── Scenario E: SPA navigation detection ────────────────────────────
console.log('\n  Scenario E: SPA navigation & dynamic DOM');

check('history.pushState hooked for SPA detection', () => {
  assert(/hookHistoryMethod\('pushState'\)/.test(contentSrc), 'pushState not hooked');
});

check('history.replaceState hooked for SPA detection', () => {
  assert(/hookHistoryMethod\('replaceState'\)/.test(contentSrc), 'replaceState not hooked');
});

check('popstate listener registered', () => {
  assert(/addEventListener\('popstate'/.test(contentSrc), 'popstate not listened');
});

check('SPA navigation clears highlights and resets status', () => {
  assert(
    /onUrlChange[\s\S]{0,500}clearAllHighlights/.test(contentSrc) &&
    /onUrlChange[\s\S]{0,500}updateStatus\(false\)/.test(contentSrc),
    'SPA nav does not reset state'
  );
});

check('SPA navigation forces re-scan after delay', () => {
  assert(
    /onUrlChange[\s\S]{0,800}runScan\(\{ force: true \}\)/.test(contentSrc),
    'SPA nav does not force re-scan'
  );
});

// ─── Summary ────────────────────────────────────────────────────────
console.log('\n' + '═'.repeat(60));
console.log(`📊 Results: ${passed} passed, ${failed} failed`);

if (failed > 0) {
  console.log('\n❌ Failures:');
  failures.forEach((f) => console.log(`   - ${f}`));
  process.exit(1);
} else {
  console.log('\n✅ All regression checks passed!');
  console.log('\n📋 Manual verification checklist (load .output/chrome-mv3 in Chrome):');
  console.log('   1. Popup reopen: open popup → see status → close → reopen → status restored from storage');
  console.log('   2. Tab switch: tab A finds target → switch to tab B (no target) → switch back → tab A still "已锁定"');
  console.log('   3. Countdown end: wait 30s on a page without target → auto-scan triggers → countdown restarts if not found');
  console.log('   4. Dynamic text: replace "查看3024结果" with other text → highlight clears → restore → re-highlights');
  console.log('   5. SPA nav: click page A/B buttons on test.html → highlights clear/restore correctly');
  process.exit(0);
}
