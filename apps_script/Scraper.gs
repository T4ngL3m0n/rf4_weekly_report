/**
 * Fetching and parsing of the rf4game.com weekly records page.
 */

/**
 * Manual debug helper: fetch + parse once and dump the result to the test sheet.
 * Does not touch the `records` sheet.
 */
function testFetch() {
  assertOwner_();
  const url = recordsUrl_();
  const started = Date.now();

  const html = fetchWithChallenge_(url);
  Logger.log('Fetched %s bytes in %s ms', html.length, Date.now() - started);

  const records = parseRecords_(html);
  const fishCount = new Set(records.map((r) => r.fish)).size;
  Logger.log('Parsed %s records across %s fish', records.length, fishCount);
  if (records.length === 0) {
    Logger.log('HTML head: %s', html.slice(0, 500));
    throw new Error('No records parsed; see HTML head in the log');
  }

  writeTestSheet_(records);
  Logger.log('Sample: %s', JSON.stringify(records.slice(0, 3)));
}

/**
 * Manual feasibility test for fetching every region in parallel.
 * Run it twice within ~25 min: the second run should reuse the cached hash pool.
 * Logs per-round results; writes nothing.
 */
function testFetchAll() {
  assertOwner_();
  const t0 = Date.now();
  const result = fetchRegions_(CONFIG.REGIONS);
  const t1 = Date.now();
  CONFIG.REGIONS.forEach((r) => {
    const html = result.pages[r];
    Logger.log('%s: %s', r, html ? parseRecords_(html).length + ' records' : 'FAILED');
  });
  Logger.log(
    'total %s ms (fetch %s, parse %s); ok %s/%s; rounds=%s; pool=%s hashes; cacheHit=%s; challenges=%s',
    Date.now() - t0, t1 - t0, Date.now() - t1,
    CONFIG.REGIONS.length - result.failed.length, CONFIG.REGIONS.length,
    result.rounds, result.poolSize, result.cacheHit, result.challenges
  );
}

/*
 * Why a hash pool: the site's __hash_ cookie is bound to the client IP, and
 * UrlFetchApp sends each request from one of several rotating Google egress IPs.
 * The site accepts a request if ANY __hash_ in the Cookie header is valid for
 * the requesting IP, and answers a mismatch with a 302 that sets a hash for that
 * IP. So we collect hashes from those 302s and send all of them every time.
 */
const SESSION_CACHE_KEY = 'rf4_session_v1';
const HASH_TTL_MS = 25 * 60 * 1000; // Server sets Max-Age=1800; keep a margin.
const MAX_POOL_SIZE = 30;
// Consecutive rounds with no records page after which the session (cookies + pool) is
// thrown away and the challenge solved from scratch: once the site stops accepting our
// cookies, the 302s keep handing out hashes that never work.
const FRUITLESS_ROUNDS_BEFORE_RESET = 2;

/**
 * Fetch several regions in parallel, retrying redirected ones while the hash
 * pool grows. Returns {pages: {region: html}, failed: [region], statuses: {region: code}, rounds,
 * poolSize, cacheHit, challenges, lastError} where statuses holds the last non-records response
 * code per region and lastError is the last exception seen (null if none).
 */
function fetchRegions_(regions, maxRounds) {
  maxRounds = maxRounds || CONFIG.MAX_FETCH_ROUNDS;
  const cached = loadSession_();
  let session = cached || { cookies: {}, hashes: [] };
  let needChallenge = !cached;
  let challenges = 0;
  let lastError = null;
  const pages = {};
  const statuses = {};
  let pending = regions.slice();
  let round = 0;
  let fruitless = 0;
  let resets = 0;

  while (pending.length > 0 && round < maxRounds) {
    round++;
    if (needChallenge) {
      challenges++;
      try {
        absorbCookies_(session, solveChallenge_(recordsUrl_(pending[0])));
        needChallenge = false;
      } catch (e) {
        // The answer can itself land on another egress IP; try again next round.
        Logger.log('round %s: challenge failed %s', round, e);
        lastError = String(e);
        continue;
      }
    }
    let responses;
    try {
      responses = UrlFetchApp.fetchAll(pending.map((r) => buildRequest_(recordsUrl_(r), session.cookies, hashValues_(session))));
    } catch (e) {
      // One stalled/failed request aborts the whole batch; retry everything next round.
      Logger.log('round %s: fetchAll threw %s', round, e);
      lastError = String(e);
      continue;
    }
    const stillPending = [];
    responses.forEach((res, i) => {
      if (isRecordsPage_(res)) {
        pages[pending[i]] = res.getContentText('UTF-8');
        return;
      }
      statuses[pending[i]] = res.getResponseCode();
      const jar = {};
      mergeSetCookies_(res, jar);
      absorbCookies_(session, jar);
      // A 200 without records is the challenge page itself: our __js_p_/__jhash_ are no longer accepted.
      if (res.getResponseCode() === 200) needChallenge = true;
      stillPending.push(pending[i]);
    });
    Logger.log('round %s: %s requests, ok %s, pool %s', round, pending.length, pending.length - stillPending.length, session.hashes.length);
    fruitless = stillPending.length === pending.length ? fruitless + 1 : 0;
    pending = stillPending;
    if (fruitless >= FRUITLESS_ROUNDS_BEFORE_RESET && pending.length > 0) {
      Logger.log('round %s: %s rounds without a page; resetting session', round, fruitless);
      session = { cookies: {}, hashes: [] };
      needChallenge = true;
      fruitless = 0;
      resets++;
    }
  }

  // Never persist a session that fetched nothing: re-saving it would refresh the cache
  // TTL and every later poll would keep starting from the same rejected cookies.
  if (Object.keys(pages).length > 0) saveSession_(session);
  else clearSession_();
  return {
    pages: pages,
    failed: pending,
    statuses: statuses,
    rounds: round,
    poolSize: session.hashes.length,
    cacheHit: !!cached,
    challenges: challenges,
    resets: resets,
    lastError: lastError,
  };
}

