// Loads the Apps Script sources into a Node VM context so pure functions can be unit-tested.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_DIR = path.join(__dirname, '..', 'apps_script');
const FILES = ['Config.gs', 'Scraper.gs', 'Main.gs', 'WebApp.gs', 'ReadCache.gs'];

function loadGs(globals = {}) {
  const ctx = { Logger: { log: () => {} }, ...globals };
  vm.createContext(ctx);
  const src = FILES.map((f) => fs.readFileSync(path.join(SRC_DIR, f), 'utf8')).join('\n');
  // Top-level const/function declarations are not exposed on the context object; export them explicitly.
  const exported = [
    'CONFIG', 'COL', 'RECORD_COLUMNS', 'parseRecords_', 'toGrams_', 'toIsoDate_', 'decodeHtml_',
    'jhash_', 'fixedEncodeURIComponent_', 'mergeRecords_', 'recordKey_', 'weekStartLabel_', 'storeRecords_',
    'getWeeks', 'getRecords', 'rowsToRecords_', 'poll', 'setup', 'removeTriggers', 'testFetch',
    'testFetchAll', 'solveChallenge_', 'buildRequest_', 'recordsUrl_', 'fetchRegions_',
    'firstRowAtOrAfterWeek_', 'getRegionSheet_', 'summarizeRun_', 'storeRegion_', 'getRegions', 'RUN_COLUMNS', 'storedRowKey_',
    'pruneOldWeeks', 'oldestKeptWeek_', 'deleteRowsBeforeWeek_', 'pruneRuns_', 'fetchFailure_',
    'getPageData', 'refreshReadCache_', 'getCachedRecords_', 'putCachedJson_', 'getCachedJsonMany_', 'recordsCacheKey_', 'CACHE_CHUNK_CHARS',
  ];
  vm.runInContext(src + '\n' + exported.map((n) => `this.${n} = ${n};`).join('\n'), ctx);
  return ctx;
}

const CLIENT_EXPORTS = [
  'fmtTime', 'fmtWeight', 'fmtDuration', 'parseLocalInput', 'splitBaits', 'exact', 'matchText',
  'filterRecords', 'sortRecords', 'summarizeByBait', 'summarizeByFish', 'esc', 'isOnBoardAt',
  'fishName', 'trophyLevel', 'matchFish', 'mapIndex', 'compareMaps', 'MAP_ORDER', 'mapName', 'fishInfo',
  'foldGlobalDuplicates', 'trophyTable', 'fmtThreshold',
];

function scriptBody(file) {
  return fs.readFileSync(path.join(SRC_DIR, file), 'utf8').replace(/^\s*<script>/, '').replace(/<\/script>\s*$/, '');
}

/**
 * Loads Client.html (pure browser helpers). By default FishData.html and MapData.html are
 * loaded first, as on the page; pass fishInfo / mapInfo to use fixed tables instead, or null for none.
 */
function loadClient({ fishInfo, mapInfo } = {}) {
  let js = scriptBody('Client.html');
  if (mapInfo === undefined) js = scriptBody('MapData.html') + '\n' + js;
  else if (mapInfo !== null) js = `const MAP_INFO = ${JSON.stringify(mapInfo)};\n` + js;
  if (fishInfo === undefined) js = scriptBody('FishData.html') + '\n' + js;
  else if (fishInfo !== null) js = `const FISH_INFO = ${JSON.stringify(fishInfo)};\n` + js;
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(js + '\n' + CLIENT_EXPORTS.map((n) => `this.${n} = ${n};`).join('\n'), ctx);
  return ctx;
}

module.exports = { loadGs, loadClient, scriptBody };
