const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGs } = require('./load_gs');

const RECORDS_HTML = fs.readFileSync(path.join(__dirname, 'fixtures', 'weekly_records_sample.html'), 'utf8');
const CHALLENGE_HTML = '<html><script>function get_jhash(b){}</script></html>';

function response(status, body, setCookie) {
  return {
    getResponseCode: () => status,
    getContentText: () => body,
    getAllHeaders: () => (setCookie ? { 'Set-Cookie': setCookie } : {}),
  };
}

function load(urlFetch, logs) {
  return loadGs({
    UrlFetchApp: urlFetch,
    Utilities: { sleep: () => {} },
    Logger: { log: (fmt, ...args) => logs.push(String(fmt).replace(/%s/g, () => args.shift())) },
    Session: {
      getActiveUser: () => ({ getEmail: () => 'me@example.com' }),
      getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }),
    },
  });
}

test('solveChallenge_ answers the challenge and returns __hash_', () => {
  const calls = [];
  const gs = load({
    fetch: (url, opts) => {
      calls.push(opts.headers.Cookie);
      return calls.length === 1
        ? response(200, CHALLENGE_HTML, '__js_p_=591,1800,0,0,0; Path=/')
        : response(302, '', '__hash_=abc; Max-Age=1800; Path=/');
    },
  }, []);
  const cookies = gs.solveChallenge_(gs.recordsUrl_('GL'));
  assert.equal(cookies.__hash_, 'abc');
  assert.match(calls[1], /__jhash_=81/);
});

test('solveChallenge_ returns early when no challenge is served', () => {
  const gs = load({ fetch: () => response(200, RECORDS_HTML, 'PHPSESSID=x; Path=/') }, []);
  assert.deepEqual(Object.keys(gs.solveChallenge_(gs.recordsUrl_('GL'))), ['PHPSESSID']);
});

// Simulated site behind rotating egress IPs: a request passes if any __hash_
// it carries belongs to the IP it happens to go out from; otherwise 302 + that IP's hash.
function rotatingSite({ ips = 5, seed = 1 } = {}) {
  let x = seed;
  const nextIp = () => ((x = (x * 48271) % 2147483647) % ips);
  const hashOf = (ip) => 'h' + ip;
  const handle = (cookie) => {
    const ip = nextIp();
    const hashes = (cookie.match(/__hash_=[^;]+/g) || []).map((c) => c.slice(8));
    if (hashes.indexOf(hashOf(ip)) !== -1) return response(200, RECORDS_HTML);
    if (/__jhash_=/.test(cookie)) return response(302, '', `__hash_=${hashOf(ip)}; Max-Age=1800; Path=/`);
    return response(200, CHALLENGE_HTML, '__js_p_=591,1800,0,0,0; Path=/');
  };
  const stats = { fetchAllCalls: 0, requests: 0 };
  return {
    stats,
    UrlFetchApp: {
      fetch: (url, opts) => { stats.requests++; return handle(opts.headers.Cookie); },
      fetchAll: (reqs) => { stats.fetchAllCalls++; stats.requests += reqs.length; return [...reqs].map((r) => handle(r.headers.Cookie)); },
    },
  };
}

function memoryCache() {
  const store = {};
  return {
    getScriptCache: () => ({ get: (k) => store[k] || null, put: (k, v) => (store[k] = v), remove: (k) => delete store[k] }),
    store,
  };
}

function loadWith(site, cache, logs = []) {
  return loadGs({
    UrlFetchApp: site.UrlFetchApp,
    CacheService: cache,
    Utilities: { sleep: () => {} },
    Logger: { log: (fmt, ...args) => logs.push(String(fmt).replace(/%s/g, () => args.shift())) },
  });
}

const REGIONS = ['GL', 'RU', 'DE', 'US', 'FR', 'CN', 'PL', 'KR', 'JP', 'EN', 'ID'];

test('fetchRegions_ gets every region despite rotating IPs by pooling hashes', () => {
  const site = rotatingSite({ ips: 6 });
  const gs = loadWith(site, memoryCache());
  const res = gs.fetchRegions_(REGIONS, 8);
  assert.deepEqual([...res.failed], []);
  assert.equal(Object.keys(res.pages).length, 11);
  assert.equal(res.cacheHit, false);
  assert.ok(res.poolSize >= 2 && res.poolSize <= 6);
});

test('fetchRegions_ reuses the cached pool on the next run', () => {
  const cache = memoryCache();
  loadWith(rotatingSite({ ips: 4, seed: 3 }), cache).fetchRegions_(REGIONS, 10);
  const site = rotatingSite({ ips: 4, seed: 7 });
  const res = loadWith(site, cache).fetchRegions_(REGIONS, 10);
  assert.equal(res.cacheHit, true);
  assert.equal(res.challenges, 0);
  assert.deepEqual([...res.failed], []);
});