/** Move __hash_ into the pool and keep the other cookies (__js_p_, __jhash_, ...). */
function absorbCookies_(session, jar) {
  Object.keys(jar).forEach((k) => {
    if (k === '__hash_') addHash_(session, jar[k]);
    else session.cookies[k] = jar[k];
  });
}

function addHash_(session, value) {
  if (!value || session.hashes.some((h) => h.v === value)) return;
  session.hashes.push({ v: value, t: Date.now() });
  if (session.hashes.length > MAX_POOL_SIZE) session.hashes.shift();
}

function hashValues_(session) {
  return session.hashes.map((h) => h.v);
}

function loadSession_() {
  const raw = CacheService.getScriptCache().get(SESSION_CACHE_KEY);
  if (!raw) return null;
  let session;
  try {
    session = JSON.parse(raw);
  } catch (e) {
    Logger.log('Ignoring corrupt session cache: %s', e);
    return null;
  }
  const cutoff = Date.now() - HASH_TTL_MS;
  session.hashes = (session.hashes || []).filter((h) => h.t >= cutoff);
  return session.hashes.length > 0 ? session : null;
}

function saveSession_(session) {
  if (session.hashes.length === 0) return;
  CacheService.getScriptCache().put(SESSION_CACHE_KEY, JSON.stringify(session), HASH_TTL_MS / 1000);
}

function clearSession_() {
  CacheService.getScriptCache().remove(SESSION_CACHE_KEY);
}

function recordsUrl_(region) {
  return `${CONFIG.BASE_URL}/${CONFIG.CATEGORY}/weekly/region/${region || CONFIG.REGION}/`;
}

/**
 * Pass the JS challenge once and return the resulting cookies, so they can be
 * reused for several requests. Returns whatever cookies were set if no challenge was served.
 */
function solveChallenge_(url) {
  const cookies = {};
  let res = request_(url, cookies);
  if (isRecordsPage_(res) || !cookies.__js_p_) return cookies;

  const code = parseInt(cookies.__js_p_.split(',')[0], 10);
  cookies.__jhash_ = String(jhash_(code));
  cookies.__jua_ = fixedEncodeURIComponent_(CONFIG.USER_AGENT);
  Utilities.sleep(CONFIG.CHALLENGE_WAIT_MS);
  res = request_(url, cookies);
  if (!cookies.__hash_) {
    throw new Error('Challenge not accepted (no __hash_); status=' + res.getResponseCode());
  }
  return cookies;
}

/**
 * Fetch a page behind the rf4game.com JS challenge, retrying on failure.
 * The server occasionally stalls mid-response, so each attempt starts fresh.
 */
function fetchWithChallenge_(url) {
  let lastError;
  for (let attempt = 1; attempt <= CONFIG.MAX_ATTEMPTS; attempt++) {
    try {
      return fetchOnce_(url);
    } catch (e) {
      lastError = e;
      Logger.log('Attempt %s failed: %s', attempt, e);
      Utilities.sleep(2000 * attempt);
    }
  }
  throw lastError;
}

function fetchOnce_(url) {
  const cookies = {};

  // Step 1: challenge page, sets __js_p_=<code>,<max-age>,...
  let res = request_(url, cookies);
  Logger.log('step1 status=%s cookies=%s', res.getResponseCode(), Object.keys(cookies));
  if (isRecordsPage_(res)) return res.getContentText('UTF-8');
  if (!cookies.__js_p_) {
    throw new Error('No __js_p_ cookie; status=' + res.getResponseCode());
  }

  // Step 2: answer the challenge; expect 302 + __hash_ cookie.
  const code = parseInt(cookies.__js_p_.split(',')[0], 10);
  cookies.__jhash_ = String(jhash_(code));
  cookies.__jua_ = fixedEncodeURIComponent_(CONFIG.USER_AGENT);
  Utilities.sleep(CONFIG.CHALLENGE_WAIT_MS);
  res = request_(url, cookies);
  Logger.log('step2 status=%s cookies=%s', res.getResponseCode(), Object.keys(cookies));
  if (isRecordsPage_(res)) return res.getContentText('UTF-8');
  if (!cookies.__hash_) {
    throw new Error('Challenge not accepted (no __hash_); status=' + res.getResponseCode());
  }

  // Step 3: real page.
  res = request_(url, cookies);
  Logger.log('step3 status=%s', res.getResponseCode());
  if (!isRecordsPage_(res)) {
    throw new Error('Still not a records page; status=' + res.getResponseCode());
  }
  return res.getContentText('UTF-8');
}

