/**
 * Entry points (setup / poll) and sheet storage.
 *
 * records sheet: one row per distinct record ever seen on a region's weekly board.
 *                GL lives in this spreadsheet; other regions each have their own
 *                spreadsheet (see getRegionSheet_).
 * runs sheet:    one row per poll (all regions), for spotting gaps and failures.
 */

const RECORD_COLUMNS = [
  'week_start', 'fish', 'weight_g', 'location', 'bait', 'player',
  'catch_date', 'first_seen', 'last_seen', 'best_rank', 'key',
];
const COL = RECORD_COLUMNS.reduce((acc, name, i) => {
  acc[name] = i;
  return acc;
}, {});
// Columns stored as plain text so values like "353572565" or "2026-09-28" are not coerced.
const TEXT_COLUMNS = ['week_start', 'fish', 'location', 'bait', 'player', 'catch_date', 'key'];
const DATETIME_COLUMNS = ['first_seen', 'last_seen'];

const RUN_COLUMNS = [
  'run_at', 'status', 'week_start', 'parsed', 'added', 'updated', 'stale', 'duration_ms', 'message',
  'regions_ok', 'fetch_rounds', 'detail',
];

// Rows scanned per read when searching the week column from the bottom.
const SCAN_CHUNK_ROWS = 5000;

const ALLOWED_INTERVALS = [1, 5, 10, 15, 30];
// Time-based triggers owned by setup(); removeTriggers() deletes exactly these.
const MANAGED_TRIGGERS = ['poll', 'pruneOldWeeks'];
const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * Run once manually (and again after changing POLL_INTERVAL_MINUTES).
 * Creates sheets, sets the spreadsheet timezone and (re)creates the poll trigger.
 */
function setup() {
  assertOwner_();
  if (ALLOWED_INTERVALS.indexOf(CONFIG.POLL_INTERVAL_MINUTES) === -1) {
    throw new Error('POLL_INTERVAL_MINUTES must be one of ' + ALLOWED_INTERVALS.join(', '));
  }
  if (!(CONFIG.RETENTION_WEEKS >= 2)) throw new Error('RETENTION_WEEKS must be at least 2');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
  getRunsSheet_();
  CONFIG.REGIONS.forEach((region) => {
    const sheet = getRegionSheet_(region, true);
    Logger.log('%s -> %s', region, sheet.getParent().getUrl());
  });

  deleteManagedTriggers_();
  ScriptApp.newTrigger('poll').timeBased().everyMinutes(CONFIG.POLL_INTERVAL_MINUTES).create();
  ScriptApp.newTrigger('pruneOldWeeks').timeBased().everyDays(1).atHour(CONFIG.PRUNE_HOUR).create();
  Logger.log(
    'Triggers created: poll every %s minutes, pruneOldWeeks daily at %s:00 (keep %s weeks)',
    CONFIG.POLL_INTERVAL_MINUTES, CONFIG.PRUNE_HOUR, CONFIG.RETENTION_WEEKS
  );
}

/** Stop automatic polling and pruning. */
function removeTriggers() {
  assertOwner_();
  deleteManagedTriggers_();
}

function deleteManagedTriggers_() {
  ScriptApp.getProjectTriggers()
    .filter((t) => MANAGED_TRIGGERS.indexOf(t.getHandlerFunction()) !== -1)
    .forEach((t) => ScriptApp.deleteTrigger(t));
}

/**
 * Delete records older than CONFIG.RETENTION_WEEKS weeks from every region, and runs
 * rows older than the same span. Callable by this project's trigger or by the owner.
 */
function pruneOldWeeks(e) {
  if (!isOwnTriggerEvent_(e)) assertOwner_();
  if (!(CONFIG.RETENTION_WEEKS >= 2)) throw new Error('RETENTION_WEEKS must be at least 2');
  const lock = LockService.getScriptLock();
  // Wait out a running poll instead of skipping: this only runs once a day.
  if (!lock.tryLock(60 * 1000)) {
    Logger.log('Poll still running; prune skipped');
    return;
  }
  try {
    const now = new Date();
    const minWeek = oldestKeptWeek_(now);
    const cache = CacheService.getScriptCache();
    CONFIG.REGIONS.forEach((region) => {
      const sheet = getRegionSheet_(region, false);
      if (!sheet) return;
      const n = deleteRowsBeforeWeek_(sheet, minWeek);
      if (n > 0) cache.remove('weeks_' + region);
      Logger.log('%s: deleted %s rows before %s', region, n, minWeek);
    });
    const runs = pruneRuns_(new Date(now.getTime() - CONFIG.RETENTION_WEEKS * WEEK_MS));
    Logger.log('runs: deleted %s rows', runs);
  } finally {
    lock.releaseLock();
  }
}