test('fetchRegions_ sends every pooled hash in one Cookie header', () => {
  let header;
  const gs = loadGs({
    UrlFetchApp: { fetchAll: (reqs) => { header = reqs[0].headers.Cookie; return [...reqs].map(() => response(200, RECORDS_HTML)); } },
    CacheService: (() => {
      const c = memoryCache();
      c.store.rf4_session_v1 = JSON.stringify({ cookies: { __js_p_: '1' }, hashes: [{ v: 'a', t: Date.now() }, { v: 'b', t: Date.now() }] });
      return c;
    })(),
  });
  gs.fetchRegions_(['GL']);
  assert.equal(header, '__js_p_=1; __hash_=a; __hash_=b');
});

test('fetchRegions_ drops expired hashes from the cache', () => {
  const cache = memoryCache();
  cache.store.rf4_session_v1 = JSON.stringify({ cookies: {}, hashes: [{ v: 'old', t: Date.now() - 26 * 60 * 1000 }] });
  const res = loadWith(rotatingSite({ ips: 2 }), cache).fetchRegions_(['GL'], 5);
  assert.equal(res.cacheHit, false);
  assert.equal(res.challenges, 1);
});

test('fetchRegions_ gives up after maxRounds and reports failures', () => {
  const gs = loadWith({ UrlFetchApp: {
    fetch: () => response(302, '', '__hash_=x; Path=/'),
    fetchAll: (reqs) => [...reqs].map(() => response(302, '', '__hash_=y' + Math.random() + '; Path=/')),
  } }, memoryCache());
  const res = gs.fetchRegions_(['GL', 'RU'], 3);
  assert.deepEqual([...res.failed], ['GL', 'RU']);
  assert.equal(res.rounds, 3);
});

test('fetchRegions_ survives fetchAll throwing and retries next round', () => {
  let calls = 0;
  const gs = loadWith({ UrlFetchApp: {
    fetch: () => response(200, RECORDS_HTML),
    fetchAll: (reqs) => { if (++calls === 1) throw new Error('Timeout'); return [...reqs].map(() => response(200, RECORDS_HTML)); },
  } }, memoryCache());
  const res = gs.fetchRegions_(['GL', 'RU'], 3);
  assert.deepEqual([...res.failed], []);
  assert.equal(res.rounds, 2);
});

test('fetchRegions_ resets a session the site no longer accepts and solves the challenge again', () => {
  // The cached session carries cookies the site has stopped honouring: with them every
  // request gets a 302 and a useless hash. A fresh challenge answer yields a working hash.
  const cache = memoryCache();
  cache.store.rf4_session_v1 = JSON.stringify({ cookies: { __js_p_: 'old', __jhash_: '1' }, hashes: [{ v: 'stale', t: Date.now() }] });
  let challenged = 0;
  const handle = (cookie) => {
    if (/__hash_=good/.test(cookie)) return response(200, RECORDS_HTML);
    if (/__jhash_=81/.test(cookie)) return response(302, '', '__hash_=good; Path=/');
    if (/__js_p_=old/.test(cookie)) return response(302, '', '__hash_=bad' + Math.random() + '; Path=/');
    challenged++;
    return response(200, CHALLENGE_HTML, '__js_p_=591,1800,0,0,0; Path=/');
  };
  const logs = [];
  const gs = loadWith({ UrlFetchApp: {
    fetch: (url, opts) => handle(opts.headers.Cookie),
    fetchAll: (reqs) => [...reqs].map((r) => handle(r.headers.Cookie)),
  } }, cache, logs);
  const res = gs.fetchRegions_(['GL', 'RU'], 5);
  assert.deepEqual([...res.failed], []);
  assert.equal(res.resets, 1);
  assert.equal(res.rounds, 3);
  assert.ok(challenged >= 1);
  assert.ok(logs.some((l) => /resetting session/.test(l)));
  assert.doesNotMatch(cache.store.rf4_session_v1, /old/);
});

test('fetchRegions_ does not cache a session that fetched nothing', () => {
  const cache = memoryCache();
  cache.store.rf4_session_v1 = JSON.stringify({ cookies: {}, hashes: [{ v: 'stale', t: Date.now() }] });
  const gs = loadWith({ UrlFetchApp: {
    fetch: () => response(302, '', '__hash_=x' + Math.random() + '; Path=/'),
    fetchAll: (reqs) => [...reqs].map(() => response(302, '', '__hash_=y' + Math.random() + '; Path=/')),
  } }, cache);
  const res = gs.fetchRegions_(['GL'], 3);
  assert.deepEqual([...res.failed], ['GL']);
  assert.equal(cache.store.rf4_session_v1, undefined);
});
