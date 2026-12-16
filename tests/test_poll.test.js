const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGs } = require('./load_gs');
const { fakeEnv, response } = require('./fake_env');

const RECORDS_HTML = fs.readFileSync(path.join(__dirname, 'fixtures', 'weekly_records_sample.html'), 'utf8');
const FIXTURE_RECORDS = 15; // 3 fish x 5 rows in the fixture

const regionOf = (url) => url.split('/').slice(-2)[0];

/** Site stub: every region serves the fixture except those in `failing`, which always redirect. */
function site(failing = []) {
  const handle = (url) => (failing.indexOf(regionOf(url)) !== -1 ? response(302, '', '__hash_=x' + Math.random() + '; Path=/') : response(200, RECORDS_HTML));
  return {
    fetch: (url) => handle(url),
    fetchAll: (reqs) => [...reqs].map((r) => handle(r.url)),
  };
}

function runsRows(env) {
  const runs = env.bound.getSheetByName('runs');
  const header = runs.data[0];
  return runs.data.slice(1).map((row) => Object.fromEntries(header.map((h, i) => [h, row[i]])));
}

test('poll stores every region in its own sheet and logs one ok run', () => {
  const env = fakeEnv({ urlFetch: site() });
  const gs = loadGs(env.globals);
  gs.poll();

  assert.equal(env.bound.getSheetByName('records').data.length, 1 + FIXTURE_RECORDS);
  for (const region of ['RU', 'CN', 'ID']) {
    const sheet = gs.getRegionSheet_(region, false);
    assert.equal(sheet.data.length, 1 + FIXTURE_RECORDS, region);
  }
  assert.equal(Object.keys(env.props).length, 10); // every region except GL got a file

  const [run] = runsRows(env);
  assert.equal(run.status, 'ok');
  assert.equal(run.parsed, 11 * FIXTURE_RECORDS);
  assert.equal(run.added, 11 * FIXTURE_RECORDS);
  assert.equal(run.regions_ok, 11);
  assert.equal(run.fetch_rounds, 1);
  assert.match(run.detail, /^GL\+15 RU\+15 /);
});

test('a second poll updates instead of adding', () => {
  const env = fakeEnv({ urlFetch: site() });
  const gs = loadGs(env.globals);
  gs.poll();
  gs.poll();
  const runs = runsRows(env);
  assert.equal(runs[1].added, 0);
  assert.equal(runs[1].updated, 11 * FIXTURE_RECORDS);
  assert.equal(env.bound.getSheetByName('records').data.length, 1 + FIXTURE_RECORDS);
});

test('poll with some regions failing stores the rest and logs partial without throwing', () => {
  const env = fakeEnv({ urlFetch: site(['JP', 'ID']) });
  const gs = loadGs(env.globals);
  gs.poll();

  const [run] = runsRows(env);
  assert.equal(run.status, 'partial');
  assert.equal(run.regions_ok, 9);
  assert.equal(run.fetch_rounds, gs.CONFIG.MAX_FETCH_ROUNDS);
  assert.match(run.message, /JP: fetch failed \(HTTP 302\); ID: fetch failed \(HTTP 302\)/);
  assert.match(run.detail, /JP!fetch failed \(HTTP 302\) EN\+15 ID!fetch failed \(HTTP 302\)$/);
  assert.equal(gs.getRegionSheet_('RU', false).data.length, 1 + FIXTURE_RECORDS);
  assert.equal(gs.getRegionSheet_('JP', false), null);
});

test('poll with every region failing logs error and throws for the failure email', () => {
  const env = fakeEnv({ urlFetch: site(['GL', 'RU', 'DE', 'US', 'FR', 'CN', 'PL', 'KR', 'JP', 'EN', 'ID']) });
  const gs = loadGs(env.globals);
  assert.throws(() => gs.poll(), /All regions failed/);
  const runs = runsRows(env);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'error');
  assert.equal(runs[0].regions_ok, 0);
});

test('a region whose page parses to nothing is reported, others still stored', () => {
  const urlFetch = site();
  const original = urlFetch.fetchAll;
  urlFetch.fetchAll = (reqs) =>
    original(reqs).map((res, i) => (regionOf(reqs[i].url) === 'KR' ? response(200, '<div class="records_subtable"></div>') : res));
  const env = fakeEnv({ urlFetch });
  loadGs(env.globals).poll();
  const [run] = runsRows(env);
  assert.equal(run.status, 'partial');
  assert.match(run.message, /KR: Error: parsed 0 records/);
});

test('logRun_ extends a legacy 9-column runs header', () => {
  const env = fakeEnv({ urlFetch: site() });
  const legacy = env.bound.insertSheet('runs');
  legacy.data.push(['run_at', 'status', 'week_start', 'parsed', 'added', 'updated', 'stale', 'duration_ms', 'message']);
  legacy.data.push([new Date(), 'ok', '2026-09-28', 1245, 1244, 1, 0, 3000, '']);
  loadGs(env.globals).poll();
  assert.deepEqual(legacy.data[0].slice(9), ['regions_ok', 'fetch_rounds', 'detail']);
  assert.equal(legacy.data[1][1], 'ok'); // old row untouched
  assert.equal(legacy.data[2][9], 11);
});

test('summarizeRun_ totals only successful regions', () => {
  const s = loadGs().summarizeRun_([
    { region: 'GL', parsed: 10, added: 2, updated: 8, stale: 0 },
    { region: 'RU', error: 'fetch failed' },
    { region: 'CN', parsed: 5, added: 0, updated: 4, stale: 1 },
  ]);
  assert.equal(s.status, 'partial');
  assert.deepEqual({ ...s.totals }, { parsed: 15, added: 2, updated: 12, stale: 1 });
  assert.equal(s.okCount, 2);
  assert.equal(s.detail, 'GL+2 RU!fetch failed CN+0');
});

test('poll surfaces the underlying fetch error in the run message', () => {
  const env = fakeEnv({ urlFetch: { fetch: () => response(200, RECORDS_HTML), fetchAll: () => { throw new Error('Service invoked too many times'); } } });
  assert.throws(() => loadGs(env.globals).poll(), /All regions failed/);
  const [run] = runsRows(env);
  assert.match(run.message, /^fetch error: Error: Service invoked too many times; GL: fetch failed/);
});
