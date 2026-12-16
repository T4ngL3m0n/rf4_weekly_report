const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGs } = require('./load_gs');
const { fakeEnv, fakeSheet } = require('./fake_env');

const gs = loadGs();

// Build a Date from GMT+8 wall-clock time.
const tpe = (y, m, d, h, min = 0) => new Date(Date.UTC(y, m - 1, d, h - 8, min));

test('weekStartLabel_ switches exactly at Monday 03:00 GMT+8', () => {
  assert.equal(gs.weekStartLabel_(tpe(2026, 9, 28, 2, 59)), '2026-09-21');
  assert.equal(gs.weekStartLabel_(tpe(2026, 9, 28, 3, 0)), '2026-09-28');
  assert.equal(gs.weekStartLabel_(tpe(2026, 10, 4, 23, 59)), '2026-09-28');
  assert.equal(gs.weekStartLabel_(tpe(2026, 10, 5, 2, 59)), '2026-09-28');
  assert.equal(gs.weekStartLabel_(tpe(2026, 10, 5, 3, 0)), '2026-10-05');
});

test('weekStartLabel_ handles month and year boundaries', () => {
  // 2026-12-28 is a Monday.
  assert.equal(gs.weekStartLabel_(tpe(2027, 1, 1, 12)), '2026-12-28');
});

const rec = (over = {}) => ({
  fish: 'Common Carp', rank: 1, weight_g: 39867, location: 'The Amber Lake',
  bait: 'Nordic Esterberry 20; Blackcurrant 25', player: 'RUI XING', date: '2026-09-28', ...over,
});

const row = (week, r, firstSeen, bestRank) => {
  const values = [week, r.fish, r.weight_g, r.location, r.bait, r.player, r.date, firstSeen, firstSeen, bestRank, gs.recordKey_(r)];
  assert.equal(values.length, gs.RECORD_COLUMNS.length);
  return values;
};

test('mergeRecords_ adds unseen records with first_seen = last_seen = now', () => {
  const now = new Date('2026-09-28T12:00:00Z');
  const result = gs.mergeRecords_([], [rec(), rec({ rank: 2, player: 'B', weight_g: 39000 })], now, '2026-09-28', '2026-09-21');
  assert.deepEqual({ ...result.stats }, { added: 2, updated: 0, stale: 0 });
  const first = result.newRows[0];
  assert.equal(first[gs.COL.week_start], '2026-09-28');
  assert.equal(first[gs.COL.first_seen], now);
  assert.equal(first[gs.COL.last_seen], now);
  assert.equal(first[gs.COL.best_rank], 1);
});

test('mergeRecords_ updates last_seen and keeps the best rank for known records', () => {
  const t0 = new Date('2026-09-28T10:00:00Z');
  const now = new Date('2026-09-28T12:00:00Z');
  const block = [row('2026-09-28', rec(), t0, 2)];
  const result = gs.mergeRecords_(block, [rec({ rank: 3 })], now, '2026-09-28', '2026-09-21');
  assert.deepEqual({ ...result.stats }, { added: 0, updated: 1, stale: 0 });
  assert.equal(result.newRows.length, 0);
  assert.equal(block[0][gs.COL.first_seen], t0);
  assert.equal(block[0][gs.COL.last_seen], now);
  assert.equal(block[0][gs.COL.best_rank], 2);

  gs.mergeRecords_(block, [rec({ rank: 1 })], now, '2026-09-28', '2026-09-21');
  assert.equal(block[0][gs.COL.best_rank], 1);
});

test('mergeRecords_ skips records already stored in the previous week (stale board after reset)', () => {
  const t0 = new Date('2026-09-27T10:00:00Z');
  const now = new Date('2026-09-27T19:05:00Z');
  const block = [row('2026-09-21', rec(), t0, 1)];
  const result = gs.mergeRecords_(block, [rec()], now, '2026-09-28', '2026-09-21');
  assert.deepEqual({ ...result.stats }, { added: 0, updated: 0, stale: 1 });
  assert.equal(block[0][gs.COL.last_seen], t0);
});

test('mergeRecords_ treats a different weight as a new record', () => {
  const t0 = new Date('2026-09-28T10:00:00Z');
  const block = [row('2026-09-28', rec(), t0, 1)];
  const result = gs.mergeRecords_(block, [rec({ weight_g: 40001 })], new Date(), '2026-09-28', '2026-09-21');
  assert.equal(result.stats.added, 1);
});

test('mergeRecords_ does not duplicate a key repeated within one page', () => {
  const result = gs.mergeRecords_([], [rec(), rec({ rank: 2 })], new Date(), '2026-09-28', '2026-09-21');
  assert.deepEqual({ ...result.stats }, { added: 1, updated: 1, stale: 0 });
});

const header = () => [...loadGs().RECORD_COLUMNS];

test('storeRecords_ appends new rows, updates current week, ignores older weeks', () => {
  const env = fakeEnv();
  const store = loadGs(env.globals);
  const sheet = fakeSheet();
  const oldRec = rec({ player: 'OLD' });
  const t0 = new Date('2026-09-10T00:00:00Z');
  sheet.getRange(1, 1, 1, 11).setValues([header()]);
  sheet.getRange(2, 1, 1, 11).setValues([['2026-09-14', oldRec.fish, oldRec.weight_g, oldRec.location, oldRec.bait, oldRec.player, oldRec.date, t0, t0, 1, store.recordKey_(oldRec)]]);

  const now1 = tpe(2026, 9, 28, 12);
  let stats = store.storeRecords_(sheet, [rec(), oldRec], now1);
  assert.deepEqual({ ...stats }, { added: 2, updated: 0, stale: 0 });
  assert.equal(sheet.data.length, 4);

  const now2 = tpe(2026, 9, 28, 12, 10);
  stats = store.storeRecords_(sheet, [rec({ rank: 2 })], now2);
  assert.deepEqual({ ...stats }, { added: 0, updated: 1, stale: 0 });
  assert.equal(sheet.data.length, 4);
  const carpRow = sheet.data.find((r) => r[store.COL.player] === 'RUI XING');
  assert.equal(carpRow[store.COL.first_seen], now1);
  assert.equal(carpRow[store.COL.last_seen], now2);
  assert.equal(carpRow[store.COL.best_rank], 1);
  // Row from two weeks ago is untouched.
  assert.equal(sheet.data[1][store.COL.last_seen], t0);
});

