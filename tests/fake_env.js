// In-memory stand-ins for the Apps Script services used by the storage and web app code.
// 1-based rows/cols like the real API; empty ranges throw like the real API.

function fakeSheet(name = 'records', parent = null) {
  const data = [];
  const sheet = {
    data,
    reads: 0,
    getName: () => name,
    getParent: () => parent,
    getLastRow: () => data.length,
    getLastColumn: () => data.reduce((m, r) => Math.max(m, r.length), 0),
    getRange: (r, c, nr = 1, nc = 1) => {
      if (nr < 1 || nc < 1) throw new Error('The number of rows in the range must be at least 1.');
      return rangeObj(r, c, nr, nc);
    },
    setFrozenRows: () => {},
    hideColumns: () => {},
    deleteRows: (start, n) => {
      if (start + n - 1 > data.length) throw new Error('Those rows are out of bounds.');
      data.splice(start - 1, n);
    },
    setName: (n) => (name = n),
  };
  const rangeObj = (r, c, nr, nc) => ({
    getValues: () => {
      sheet.reads++;
      return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (data[r - 1 + i] || [])[c - 1 + j] ?? ''));
    },
    setValues: (vals) => {
      vals.forEach((v, i) => {
        data[r - 1 + i] = data[r - 1 + i] || [];
        v.forEach((x, j) => (data[r - 1 + i][c - 1 + j] = x));
      });
      return rangeObj(r, c, nr, nc);
    },
    setNumberFormat: () => rangeObj(r, c, nr, nc),
    clearContent: () => {
      data.splice(r - 1, nr);
      return rangeObj(r, c, nr, nc);
    },
    setFontWeight: () => rangeObj(r, c, nr, nc),
  });
  return sheet;
}

/** Blob / gzip / base64 helpers of Apps Script's Utilities, backed by Node's zlib. */
function fakeUtilities() {
  const zlib = require('zlib');
  const blob = (buf) => ({
    getBytes: () => Array.from(buf),
    getDataAsString: () => buf.toString('utf8'),
  });
  const toBuf = (x) => (typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(x));
  return {
    sleep: () => {},
    newBlob: (data) => blob(toBuf(data)),
    gzip: (b) => blob(zlib.gzipSync(Buffer.from(b.getBytes()))),
    ungzip: (b) => blob(zlib.gunzipSync(Buffer.from(b.getBytes()))),
    base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
    base64Decode: (text) => Array.from(Buffer.from(text, 'base64')),
  };
}

let nextId = 1;
function fakeSpreadsheet(title = 'bound') {
  const ss = { id: 'ss' + nextId++, title, sheets: [], tz: null };
  Object.assign(ss, {
    getId: () => ss.id,
    getUrl: () => 'https://docs.google.com/spreadsheets/d/' + ss.id,
    getSheets: () => ss.sheets,
    getSheetByName: (n) => ss.sheets.find((s) => s.getName() === n) || null,
    insertSheet: (n) => {
      const s = fakeSheet(n, ss);
      ss.sheets.push(s);
      return s;
    },
    setSpreadsheetTimeZone: (tz) => (ss.tz = tz),
  });
  return ss;
}

/**
 * Globals for loadGs(). `env.files` holds every spreadsheet by id; the bound one is env.bound.
 * activeUser '' simulates an anonymous web app visitor.
 */
function fakeEnv({ activeUser = 'owner@example.com', urlFetch = null } = {}) {
  const bound = fakeSpreadsheet('bound');
  const files = { [bound.id]: bound };
  const props = {};
  const cache = {};
  const logs = [];
  const env = {
    bound,
    files,
    props,
    cache,
    logs,
    globals: {
      SpreadsheetApp: {
        getActiveSpreadsheet: () => bound,
        openById: (id) => {
          if (!files[id]) throw new Error('No spreadsheet ' + id);
          return files[id];
        },
        create: (title) => {
          const ss = fakeSpreadsheet(title);
          ss.insertSheet('Sheet1');
          files[ss.id] = ss;
          return ss;
        },
      },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k) => (k in props ? props[k] : null),
          setProperty: (k, v) => (props[k] = v),
        }),
      },
      CacheService: {
        getScriptCache: () => ({
          get: (k) => cache[k] || null,
          put: (k, v) => (cache[k] = v),
          remove: (k) => delete cache[k],
          putAll: (entries) => Object.assign(cache, entries),
          getAll: (keys) => keys.reduce((acc, k) => (k in cache ? ((acc[k] = cache[k]), acc) : acc), {}),
        }),
      },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
      Session: {
        getActiveUser: () => ({ getEmail: () => activeUser }),
        getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }),
      },
      ScriptApp: { getProjectTriggers: () => [] },
      Utilities: fakeUtilities(),
      Logger: { log: (fmt, ...args) => logs.push(String(fmt).replace(/%s/g, () => args.shift())) },
      UrlFetchApp: urlFetch,
    },
  };
  return env;
}

function response(status, body, setCookie) {
  return {
    getResponseCode: () => status,
    getContentText: () => body,
    getAllHeaders: () => (setCookie ? { 'Set-Cookie': setCookie } : {}),
  };
}

module.exports = { fakeSheet, fakeSpreadsheet, fakeEnv, response };