/** Oldest week_start label kept: the current week plus RETENTION_WEEKS - 1 before it. */
function oldestKeptWeek_(now) {
  return weekStartLabel_(new Date(now.getTime() - (CONFIG.RETENTION_WEEKS - 1) * WEEK_MS));
}

/**
 * Delete every data row with week_start < minWeek and return how many were removed.
 * Rows are appended in time order, so they all sit at the top; the bottom-up scan
 * reads only the kept weeks.
 */
function deleteRowsBeforeWeek_(sheet, minWeek) {
  const lastRow = sheet.getLastRow();
  const keepFrom = firstRowAtOrAfterWeek_(sheet, minWeek);
  const n = keepFrom - 2;
  if (n <= 0) return 0;
  if (keepFrom > lastRow) {
    // Sheets refuses to delete every non-frozen row; clearing leaves the same empty sheet.
    sheet.getRange(2, 1, n, sheet.getLastColumn()).clearContent();
  } else {
    sheet.deleteRows(2, n);
  }
  return n;
}

/** Delete leading runs rows logged before `cutoff`; returns how many were removed. */
function pruneRuns_(cutoff) {
  const sheet = getRunsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const values = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  let n = 0;
  const isOld = (v) => v && typeof v.getTime === 'function' && v.getTime() < cutoff.getTime();
  while (n < values.length && isOld(values[n][0])) n++;
  // Always keep the latest run so the sheet never ends up header-only.
  n = Math.min(n, values.length - 1);
  if (n > 0) sheet.deleteRows(2, n);
  return n;
}

/**
 * Fetch every configured region and merge each into its records sheet.
 * A failing region does not stop the others; the run is logged as "partial".
 * Callable by this project's trigger or by the owner from the editor only.
 */
function poll(e) {
  if (!isOwnTriggerEvent_(e)) assertOwner_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) {
    Logger.log('Previous poll still running; skipped');
    return;
  }
  const started = Date.now();
  const now = new Date();
  const week = weekStartLabel_(now);
  let summary;
  try {
    const fetched = fetchRegions_(CONFIG.REGIONS);
    const results = CONFIG.REGIONS.map((region) =>
      storeRegion_(region, fetched.pages[region], now, (fetched.statuses || {})[region])
    );
    summary = summarizeRun_(results);
    summary.rounds = fetched.rounds;
    // Without this, a quota error or timeout on every round shows up only as "fetch failed".
    if (fetched.failed.length > 0 && fetched.lastError) {
      summary.message = `fetch error: ${fetched.lastError}; ${summary.message}`.slice(0, 500);
    }
  } catch (err) {
    logRun_([now, 'error', week, '', '', '', '', Date.now() - started, String(err).slice(0, 500), 0, '', '']);
    // Rethrow so the execution is marked failed and Google's trigger failure email fires.
    throw err;
  } finally {
    lock.releaseLock();
  }

  const t = summary.totals;
  logRun_([
    now, summary.status, week, t.parsed, t.added, t.updated, t.stale, Date.now() - started,
    summary.message, summary.okCount, summary.rounds, summary.detail,
  ]);
  Logger.log('poll %s: %s', summary.status, summary.detail);
  if (summary.status === 'error') throw new Error('All regions failed: ' + summary.message);
}

/**
 * Parse and store one region's page. Never throws; failures are returned as {region, error}.
 * `status` is the last response code seen for a region that never got a records page.
 */
function storeRegion_(region, html, now, status) {
  if (!html) return { region: region, error: fetchFailure_(status) };
  try {
    const parsed = parseRecords_(html);
    if (parsed.length === 0) throw new Error('parsed 0 records; page layout may have changed');
    const out = {};
    const stats = storeRecords_(getRegionSheet_(region, true), parsed, now, out);
    refreshReadCache_(region, out.week, out.weekRows);
    return { region: region, parsed: parsed.length, added: stats.added, updated: stats.updated, stale: stats.stale };
  } catch (err) {
    Logger.log('%s failed: %s', region, err && err.stack ? err.stack : err);
    return { region: region, error: String(err) };
  }
}

/** "fetch failed (HTTP 503)"; a 200 without records is the anti-bot challenge page. */
function fetchFailure_(status) {
  if (!status) return 'fetch failed';
  return `fetch failed (${status === 200 ? 'challenge page' : 'HTTP ' + status})`;
}

/**
 * Pure: fold per-region results into run totals, status and a compact detail string
 * such as "GL+3 RU+0 ID!fetch failed".
 */
