const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGs } = require('./load_gs');
const { fakeEnv } = require('./fake_env');

const t = (iso) => new Date(iso);
const HEADER = ['week_start', 'fish', 'weight_g', 'location', 'bait', 'player', 'catch_date', 'first_seen', 'last_seen', 'best_rank', 'key'];
const ROWS = [
  ['2026-09-21', 'Pike', 5000, 'Lake', 'Spoon', 'A', '2026-09-22', t('2026-09-22T00:00:00Z'), t('2026-09-23T00:00:00Z'), 1, 'k1'],
  ['2026-09-28', 'Common Carp', 39867, 'The Amber Lake', 'Boilie; Pellet', 'B', '2026-09-28', t('2026-09-28T10:00:00Z'), t('2026-09-28T12:00:00Z'), 1, 'k2'],
  ['2026-09-28', 'Grass Carp', 47747, 'Bear Lake', 'Banana', 'C', '2026-09-27', t('2026-09-28T10:10:00Z'), t('2026-09-28T11:00:00Z'), 2, 'k3'],
];

/** Env with GL rows in the bound spreadsheet and RU rows in its own file. */
function setup({ activeUser = 'owner@example.com', triggers = [] } = {}) {
  const env = fakeEnv({ activeUser });
  env.globals.ScriptApp = { getProjectTriggers: () => triggers.map((id) => ({ getUniqueId: () => id })) };
  const gs = loadGs(env.globals);
  const gl = env.bound.insertSheet('records');
  gl.data.push(HEADER, ...ROWS.map((r) => r.slice()));
  const ru = gs.getRegionSheet_('RU', true);
  ru.data.push(['2026-09-28', 'Pike', 9000, 'Volkhov', 'Spoon', 'R', '2026-09-28', t('2026-09-28T09:00:00Z'), t('2026-09-28T09:30:00Z'), 1, 'r1']);
  return { env, gs };
}

test('getRegions returns the configured regions', () => {
  assert.deepEqual([...setup().gs.getRegions()], ['GL', 'RU', 'DE', 'US', 'FR', 'CN', 'PL', 'KR', 'JP', 'EN', 'ID']);
});

test('getWeeks returns distinct weeks newest first, per region', () => {
  const { gs } = setup();
  assert.deepEqual([...gs.getWeeks('GL')], ['2026-09-28', '2026-09-21']);
  assert.deepEqual([...gs.getWeeks('RU')], ['2026-09-28']);
});

test('getWeeks defaults to GL when no region is sent', () => {
  assert.deepEqual([...setup().gs.getWeeks()], ['2026-09-28', '2026-09-21']);
});

test('getWeeks is served from cache on the second call', () => {
  const { env, gs } = setup();
  gs.getWeeks('GL');
  env.bound.getSheetByName('records').data.push(['2026-10-05']);
  assert.deepEqual([...gs.getWeeks('GL')], ['2026-09-28', '2026-09-21']);
});

test('getWeeks for a region never collected is empty and creates nothing', () => {
  const { env, gs } = setup();
  const files = Object.keys(env.files).length;
  assert.deepEqual([...gs.getWeeks('JP')], []);
  assert.equal(Object.keys(env.files).length, files);
});

test('getRecords returns only the requested region and week with epoch-ms timestamps', () => {
  const { gs } = setup();
  const res = gs.getRecords('2026-09-28', 'GL');
  assert.equal(res.region, 'GL');
  assert.equal(res.records.length, 2);
  assert.deepEqual({ ...res.records[0] }, {
    f: 'Common Carp', w: 39867, l: 'The Amber Lake', b: 'Boilie; Pellet', p: 'B', d: '2026-09-28',
    fs: Date.parse('2026-09-28T10:00:00Z'), ls: Date.parse('2026-09-28T12:00:00Z'), r: 1,
  });
  assert.equal(res.lastPoll, Date.parse('2026-09-28T12:00:00Z'));

  const ru = gs.getRecords('2026-09-28', 'RU');
  assert.deepEqual(ru.records.map((r) => r.p), ['R']);
});

test('getRecords for an older week stops at the week boundary', () => {
  const res = setup().gs.getRecords('2026-09-21', 'GL');
  assert.deepEqual(res.records.map((r) => r.f), ['Pike']);
});

test('getRecords for a missing week or uncollected region is empty', () => {
  const { gs } = setup();
  assert.equal(gs.getRecords('2026-01-05', 'GL').records.length, 0);
  assert.equal(gs.getRecords('2026-10-05', 'GL').records.length, 0);
  const jp = gs.getRecords('2026-09-28', 'JP');
  assert.equal(jp.records.length, 0);
  assert.equal(jp.lastPoll, null);
});

test('getRecords / getWeeks reject malformed input', () => {
  const { gs } = setup();
  assert.throws(() => gs.getRecords('2026-09-28; drop', 'GL'), /Invalid week/);
  assert.throws(() => gs.getRecords('2026-09-28', 'XX'), /Invalid region/);
  assert.throws(() => gs.getWeeks('constructor'), /Invalid region/);
});

test('admin functions reject anonymous web app visitors', () => {
  const { gs } = setup({ activeUser: '' });
  for (const fn of ['setup', 'removeTriggers', 'testFetch', 'testFetchAll']) {
    assert.throws(() => gs[fn](), /Not allowed/, fn);
  }
  assert.throws(() => gs.poll(), /Not allowed/);
  assert.throws(() => gs.poll({ triggerUid: 'guessed' }), /Not allowed/);
});