test('storeRecords_ on an empty sheet handles a key repeated within one page', () => {
  const store = loadGs(fakeEnv().globals);
  const sheet = fakeSheet();
  sheet.getRange(1, 1, 1, 11).setValues([header()]);
  const stats = store.storeRecords_(sheet, [rec(), rec({ rank: 2 })], tpe(2026, 9, 28, 12));
  assert.equal(stats.added, 1);
  assert.equal(sheet.data.length, 2);
});

test('firstRowAtOrAfterWeek_ scans from the bottom across chunks', () => {
  const gs = loadGs();
  const sheet = fakeSheet();
  sheet.data.push(header());
  // 3000 old rows, then 7000 rows of 2026-09-21 and 2000 of 2026-09-28 (spans 3 chunks of 5000).
  for (let i = 0; i < 3000; i++) sheet.data.push(['2026-09-14']);
  for (let i = 0; i < 7000; i++) sheet.data.push(['2026-09-21']);
  for (let i = 0; i < 2000; i++) sheet.data.push(['2026-09-28']);
  assert.equal(gs.firstRowAtOrAfterWeek_(sheet, '2026-09-21'), 3002);
  assert.equal(gs.firstRowAtOrAfterWeek_(sheet, '2026-09-28'), 10002);
  assert.equal(gs.firstRowAtOrAfterWeek_(sheet, '2026-10-05'), 12002);
  assert.equal(gs.firstRowAtOrAfterWeek_(sheet, '2026-01-01'), 2);
});

test('firstRowAtOrAfterWeek_ reads only the recent chunk when history is long', () => {
  const gs = loadGs();
  const sheet = fakeSheet();
  sheet.data.push(header());
  for (let i = 0; i < 50000; i++) sheet.data.push(['2026-01-05']);
  for (let i = 0; i < 100; i++) sheet.data.push(['2026-09-28']);
  sheet.reads = 0;
  assert.equal(gs.firstRowAtOrAfterWeek_(sheet, '2026-09-21'), 50002);
  assert.equal(sheet.reads, 1);
});

test('firstRowAtOrAfterWeek_ on a header-only sheet', () => {
  const sheet = fakeSheet();
  sheet.data.push(header());
  assert.equal(loadGs().firstRowAtOrAfterWeek_(sheet, '2026-09-21'), 2);
});

test('getRegionSheet_ uses the bound spreadsheet for GL and creates one per other region', () => {
  const env = fakeEnv();
  const gs = loadGs(env.globals);
  const gl = gs.getRegionSheet_('GL', true);
  assert.equal(gl.getParent(), env.bound);

  const ru = gs.getRegionSheet_('RU', true);
  const ruSs = ru.getParent();
  assert.equal(ruSs.title, 'RF4 Weekly Records RU');
  assert.equal(ruSs.tz, 'Asia/Taipei');
  assert.equal(env.props.ss_RU, ruSs.getId());
  assert.equal(ru.getName(), 'records');
  assert.equal(ruSs.getSheets().length, 1); // default tab renamed, not left behind
  assert.deepEqual([...ru.data[0]], header());

  // Second lookup reopens the same file instead of creating another.
  const fileCount = Object.keys(env.files).length;
  assert.equal(gs.getRegionSheet_('RU', true).getParent(), ruSs);
  assert.equal(Object.keys(env.files).length, fileCount);
});

test('getRegionSheet_ without create returns null for a region never collected', () => {
  const env = fakeEnv();
  assert.equal(loadGs(env.globals).getRegionSheet_('JP', false), null);
  assert.equal(Object.keys(env.files).length, 1);
});

test('mergeRecords_ matches rows stored with the old unpadded catch_date', () => {
  const gs = loadGs();
  const t0 = new Date('2026-10-05T10:00:00Z');
  const now = new Date('2026-10-05T12:00:00Z');
  const parsed = rec({ date: '2026-10-05' });
  // Row written before the date fix: raw "5.10.26" in catch_date and in the key.
  const legacy = ['2026-10-05', parsed.fish, parsed.weight_g, parsed.location, parsed.bait, parsed.player, '5.10.26', t0, t0, 2,
    [parsed.fish, parsed.weight_g, parsed.location, parsed.bait, parsed.player, '5.10.26'].join('|')];
  const block = [legacy];
  const result = gs.mergeRecords_(block, [parsed], now, '2026-10-05', '2026-09-28');
  assert.deepEqual({ ...result.stats }, { added: 0, updated: 1, stale: 0 });
  assert.equal(block[0][gs.COL.last_seen], now);
});

test('mergeRecords_ stale check also matches legacy rows from the previous week', () => {
  const gs = loadGs();
  const parsed = rec({ date: '2026-10-04' });
  const legacy = ['2026-09-28', parsed.fish, parsed.weight_g, parsed.location, parsed.bait, parsed.player, '4.10.26', new Date(), new Date(), 1, 'whatever'];
  const result = gs.mergeRecords_([legacy], [parsed], new Date(), '2026-10-05', '2026-09-28');
  assert.deepEqual({ ...result.stats }, { added: 0, updated: 0, stale: 1 });
});