function summarizeRun_(results) {
  const totals = { parsed: 0, added: 0, updated: 0, stale: 0 };
  const failed = results.filter((r) => r.error);
  results
    .filter((r) => !r.error)
    .forEach((r) => ['parsed', 'added', 'updated', 'stale'].forEach((k) => (totals[k] += r[k])));
  const okCount = results.length - failed.length;
  return {
    status: failed.length === 0 ? 'ok' : okCount === 0 ? 'error' : 'partial',
    totals: totals,
    okCount: okCount,
    message: failed.map((r) => `${r.region}: ${r.error}`).join('; ').slice(0, 500),
    detail: results.map((r) => (r.error ? `${r.region}!${r.error}` : `${r.region}+${r.added}`)).join(' ').slice(0, 500),
  };
}

/**
 * After a region is stored: cache its current week for the web app from rows already
 * in memory, and drop the cached week list when this week is not in it yet.
 * Cache trouble must never fail a poll, so errors are only logged.
 */
function refreshReadCache_(region, week, weekRows) {
  try {
    putCachedRecords_(recordsPayload_(week, region, weekRows));
    const cache = CacheService.getScriptCache();
    const weeks = cache.get('weeks_' + region);
    if (weeks && JSON.parse(weeks).indexOf(week) === -1) cache.remove('weeks_' + region);
  } catch (err) {
    Logger.log('%s: read cache refresh failed: %s', region, err);
  }
}

/**
 * Merge parsed records into the sheet. Only the current and previous week are
 * read back, so cost stays flat as history grows (rows are appended in time order).
 * If `out` is given, out.week and out.weekRows receive the current week's rows as
 * now stored (sheet order), for the read cache.
 */
function storeRecords_(sheet, parsed, now, out) {
  const week = weekStartLabel_(now);
  const prevWeek = weekStartLabel_(new Date(now.getTime() - 7 * 24 * 3600 * 1000));

  const startRow = firstRowAtOrAfterWeek_(sheet, prevWeek);
  const block =
    startRow <= sheet.getLastRow()
      ? sheet.getRange(startRow, 1, sheet.getLastRow() - startRow + 1, RECORD_COLUMNS.length).getValues()
      : [];

  const result = mergeRecords_(block, parsed, now, week, prevWeek);

  // `updated` can also count a key repeated within the same page, so it may be
  // non-zero while the sheet had nothing to read back.
  if (block.length > 0 && result.stats.updated > 0) {
    const values = block.map((r) => [r[COL.last_seen], r[COL.best_rank]]);
    sheet.getRange(startRow, COL.last_seen + 1, values.length, 2).setValues(values);
  }
  if (result.newRows.length > 0) {
    const firstRow = sheet.getLastRow() + 1;
    const n = result.newRows.length;
    // Formats are set per append: rows added past the sheet's initial size
    // do not reliably inherit column formats.
    TEXT_COLUMNS.forEach((c) => sheet.getRange(firstRow, COL[c] + 1, n, 1).setNumberFormat('@'));
    DATETIME_COLUMNS.forEach((c) =>
      sheet.getRange(firstRow, COL[c] + 1, n, 1).setNumberFormat('yyyy-mm-dd hh:mm')
    );
    sheet.getRange(firstRow, 1, n, RECORD_COLUMNS.length).setValues(result.newRows);
  }
  if (out) {
    out.week = week;
    out.weekRows = block.filter((r) => String(r[COL.week_start]) === week).concat(result.newRows);
  }
  return result.stats;
}

/**
 * First data row from which every row has week_start >= minWeek, or lastRow + 1
 * if there is none. Rows are appended in time order, so the week column is
 * scanned from the bottom in chunks and stops at the first older week; the cost
 * depends on recent rows only, not on total history.
 */
function firstRowAtOrAfterWeek_(sheet, minWeek) {
  const lastRow = sheet.getLastRow();
  let first = lastRow + 1;
  let end = lastRow;
  while (end >= 2) {
    const start = Math.max(2, end - SCAN_CHUNK_ROWS + 1);
    const values = sheet.getRange(start, 1, end - start + 1, 1).getValues();
    for (let i = values.length - 1; i >= 0; i--) {
      if (String(values[i][0]) < minWeek) return first;
      first = start + i;
    }
    end = start - 1;
  }
  return first;
}

/**
 * Pure merge logic (no Sheets calls, unit-tested).
 * Mutates `block` rows in place for last_seen / best_rank updates.
 * Records whose key already exists in the previous week are treated as stale
 * data served right after the weekly reset and skipped.
 */