/**
 * Request spec usable by both UrlFetchApp.fetch (via .url) and UrlFetchApp.fetchAll.
 * `hashes` adds extra __hash_ cookies (see the hash pool note above).
 */
function buildRequest_(url, cookies, hashes) {
  const pairs = Object.keys(cookies).map((k) => `${k}=${cookies[k]}`);
  (hashes || []).forEach((h) => pairs.push(`__hash_=${h}`));
  const cookieHeader = pairs.join('; ');
  return {
    url: url,
    followRedirects: false,
    muteHttpExceptions: true,
    headers: {
      'User-Agent': CONFIG.USER_AGENT,
      Accept: 'text/html',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: cookieHeader,
    },
  };
}

function request_(url, cookies) {
  const res = UrlFetchApp.fetch(url, buildRequest_(url, cookies));
  mergeSetCookies_(res, cookies);
  return res;
}

/** Copy Set-Cookie values from a response into a plain {name: value} jar. */
function mergeSetCookies_(res, cookies) {
  const setCookie = res.getAllHeaders()['Set-Cookie'];
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  list.forEach((sc) => {
    const pair = sc.split(';')[0];
    const i = pair.indexOf('=');
    if (i > 0) cookies[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  });
}

function isRecordsPage_(res) {
  return res.getResponseCode() === 200 && res.getContentText('UTF-8').indexOf('records_subtable') !== -1;
}

/** Port of get_jhash() from the challenge page. */
function jhash_(b) {
  let x = 123456789;
  let k = 0;
  for (let i = 0; i < 1677696; i++) {
    x = ((x + b) ^ (x + (x % 3) + (x % 17) + b) ^ i) % 16776960;
    if (x % 117 === 0) k = (k + 1) % 1111;
  }
  return k;
}

function fixedEncodeURIComponent_(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
}

/**
 * Parse the weekly records HTML into flat rows.
 * Each fish has a `records_subtable` with up to 5 rows (header row = rank 1).
 */
function parseRecords_(html) {
  const records = [];
  const blocks = html.split('class="records_subtable flex_table"').slice(1);
  blocks.forEach((block) => {
    const fishMatch = block.match(/class="text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!fishMatch) return;
    const fish = decodeHtml_(fishMatch[1]).trim();
    const rows = block.split(/<div class="row(?: header)?">/).filter((r) => r.indexOf('nowrap weight') !== -1);
    rows.forEach((row, idx) => {
      const baitMatch = row.match(/class="bait_icon" title="([^"]*)"/);
      const weightText = decodeHtml_(col_(row, 'weight'));
      records.push({
        fish: fish,
        rank: idx + 1,
        weight_g: toGrams_(weightText),
        location: decodeHtml_(col_(row, 'location')).trim(),
        bait: baitMatch ? decodeHtml_(baitMatch[1]).trim() : '',
        player: decodeHtml_(col_(row, 'gamername')).trim(),
        date: toIsoDate_(col_(row, 'data')),
      });
    });
  });
  return records;
}

function col_(row, name) {
  const m = row.match(new RegExp('class="col overflow nowrap ' + name + '"[^>]*>([\\s\\S]*?)</div>'));
  return m ? m[1] : '';
}

/** "6.875 kg" -> 6875, "587 g" -> 587 */
function toGrams_(text) {
  const t = text.replace(/[\s ]/g, '');
  const num = parseFloat(t);
  if (isNaN(num)) return null;
  return /kg$/i.test(t) ? Math.round(num * 1000) : Math.round(num);
}

/** "27.09.26" -> "2026-09-27", "5.10.26" -> "2026-10-05"; anything else is returned trimmed. */
function toIsoDate_(text) {
  // The site does not zero-pad: "5.10.26" as well as "27.09.26".
  const m = String(text).trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{2})$/);
  const pad = (n) => n.padStart(2, '0');
  return m ? `20${m[3]}-${pad(m[2])}-${pad(m[1])}` : String(text).trim();
}

function decodeHtml_(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function writeTestSheet_(records) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.SHEETS.TEST) || ss.insertSheet(CONFIG.SHEETS.TEST);
  const header = ['fish', 'rank', 'weight_g', 'location', 'bait', 'player', 'date', 'fetched_at'];
  const now = new Date();
  const values = [header].concat(
    records.map((r) => [r.fish, r.rank, r.weight_g, r.location, r.bait, r.player, r.date, now])
  );
  sheet.clearContents();
  // Force plain text on string columns so names like "353572565" or dates are not coerced.
  sheet.getRangeList(['A:A', 'D:G']).setNumberFormat('@');
  sheet.getRange(1, 1, values.length, header.length).setValues(values);
  sheet.setFrozenRows(1);
}
