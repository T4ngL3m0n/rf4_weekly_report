/**
 * Read-only web app over the records sheet.
 *
 * Deployed as "execute as me / anyone can access", so every non-underscore
 * global function in this project is callable by visitors via google.script.run.
 * Only doGet / include / getRegions / getWeeks / getRecords / getPageData are meant for them; admin entry
 * points in Main.gs / Scraper.gs (setup, poll, pruneOldWeeks, ...) are guarded by assertOwner_().
 */

function doGet() {
  const template = HtmlService.createTemplateFromFile('Index');
  // Inlined so the page does not need a getRegions round trip before it can load data.
  template.regions = CONFIG.REGIONS.slice();
  return template
    .evaluate()
    .setTitle('RF4 週榜紀錄')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Used by Index.html scriptlets to inline other HTML files. */
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// poll() drops this entry when it starts a new week and pruneOldWeeks when it deletes one,
// so it can live as long as CacheService allows.
const WEEKS_CACHE_SECONDS = 6 * 3600;
const ALL_REGIONS = 'ALL';

/** Regions available in the UI (configured order). */
function getRegions() {
  return CONFIG.REGIONS.slice();
}

/** Distinct week_start labels for a region, newest first (cached briefly: it scans the whole column). */
function getWeeks(region) {
  region = checkRegion_(region);
  const cache = CacheService.getScriptCache();
  const cacheKey = 'weeks_' + region;
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const sheet = getRegionSheet_(region, false);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const weeks = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  const result = Array.from(new Set(weeks.map((w) => String(w[0])).filter(Boolean)))
    .sort()
    .reverse();
  cache.put(cacheKey, JSON.stringify(result), WEEKS_CACHE_SECONDS);
  return result;
}

/**
 * Records of one region's week in a compact shape.
 * Dates are returned as epoch ms: google.script.run cannot return Date objects.
 */
function getRecords(week, region) {
  region = checkRegion_(region);
  week = checkWeek_(week);
  const hit = getCachedRecords_(week, [region])[region];
  if (hit) return hit;
  return readRecords_(week, region);
}

/** Read one region's week from its sheet and cache the result. */
function readRecords_(week, region) {
  const empty = { week: week, region: region, records: [], lastPoll: null };
  const sheet = getRegionSheet_(region, false);
  if (!sheet || sheet.getLastRow() < 2) return empty;

  // Rows are appended in time order, so a week's rows are contiguous.
  const first = firstRowAtOrAfterWeek_(sheet, week);
  const lastRow = sheet.getLastRow();
  if (first > lastRow) return empty;
  const weeks = sheet.getRange(first, 1, lastRow - first + 1, 1).getValues();
  let count = 0;
  while (count < weeks.length && String(weeks[count][0]) === week) count++;
  if (count === 0) return empty;

  const rows = sheet.getRange(first, 1, count, RECORD_COLUMNS.length).getValues();
  const payload = recordsPayload_(week, region, rows);
  putCachedRecords_(payload);
  return payload;
}

/**
 * Everything the page needs after a region change, in one round trip:
 * {weeks, week, results: {region: getRecords payload}, missing: [region]}.
 *
 * `week` is the week the page would like (kept if it exists, else the newest).
 * `need` lists the regions the page has no fresh copy of for that week; omit it to get all.
 * A single region is always answered in full. For ALL, only cached regions are returned
 * and the rest are listed in `missing`, for the page to fetch in parallel with getRecords
 * (reading 11 spreadsheets one after another here would be slower than that).
 */
function getPageData(region, week, need) {
  const all = region === ALL_REGIONS;
  const regions = all ? CONFIG.REGIONS.slice() : [checkRegion_(region)];
  // GL has been collected the longest, so its weeks cover every other region's.
  const weeks = getWeeks(all ? 'GL' : regions[0]);
  const result = { weeks: weeks, week: null, results: {}, missing: [] };
  if (weeks.length === 0) return result;

  const chosen = weeks.indexOf(week) !== -1 ? week : weeks[0];
  result.week = chosen;
  const wanted = chosen === week && Array.isArray(need)
    ? regions.filter((r) => need.indexOf(r) !== -1)
    : regions;
  if (wanted.length === 0) return result;

  result.results = getCachedRecords_(chosen, wanted);
  const misses = wanted.filter((r) => !result.results[r]);
  if (all) {
    result.missing = misses;
  } else {
    misses.forEach((r) => (result.results[r] = readRecords_(chosen, r)));
  }
  return result;
}

function checkWeek_(week) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(week))) throw new Error('Invalid week: ' + week);
  return String(week);
}

/** Default to GL (older clients send no region) and reject anything not configured. */
function checkRegion_(region) {
  const r = region == null || region === '' ? 'GL' : String(region);
  if (CONFIG.REGIONS.indexOf(r) === -1) throw new Error('Invalid region: ' + r);
  return r;
}

function rowsToRecords_(rows) {
  const ms = (v) => (v && typeof v.getTime === 'function' ? v.getTime() : null);
  return rows.map((r) => ({
    f: String(r[COL.fish]),
    w: Number(r[COL.weight_g]),
    l: String(r[COL.location]),
    b: String(r[COL.bait]),
    p: String(r[COL.player]),
    // Normalises rows stored before the date fix ("5.10.26").
    d: toIsoDate_(r[COL.catch_date]),
    fs: ms(r[COL.first_seen]),
    ls: ms(r[COL.last_seen]),
    r: Number(r[COL.best_rank]),
  }));
}

/**
 * Reject callers other than the script owner (e.g. anonymous web app visitors).
 * For a web app executing as the owner, anonymous visitors get an empty active user.
 */
function assertOwner_() {
  const active = Session.getActiveUser().getEmail();
  const owner = Session.getEffectiveUser().getEmail();
  if (!active || active !== owner) throw new Error('Not allowed');
}

/** True when `e` is the event object of one of this project's own triggers. */
function isOwnTriggerEvent_(e) {
  if (!e || !e.triggerUid) return false;
  return ScriptApp.getProjectTriggers().some((t) => t.getUniqueId() === String(e.triggerUid));
}