function mergeRecords_(block, parsed, now, week, prevWeek) {
  const current = {};
  const previous = new Set();
  block.forEach((row) => {
    const w = String(row[COL.week_start]);
    const key = storedRowKey_(row);
    if (w === week) current[key] = row;
    else if (w === prevWeek) previous.add(key);
  });

  const newRows = [];
  const stats = { added: 0, updated: 0, stale: 0 };
  parsed.forEach((r) => {
    const key = recordKey_(r);
    const existing = current[key];
    if (existing) {
      existing[COL.last_seen] = now;
      existing[COL.best_rank] = Math.min(Number(existing[COL.best_rank]) || r.rank, r.rank);
      stats.updated++;
    } else if (previous.has(key)) {
      stats.stale++;
    } else {
      const row = [week, r.fish, r.weight_g, r.location, r.bait, r.player, r.date, now, now, r.rank, key];
      current[key] = row;
      newRows.push(row);
      stats.added++;
    }
  });
  return { newRows: newRows, stats: stats };
}

/**
 * Key of a stored row, recomputed from its fields rather than read from the key
 * column: rows saved before the date fix hold catch_date as "5.10.26" instead of
 * "2026-10-05", and must still match the same record parsed now.
 */
function storedRowKey_(row) {
  return recordKey_({
    fish: row[COL.fish],
    weight_g: row[COL.weight_g],
    location: row[COL.location],
    bait: row[COL.bait],
    player: row[COL.player],
    date: toIsoDate_(row[COL.catch_date]),
  });
}

function recordKey_(r) {
  return [r.fish, r.weight_g, r.location, r.bait, r.player, r.date].join('|');
}

/**
 * Label of the weekly board period containing `date`, as the local (GMT+8)
 * calendar date of its reset, e.g. "2026-09-28" for Mon 2026-09-28 03:00 onwards.
 */
function weekStartLabel_(date) {
  const offsetMs = CONFIG.RESET_UTC_OFFSET_HOURS * 3600 * 1000;
  // Shift so that UTC getters read local wall-clock time, then move the
  // reset hour back to midnight so a plain calendar-day calculation works.
  const shifted = new Date(date.getTime() + offsetMs - CONFIG.RESET_HOUR * 3600 * 1000);
  const daysSinceReset = (shifted.getUTCDay() - CONFIG.RESET_WEEKDAY + 7) % 7;
  const start = new Date(shifted.getTime() - daysSinceReset * 24 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}`;
}

/**
 * The records sheet for a region. GL uses this spreadsheet; other regions use a
 * spreadsheet whose id is kept in script properties as "ss_<REGION>".
 * With create=false (web app visitors) a missing region returns null.
 */
function getRegionSheet_(region, create) {
  if (region === 'GL') return getRecordsSheet_(SpreadsheetApp.getActiveSpreadsheet());
  const props = PropertiesService.getScriptProperties();
  const propKey = 'ss_' + region;
  const id = props.getProperty(propKey);
  if (id) return getRecordsSheet_(SpreadsheetApp.openById(id));
  if (!create) return null;

  const ss = SpreadsheetApp.create(`${CONFIG.REGION_SPREADSHEET_PREFIX} ${region}`);
  ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
  // Reuse the default first tab instead of leaving an empty "Sheet1" behind.
  ss.getSheets()[0].setName(CONFIG.SHEETS.RECORDS);
  props.setProperty(propKey, ss.getId());
  Logger.log('Created spreadsheet for %s: %s', region, ss.getUrl());
  return initRecordsSheet_(ss.getSheets()[0]);
}

function getRecordsSheet_(ss) {
  const sheet = ss.getSheetByName(CONFIG.SHEETS.RECORDS);
  return sheet && sheet.getLastRow() > 0 ? sheet : initRecordsSheet_(sheet || ss.insertSheet(CONFIG.SHEETS.RECORDS));
}

function initRecordsSheet_(sheet) {
  writeHeader_(sheet, RECORD_COLUMNS);
  sheet.hideColumns(COL.key + 1);
  return sheet;
}

function getRunsSheet_() {
  return getOrCreateSheet_(CONFIG.SHEETS.RUNS, RUN_COLUMNS, () => {});
}

function writeHeader_(sheet, header) {
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  sheet.setFrozenRows(1);
}

function getOrCreateSheet_(name, header, init) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (sheet) return sheet;
  sheet = ss.insertSheet(name);
  writeHeader_(sheet, header);
  init(sheet);
  return sheet;
}

function logRun_(row) {
  const sheet = getRunsSheet_();
  // The runs sheet predates the multi-region columns; extend its header once.
  if (sheet.getLastColumn() < RUN_COLUMNS.length) writeHeader_(sheet, RUN_COLUMNS);
  const r = sheet.getLastRow() + 1;
  sheet.getRange(r, 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
  sheet.getRange(r, 3).setNumberFormat('@');
  sheet.getRange(r, 1, 1, row.length).setValues([row]);
}