test('admin functions reject other signed-in users', () => {
  assert.throws(() => setup({ activeUser: 'someone@example.com' }).gs.removeTriggers(), /Not allowed/);
});

test('poll accepts its own trigger event without an active user', () => {
  const { gs } = setup({ activeUser: '', triggers: ['123'] });
  // Passing the guard means it proceeds to fetching; with no UrlFetchApp stub every region fails.
  assert.throws(() => gs.poll({ triggerUid: '123' }), /All regions failed/);
});

test('getRecords normalises catch dates stored in the old unpadded form', () => {
  const { env, gs } = setup();
  env.bound.getSheetByName('records').data.push(
    ['2026-10-05', 'Pike', 5000, 'Lake', 'Spoon', 'Z', '5.10.26', t('2026-10-05T00:00:00Z'), t('2026-10-05T00:00:00Z'), 1, 'k9']
  );
  assert.equal(gs.getRecords('2026-10-05', 'GL').records[0].d, '2026-10-05');
});

// ---- read cache ----

test('getRecords is served from the server cache on the second call', () => {
  const { env, gs } = setup();
  const sheet = env.bound.getSheetByName('records');
  const first = JSON.stringify(gs.getRecords('2026-09-28', 'GL'));
  const reads = sheet.reads;
  sheet.data.push(['2026-09-28', 'Late', 1, 'X', 'Y', 'Z', '2026-09-28', t('2026-09-28T13:00:00Z'), t('2026-09-28T13:00:00Z'), 9, 'k']);
  assert.equal(JSON.stringify(gs.getRecords('2026-09-28', 'GL')), first);
  assert.equal(sheet.reads, reads);
});

test('cached payloads larger than one cache value are chunked and read back intact', () => {
  const { env, gs } = setup();
  // Random text barely compresses, so this spans several 90 KB chunks.
  const big = { s: require('crypto').randomBytes(200 * 1000).toString('hex') };
  gs.putCachedJson_('big', big, 60);
  assert.ok(Number(env.cache.big) >= 3);
  assert.equal(gs.getCachedJsonMany_(['big']).big.s, big.s);
  delete env.cache['big#1']; // one evicted chunk makes the whole entry a miss
  assert.deepEqual({ ...gs.getCachedJsonMany_(['big']) }, {});
});

test('a poll write warms the cache with the same payload a sheet read gives', () => {
  const { env, gs } = setup();
  const sheet = env.bound.getSheetByName('records');
  const now = new Date('2026-09-28T13:00:00Z');
  const parsed = [{ fish: 'Ide', weight_g: 3000, location: 'Lake', bait: 'Worm', player: 'N', date: '2026-09-28', rank: 4 }];
  const out = {};
  gs.storeRecords_(sheet, parsed, now, out);
  gs.refreshReadCache_('GL', out.week, out.weekRows);

  const cached = gs.getCachedRecords_('2026-09-28', ['GL']).GL;
  assert.deepEqual([...cached.records.map((r) => r.p)], ['B', 'C', 'N']);
  assert.equal(cached.lastPoll, now.getTime());
  for (const k of Object.keys(env.cache)) if (k.startsWith('rec_')) delete env.cache[k];
  assert.equal(JSON.stringify(gs.getRecords('2026-09-28', 'GL')), JSON.stringify(cached));
});

test('a poll in a new week drops the cached week list', () => {
  const { env, gs } = setup();
  gs.getWeeks('GL');
  assert.ok(env.cache.weeks_GL);
  const out = {};
  gs.storeRecords_(env.bound.getSheetByName('records'), [{ fish: 'Ide', weight_g: 1, location: 'L', bait: 'B', player: 'P', date: '2026-10-05', rank: 1 }], new Date('2026-10-05T12:00:00Z'), out);
  gs.refreshReadCache_('GL', out.week, out.weekRows);
  assert.equal(env.cache.weeks_GL, undefined);
  assert.deepEqual([...gs.getWeeks('GL')], ['2026-10-05', '2026-09-28', '2026-09-21']);
});

test('getPageData for one region returns weeks, the newest week and its records', () => {
  const res = setup().gs.getPageData('GL', null);
  assert.deepEqual([...res.weeks], ['2026-09-28', '2026-09-21']);
  assert.equal(res.week, '2026-09-28');
  assert.equal(res.results.GL.records.length, 2);
  assert.deepEqual([...res.missing], []);
});

test('getPageData keeps a requested week that exists and skips regions the page already has', () => {
  const { gs } = setup();
  const res = gs.getPageData('GL', '2026-09-21', []);
  assert.equal(res.week, '2026-09-21');
  assert.deepEqual(Object.keys(res.results), []);
  // An unknown week falls back to the newest, and `need` no longer applies.
  const res2 = gs.getPageData('GL', '2026-01-05', []);
  assert.equal(res2.week, '2026-09-28');
  assert.equal(res2.results.GL.records.length, 2);
});

test('getPageData for ALL returns cached regions only and lists the rest as missing', () => {
  const { gs } = setup();
  gs.getRecords('2026-09-28', 'RU'); // warms RU
  const res = gs.getPageData('ALL', '2026-09-28');
  assert.deepEqual(Object.keys(res.results), ['RU']);
  assert.equal(res.missing.length, 10);
  assert.ok(res.missing.includes('GL'));
});

test('getPageData rejects unknown regions', () => {
  assert.throws(() => setup().gs.getPageData('XX', null), /Invalid region/);
});
