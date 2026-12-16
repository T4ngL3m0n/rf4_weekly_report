const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGs } = require('./load_gs');

const gs = loadGs();
const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'weekly_records_sample.html'), 'utf8');

test('parseRecords_ extracts rows per fish and skips empty fish', () => {
  const records = gs.parseRecords_(html);
  const byFish = {};
  records.forEach((r) => (byFish[r.fish] = (byFish[r.fish] || 0) + 1));
  assert.deepEqual(byFish, { 'Albino barbel': 5, 'Asian Smelt': 5, 'Common Carp': 5 });
});

test('parseRecords_ maps fields for the header (rank 1) row', () => {
  const carp = gs.parseRecords_(html).filter((r) => r.fish === 'Common Carp');
  assert.deepEqual({ ...carp[0] }, {
    fish: 'Common Carp',
    rank: 1,
    weight_g: 39867,
    location: 'The Amber Lake',
    bait: 'Nordic Esterberry 20; Blackcurrant 25',
    player: 'RUI XING',
    date: '2026-09-28',
  });
  assert.deepEqual([...carp.map((r) => r.rank)], [1, 2, 3, 4, 5]);
});

test('parseRecords_ handles gram weights', () => {
  const smelt = gs.parseRecords_(html).find((r) => r.fish === 'Asian Smelt' && r.rank === 1);
  assert.equal(smelt.weight_g, 297);
});

test('toGrams_ converts kg and g with nbsp', () => {
  assert.equal(gs.toGrams_('6.875 kg'), 6875);
  assert.equal(gs.toGrams_('587 g'), 587);
  assert.equal(gs.toGrams_('12 kg'), 12000);
  assert.equal(gs.toGrams_('n/a'), null);
});

test('toIsoDate_ converts dd.mm.yy', () => {
  assert.equal(gs.toIsoDate_('27.09.26'), '2026-09-27');
  assert.equal(gs.toIsoDate_(' 01.01.27 '), '2027-01-01');
});

test('decodeHtml_ decodes common entities', () => {
  assert.equal(gs.decodeHtml_('Crab &amp; Fish &quot;x&quot; &#039;y&#039; &#1056;'), 'Crab & Fish "x" \'y\' Р');
});

test('jhash_ matches the value computed by the site JS', () => {
  assert.equal(gs.jhash_(591), 81);
});

test('fixedEncodeURIComponent_ also escapes parentheses', () => {
  assert.equal(gs.fixedEncodeURIComponent_('a (b)'), 'a%20%28b%29');
});

test('toIsoDate_ accepts the site\'s unpadded day and month', () => {
  assert.equal(gs.toIsoDate_('5.10.26'), '2026-10-05');
  assert.equal(gs.toIsoDate_('5.1.27'), '2027-01-05');
  assert.equal(gs.toIsoDate_('27.09.26'), '2026-09-27');
  assert.equal(gs.toIsoDate_('2026-10-05'), '2026-10-05'); // already normalised
});
