const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGs } = require('./load_gs');
const { fakeEnv, fakeSheet } = require('./fake_env');

// Wed 2026-11-04 12:00 GMT+8, in week 2026-11-02.
const NOW = new Date('2026-11-04T04:00:00Z');

function recordsSheet(gs, weeks) {
  const sheet = fakeSheet();
  sheet.data.push(gs.RECORD_COLUMNS.slice());
  weeks.forEach((w, i) => sheet.data.push([w, 'fish' + i]));
  return sheet;
}

test('oldestKeptWeek_ keeps the current week plus RETENTION_WEEKS - 1 before it', () => {
  const gs = loadGs();
  gs.CONFIG.RETENTION_WEEKS = 4;
  assert.equal(gs.oldestKeptWeek_(NOW), '2026-10-12');
  gs.CONFIG.RETENTION_WEEKS = 2;
  assert.equal(gs.oldestKeptWeek_(NOW), '2026-10-26');
});

test('deleteRowsBeforeWeek_ removes only the leading older weeks', () => {
  const gs = loadGs();
  const sheet = recordsSheet(gs, ['2026-10-05', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-19']);
  assert.equal(gs.deleteRowsBeforeWeek_(sheet, '2026-10-12'), 2);
  assert.deepEqual(sheet.data.map((r) => r[0]), ['week_start', '2026-10-12', '2026-10-19', '2026-10-19']);
  assert.equal(gs.deleteRowsBeforeWeek_(sheet, '2026-10-12'), 0);
});

test('deleteRowsBeforeWeek_ clears instead of deleting when every row is old', () => {
  const gs = loadGs();
  const sheet = recordsSheet(gs, ['2026-09-28', '2026-10-05']);
  assert.equal(gs.deleteRowsBeforeWeek_(sheet, '2026-10-12'), 2);
  assert.equal(sheet.getLastRow(), 1);
});

test('deleteRowsBeforeWeek_ on a header-only sheet', () => {
  const gs = loadGs();
  assert.equal(gs.deleteRowsBeforeWeek_(recordsSheet(gs, []), '2026-10-12'), 0);
});

test('pruneRuns_ deletes runs before the cutoff but keeps the latest one', () => {
  const env = fakeEnv();
  const gs = loadGs(env.globals);
  const runs = env.bound.insertSheet('runs');
  runs.data.push(gs.RUN_COLUMNS.slice());
  runs.data.push([new Date('2026-10-01T00:00:00Z'), 'ok']);
  runs.data.push([new Date('2026-10-02T00:00:00Z'), 'ok']);
  runs.data.push([new Date('2026-10-20T00:00:00Z'), 'ok']);
  assert.equal(gs.pruneRuns_(new Date('2026-10-10T00:00:00Z')), 2);
  assert.equal(runs.data.length, 2);
  assert.equal(gs.pruneRuns_(new Date('2026-12-01T00:00:00Z')), 0);
  assert.equal(runs.data.length, 2);
});

test('pruneOldWeeks prunes every collected region and drops its weeks cache', () => {
  const env = fakeEnv();
  const gs = loadGs(env.globals);
  gs.CONFIG.RETENTION_WEEKS = 2;
  const gl = gs.getRegionSheet_('GL', true);
  const ru = gs.getRegionSheet_('RU', true);
  // A week far in the past and the current week: only the old one goes.
  [gl, ru].forEach((s) => {
    s.data.push(['2020-01-06', 'old']);
    s.data.push([gs.weekStartLabel_(new Date()), 'new']);
  });
  env.cache.weeks_RU = '["x"]';
  gs.pruneOldWeeks();
  assert.equal(gl.data.length, 2);
  assert.equal(ru.data.length, 2);
  assert.equal(ru.data[1][1], 'new');
  assert.equal(env.cache.weeks_RU, undefined);
});

test('pruneOldWeeks rejects anonymous callers', () => {
  const env = fakeEnv({ activeUser: '' });
  assert.throws(() => loadGs(env.globals).pruneOldWeeks(), /Not allowed/);
});

test('pruneOldWeeks refuses a retention that would break stale detection', () => {
  const env = fakeEnv();
  const gs = loadGs(env.globals);
  gs.CONFIG.RETENTION_WEEKS = 1;
  assert.throws(() => gs.pruneOldWeeks(), /RETENTION_WEEKS/);
});

test('fetchFailure_ names the last response seen', () => {
  const gs = loadGs();
  assert.equal(gs.fetchFailure_(undefined), 'fetch failed');
  assert.equal(gs.fetchFailure_(503), 'fetch failed (HTTP 503)');
  assert.equal(gs.fetchFailure_(200), 'fetch failed (challenge page)');
});
