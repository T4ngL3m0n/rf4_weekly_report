/**
 * Server-side cache of web app payloads, so a page load does not have to open
 * spreadsheets.
 *
 * - getRecords results are stored gzipped + base64 in CacheService, split into
 *   chunks because one cache value is capped at 100 KB.
 * - poll() writes the current week of every region it stored right after saving,
 *   from rows it already holds in memory, so visitors normally hit a warm cache.
 * - Older weeks no longer change, so they are cached on first read.
 */

// CacheService's maximum lifetime. poll() refreshes the current week every few minutes anyway.
const RECORDS_CACHE_SECONDS = 6 * 3600;
// One cache value holds at most 100 KB; keep a margin for the key and encoding.
const CACHE_CHUNK_CHARS = 90 * 1000;
// Bump when the payload shape changes so old entries are ignored instead of misread.
const RECORDS_CACHE_VERSION = 'v1';

function recordsCacheKey_(region, week) {
  return `rec_${RECORDS_CACHE_VERSION}_${region}_${week}`;
}

/** Store a JSON-serialisable value under `key`, gzipped and chunked. Errors are logged, not thrown. */
function putCachedJson_(key, value, seconds) {
  try {
    const blob = Utilities.gzip(Utilities.newBlob(JSON.stringify(value), 'application/json'));
    const text = Utilities.base64Encode(blob.getBytes());
    const entries = {};
    let n = 0;
    for (let i = 0; i < text.length; i += CACHE_CHUNK_CHARS) {
      entries[`${key}#${n++}`] = text.slice(i, i + CACHE_CHUNK_CHARS);
    }
    // Header written in the same putAll, so a reader never sees a count without its chunks.
    entries[key] = String(n);
    CacheService.getScriptCache().putAll(entries, seconds);
  } catch (err) {
    Logger.log('cache put %s failed: %s', key, err);
  }
}

/**
 * Read several chunked values at once. Returns {key: value} for complete hits only;
 * a key with a missing chunk (evicted) is treated as a miss.
 */
function getCachedJsonMany_(keys) {
  const out = {};
  if (keys.length === 0) return out;
  try {
    const cache = CacheService.getScriptCache();
    const heads = cache.getAll(keys);
    const chunkKeys = [];
    keys.forEach((key) => {
      const n = Number(heads[key]);
      for (let i = 0; i < n; i++) chunkKeys.push(`${key}#${i}`);
    });
    const chunks = chunkKeys.length > 0 ? cache.getAll(chunkKeys) : {};
    keys.forEach((key) => {
      const n = Number(heads[key]);
      if (!(n > 0)) return;
      const parts = [];
      for (let i = 0; i < n; i++) {
        const part = chunks[`${key}#${i}`];
        if (part == null) return;
        parts.push(part);
      }
      const bytes = Utilities.base64Decode(parts.join(''));
      const json = Utilities.ungzip(Utilities.newBlob(bytes, 'application/x-gzip')).getDataAsString();
      out[key] = JSON.parse(json);
    });
  } catch (err) {
    Logger.log('cache get failed: %s', err);
  }
  return out;
}

/** Same shape as getRecords(): {week, region, records, lastPoll}. */
function recordsPayload_(week, region, rows) {
  const records = rowsToRecords_(rows);
  const lastPoll = records.reduce((m, r) => Math.max(m, r.ls || 0), 0) || null;
  return { week: week, region: region, records: records, lastPoll: lastPoll };
}

function putCachedRecords_(payload) {
  putCachedJson_(recordsCacheKey_(payload.region, payload.week), payload, RECORDS_CACHE_SECONDS);
}

/** Cached payloads for `regions` of one week: {region: payload} for hits only. */
function getCachedRecords_(week, regions) {
  const keys = regions.map((r) => recordsCacheKey_(r, week));
  const hits = getCachedJsonMany_(keys);
  const out = {};
  regions.forEach((r, i) => {
    if (hits[keys[i]]) out[r] = hits[keys[i]];
  });
  return out;
}
