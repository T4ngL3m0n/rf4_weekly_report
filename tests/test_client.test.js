const test = require('node:test');
const assert = require('node:assert/strict');
const { loadClient } = require('./load_gs');

const c = loadClient();
const plain = (x) => JSON.parse(JSON.stringify(x));

const records = [
  { f: 'Grass Carp', w: 47747, l: 'Bear Lake', b: 'Banana 20 Pop-Up; Banana Flavor Yellow', p: 'NeZoXox', d: '2026-09-27', fs: 1000, ls: 9000, r: 1 },
  { f: 'Albino Grass Carp', w: 11491, l: 'Bear Lake', b: 'Banana 20 Pop-Up; Banana Flavor Yellow', p: 'Shytnik.', d: '2026-09-27', fs: 2000, ls: 5000, r: 1 },
  { f: 'Common Carp', w: 39867, l: 'The Amber Lake', b: 'Nordic Esterberry 20; Blackcurrant 25', p: 'RUI XING', d: '2026-09-28', fs: 3000, ls: 9000, r: 2 },
  { f: 'Tench', w: 587, l: 'Mosquito Lake', b: 'Red compost worm', p: 'x', d: '2026-09-28', fs: 4000, ls: 4000, r: 5 },
  { f: 'Perch', w: 900, l: 'Mosquito Lake', b: 'Nightcrawler; Red compost worm', p: 'y', d: '2026-09-28', fs: 5000, ls: 9000, r: 3 },
];
const none = { fish: '', bait: '', player: '', location: '', from: null, to: null, onBoardOnly: false };
const names = (rs) => rs.map((r) => r.f);

test('fmtTime renders GMT+8', () => {
  assert.equal(c.fmtTime(Date.parse('2026-09-28T14:05:00Z')), '09-28 22:05');
  assert.equal(c.fmtTime(null), '');
});

test('fmtWeight and fmtDuration', () => {
  assert.equal(c.fmtWeight(39867), '39.867 kg');
  assert.equal(c.fmtWeight(587), '587 g');
  assert.equal(c.fmtDuration(45 * 60000), '45m');
  assert.equal(c.fmtDuration((3 * 60 + 20) * 60000), '3h 20m');
  assert.equal(c.fmtDuration((2 * 24 + 5) * 3600000), '2d 5h');
});

test('parseLocalInput reads datetime-local as GMT+8', () => {
  assert.equal(c.parseLocalInput('2026-09-28T22:05'), Date.parse('2026-09-28T14:05:00Z'));
  assert.equal(c.parseLocalInput(''), null);
});

test('fish filter: contains vs quoted exact', () => {
  assert.deepEqual(names(c.filterRecords(records, { ...none, fish: 'carp' })), ['Grass Carp', 'Albino Grass Carp', 'Common Carp']);
  assert.deepEqual(names(c.filterRecords(records, { ...none, fish: c.exact('Grass Carp') })), ['Grass Carp']);
});

test('bait filter: quoted exact matches any double-hook component', () => {
  assert.deepEqual(names(c.filterRecords(records, { ...none, bait: 'worm' })), ['Tench', 'Perch']);
  assert.deepEqual(names(c.filterRecords(records, { ...none, bait: c.exact('red compost worm') })), ['Tench', 'Perch']);
  assert.deepEqual(names(c.filterRecords(records, { ...none, bait: c.exact('Worm') })), []);
});

test('location, first_seen range and on-board filters', () => {
  assert.deepEqual(names(c.filterRecords(records, { ...none, location: 'Bear Lake' })), ['Grass Carp', 'Albino Grass Carp']);
  assert.deepEqual(names(c.filterRecords(records, { ...none, from: 2000, to: 4000 })), ['Albino Grass Carp', 'Common Carp', 'Tench']);
  // Scale last_seen to minutes so the gaps exceed the 60s on-board tolerance.
  const minutes = records.map((r) => ({ ...r, ls: r.ls * 60000 }));
  assert.deepEqual(names(c.filterRecords(minutes, { ...none, onBoardOnly: true }, 9000 * 60000)), ['Grass Carp', 'Common Carp', 'Perch']);
});

test('sortRecords by weight desc and duration', () => {
  assert.deepEqual(names(c.sortRecords(records, 'weight', true)), ['Grass Carp', 'Common Carp', 'Albino Grass Carp', 'Perch', 'Tench']);
  assert.equal(c.sortRecords(records, 'duration', true)[0].f, 'Grass Carp');
});

test('summarizeByBait splits double hooks and lists fish per bait', () => {
  const s = plain(c.summarizeByBait(records));
  const worm = s.find((g) => g.bait === 'Red compost worm');
  assert.equal(worm.count, 2);
  assert.equal(worm.maxWeight, 900);
  assert.deepEqual(worm.fish, [{ name: 'Perch', count: 1 }, { name: 'Tench', count: 1 }]);
  assert.equal(s[0].count, 2);
});

test('summarizeByBait counts a bait once per record even if used on both hooks', () => {
  const s = plain(c.summarizeByBait([{ ...records[3], b: 'Worm; Worm' }]));
  assert.deepEqual(s.map((g) => [g.bait, g.count]), [['Worm', 1]]);
});

test('summarizeByFish aggregates baits and locations', () => {
  const s = plain(c.summarizeByFish(records));
  const grass = s.find((g) => g.fish === 'Grass Carp');
  assert.equal(grass.maxWeight, 47747);
  assert.deepEqual(grass.baits.map((b) => b.name), ['Banana 20 Pop-Up', 'Banana Flavor Yellow']);
  assert.deepEqual(grass.locations, [{ name: 'Bear Lake', count: 1 }]);
});

test('esc neutralises HTML from player names', () => {
  assert.equal(c.esc('<img src=x onerror="a">&\''), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
});

test('isOnBoardAt uses each record region last poll when given a map', () => {
  const lp = { GL: 10 * 60000, RU: 5 * 60000 };
  assert.equal(c.isOnBoardAt({ g: 'GL', ls: 10 * 60000 }, lp), true);
  assert.equal(c.isOnBoardAt({ g: 'RU', ls: 5 * 60000 }, lp), true); // RU's last poll was earlier
  assert.equal(c.isOnBoardAt({ g: 'GL', ls: 5 * 60000 }, lp), false);
  assert.equal(c.isOnBoardAt({ g: 'JP', ls: 5 * 60000 }, lp), false);
  assert.equal(c.isOnBoardAt({ ls: 5 * 60000 }, 5 * 60000), true);
});

test('sortRecords by region', () => {
  const rs = [{ g: 'RU', f: 'a' }, { g: 'CN', f: 'b' }, { g: 'GL', f: 'c' }];
  assert.deepEqual(c.sortRecords(rs, 'region', false).map((r) => r.g), ['CN', 'GL', 'RU']);
});

test('filterRecords region filter keeps only listed regions', () => {
  const rs = [{ ...records[0], g: 'RU' }, { ...records[1], g: 'CN' }, { ...records[2], g: 'GL' }];
  assert.deepEqual(names(c.filterRecords(rs, { ...none, regions: ['RU', 'GL'] })), ['Grass Carp', 'Common Carp']);
  assert.deepEqual(names(c.filterRecords(rs, { ...none, regions: [] })), []);
  assert.equal(c.filterRecords(rs, { ...none, regions: null }).length, 3);
});

test('summarizeByBait counts regions per bait', () => {
  const rs = [
    { ...records[3], g: 'RU' },
    { ...records[4], g: 'RU' },
    { ...records[3], g: 'CN' },
  ];
  const worm = plain(c.summarizeByBait(rs)).find((g) => g.bait === 'Red compost worm');
  assert.deepEqual(worm.regions, [{ name: 'RU', count: 2 }, { name: 'CN', count: 1 }]);
});

test('summarizeByBait without region tags has no regions', () => {
  assert.deepEqual(plain(c.summarizeByBait([records[3]]))[0].regions, []);
});

// --- fish names, trophies, map order ---
const fc = loadClient({
  mapInfo: [
    { en: 'Mosquito Lake', zh: '克馬羚諾也湖' }, { en: 'Elk Lake', zh: '埃爾克湖' },
    { en: 'Copper lake', zh: '銅湖' }, { en: 'Norwegian Sea', zh: '挪威海' },
  ],
  fishInfo: {
    'Grass Carp': { zh: '草魚', t: 30000, s: 45000 },
    'Common Carp': { zh: '鯉魚', t: 25000, s: 35000 },
    'Common Minnow': { zh: '湖鱥', t: 100, s: 160 },
    'Lake Minnow': { zh: '湖鱥', t: 100, s: 160 },
  },
});

test('fishName shows Chinese for zh and falls back to English', () => {
  assert.equal(fc.fishName('Grass Carp', 'zh'), '草魚');
  assert.equal(fc.fishName('Grass Carp', 'en'), 'Grass Carp');
  assert.equal(fc.fishName('Unknown Fish', 'zh'), 'Unknown Fish');
  assert.equal(fc.fishName('constructor', 'zh'), 'constructor'); // no prototype lookups
});

test('trophyLevel thresholds are inclusive', () => {
  assert.equal(fc.trophyLevel('Grass Carp', 29999), 0);
  assert.equal(fc.trophyLevel('Grass Carp', 30000), 1);
  assert.equal(fc.trophyLevel('Grass Carp', 44999), 1);
  assert.equal(fc.trophyLevel('Grass Carp', 45000), 2);
  assert.equal(fc.trophyLevel('Unknown Fish', 99999), null);
});

test('fish filter matches Chinese names, contains and quoted exact', () => {
  const rs = [
    { f: 'Grass Carp', w: 1, b: '', p: '', l: '' },
    { f: 'Common Carp', w: 1, b: '', p: '', l: '' },
    { f: 'Common Minnow', w: 1, b: '', p: '', l: '' },
    { f: 'Lake Minnow', w: 1, b: '', p: '', l: '' },
  ];
  const f = (fish) => names(fc.filterRecords(rs, { ...none, fish }));
  assert.deepEqual(f('草'), ['Grass Carp']);
  assert.deepEqual(f('carp'), ['Grass Carp', 'Common Carp']);
  assert.deepEqual(f('"鯉魚"'), ['Common Carp']);
  // A shared Chinese name matches both fish; clicks use the English name to stay exact.
  assert.deepEqual(f('"湖鱥"'), ['Common Minnow', 'Lake Minnow']);
  assert.deepEqual(f('"Lake Minnow"'), ['Lake Minnow']);
});

test('trophyOnly keeps trophies and super trophies, drops unknown fish', () => {
  const rs = [
    { f: 'Grass Carp', w: 29999, b: '', p: '', l: '' },
    { f: 'Grass Carp', w: 30000, b: '', p: '', l: '' },
    { f: 'Grass Carp', w: 50000, b: '', p: '', l: '' },
    { f: 'Unknown Fish', w: 99999, b: '', p: '', l: '' },
  ];
  assert.deepEqual(fc.filterRecords(rs, { ...none, trophyOnly: true }).map((r) => r.w), [30000, 50000]);
});

test('maps sort in game order, unknown maps last alphabetically', () => {
  const maps = ['Norwegian Sea', 'Zeta Pond', 'Mosquito Lake', 'Alpha Pond', 'copper lake', 'Elk Lake'];
  assert.deepEqual([...maps].sort(fc.compareMaps), ['Mosquito Lake', 'Elk Lake', 'copper lake', 'Norwegian Sea', 'Alpha Pond', 'Zeta Pond']);
  assert.equal(fc.mapIndex('Unknown'), fc.MAP_ORDER.length);
});

test('MAP_ORDER has no duplicates', () => {
  const lower = fc.MAP_ORDER.map((m) => m.toLowerCase());
  assert.equal(new Set(lower).size, lower.length);
});

test('sortRecords by location follows map order; by fish follows display language', () => {
  const rs = [
    { f: 'Common Carp', l: 'Norwegian Sea' },
    { f: 'Grass Carp', l: 'Mosquito Lake' },
    { f: 'Common Minnow', l: 'Copper lake' },
  ];
  assert.deepEqual(fc.sortRecords(rs, 'location', false).map((r) => r.l), ['Mosquito Lake', 'Copper lake', 'Norwegian Sea']);
  assert.deepEqual(fc.sortRecords(rs, 'fish', false, 'en').map((r) => r.f), ['Common Carp', 'Common Minnow', 'Grass Carp']);
  const zh = fc.sortRecords(rs, 'fish', false, 'zh').map((r) => fc.fishName(r.f, 'zh'));
  assert.deepEqual(zh, [...zh].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
});

test('summarizeByFish lists locations in map order', () => {
  const rs = [
    { f: 'Pike', w: 1, b: 'x', l: 'Norwegian Sea' },
    { f: 'Pike', w: 1, b: 'x', l: 'Norwegian Sea' },
    { f: 'Pike', w: 1, b: 'x', l: 'Mosquito Lake' },
  ];
  assert.deepEqual(plain(fc.summarizeByFish(rs))[0].locations.map((l) => l.name), ['Mosquito Lake', 'Norwegian Sea']);
});

test('client works without FishData / MapData loaded', () => {
  const bare = loadClient({ fishInfo: null, mapInfo: null });
  assert.equal(bare.mapName('Norwegian Sea', 'zh'), 'Norwegian Sea');
  assert.deepEqual(['Zeta', 'Alpha'].sort(bare.compareMaps), ['Alpha', 'Zeta']);
  assert.equal(bare.fishName('Grass Carp', 'zh'), 'Grass Carp');
  assert.equal(bare.trophyLevel('Grass Carp', 1e9), null);
});

test('generated FishData covers every fish in the sample page fixture', () => {
  const real = loadClient();
  const { loadGs } = require('./load_gs');
  const html = require('fs').readFileSync(require('path').join(__dirname, 'fixtures', 'weekly_records_sample.html'), 'utf8');
  for (const r of loadGs().parseRecords_(html)) assert.notEqual(real.trophyLevel(r.fish, r.weight_g), null, r.fish);
});

test('mapName shows Chinese for zh, matching case-insensitively', () => {
  assert.equal(fc.mapName('Copper lake', 'zh'), '銅湖');
  assert.equal(fc.mapName('Copper Lake', 'zh'), '銅湖');
  assert.equal(fc.mapName('Copper lake', 'en'), 'Copper lake');
  assert.equal(fc.mapName('Unknown Pond', 'zh'), 'Unknown Pond');
});

test('fish lookup ignores capitalisation differences between the CSV and the page', () => {
  const c2 = loadClient({ fishInfo: { 'Black Sea Trout': { zh: '隆頭鱒', t: 14000, s: 20000 } }, mapInfo: null });
  assert.equal(c2.fishName('Black Sea trout', 'zh'), '隆頭鱒');
  assert.equal(c2.trophyLevel('Black Sea trout', 20000), 2);
});

const officialNames = (file) =>
  require('fs').readFileSync(require('path').join(__dirname, 'fixtures', file), 'utf8').split('\n').filter(Boolean);

test('FishData covers every fish on the official records page', () => {
  const real = loadClient();
  const missing = officialNames('official_fish_names.txt').filter((n) => !real.fishInfo(n));
  assert.deepEqual(missing, [], 'fish missing from rf4_冠_重量_中英.csv (or misspelt)');
});

test('MapData covers every map on the official records page, with a Chinese name', () => {
  const real = loadClient();
  const missing = officialNames('official_map_names.txt').filter((n) => real.mapName(n, 'zh') === n);
  assert.deepEqual(missing, [], 'maps missing from rf4_地圖_中英.csv (or misspelt)');
});

// --- folding GL (world board) duplicates in the ALL view ---
const base = { f: 'Common Carp', w: 39867, l: 'The Amber Lake', b: 'Boilie', p: 'RUI XING', d: '2026-10-05' };

test('foldGlobalDuplicates keeps one row per record, tagged with the world board', () => {
  const out = plain(c.foldGlobalDuplicates([
    { ...base, g: 'CN', r: 1, fs: 2000, ls: 9000 },
    { ...base, g: 'GL', r: 3, fs: 1000, ls: 8000 },
    { ...base, p: 'other', g: 'RU', r: 2, fs: 5000, ls: 6000 },
  ]));
  assert.equal(out.length, 2);
  const cn = out.find((r) => r.g === 'CN');
  assert.deepEqual({ gl: cn.gl, glr: cn.glr, r: cn.r, fs: cn.fs, ls: cn.ls }, { gl: true, glr: 3, r: 1, fs: 1000, ls: 9000 });
  assert.equal(out.find((r) => r.g === 'RU').gl, undefined);
});

test('foldGlobalDuplicates keeps a GL record with no regional twin', () => {
  const out = plain(c.foldGlobalDuplicates([{ ...base, g: 'GL', r: 4, fs: 1, ls: 2 }]));
  assert.deepEqual(out.map((r) => [r.g, r.gl, r.glr]), [['GL', true, 4]]);
});

test('foldGlobalDuplicates does not mutate its input', () => {
  const input = [{ ...base, g: 'CN', r: 1, fs: 2, ls: 3 }, { ...base, g: 'GL', r: 3, fs: 1, ls: 4 }];
  c.foldGlobalDuplicates(input);
  assert.equal(input[0].gl, undefined);
  assert.equal(input[0].fs, 2);
});

test('foldGlobalDuplicates handles missing timestamps', () => {
  const out = plain(c.foldGlobalDuplicates([{ ...base, g: 'CN', r: 1, fs: null, ls: null }, { ...base, g: 'GL', r: 2, fs: 7, ls: null }]));
  assert.equal(out[0].fs, 7);
  assert.equal(out[0].ls, null);
});

test('region filter: GL admits records that were on the world board', () => {
  const rs = [
    { ...base, g: 'CN', gl: true },
    { ...base, p: 'b', g: 'CN' },
    { ...base, p: 'c', g: 'RU' },
  ];
  const ps = (regions) => c.filterRecords(rs, { ...none, regions }).map((r) => r.p);
  assert.deepEqual(ps(['GL']), ['RUI XING']);
  assert.deepEqual(ps(['CN']), ['RUI XING', 'b']);
  assert.deepEqual(ps(['RU']), ['c']);
});

test('summarizeByBait counts a folded record once, plus a GL chip', () => {
  const s = plain(c.summarizeByBait([{ ...base, g: 'CN', gl: true }, { ...base, p: 'b', g: 'CN' }]));
  assert.equal(s[0].count, 2);
  assert.deepEqual(s[0].regions, [{ name: 'CN', count: 2 }, { name: 'GL', count: 1 }]);
});

test('summarizeByFish counts a folded record once', () => {
  const folded = c.foldGlobalDuplicates([{ ...base, g: 'CN', r: 1 }, { ...base, g: 'GL', r: 2 }]);
  const s = plain(c.summarizeByFish(folded));
  assert.equal(s[0].count, 1);
  assert.deepEqual(s[0].baits, [{ name: 'Boilie', count: 1 }]);
});

test('fmtThreshold drops padding zeros', () => {
  assert.equal(fc.fmtThreshold(8000), '8 kg');
  assert.equal(fc.fmtThreshold(2500), '2.5 kg');
  assert.equal(fc.fmtThreshold(5500), '5.5 kg');
  assert.equal(fc.fmtThreshold(270), '270 g');
  assert.equal(fc.fmtThreshold(null), '');
});

test('trophyTable searches English and Chinese, quoted for exact', () => {
  const en = (q, lang = 'zh') => [...fc.trophyTable(q, lang)].map((f) => f.en);
  assert.deepEqual(en('carp', 'en'), ['Common Carp', 'Grass Carp']);
  assert.deepEqual(en('草'), ['Grass Carp']);
  assert.deepEqual(en('"湖鱥"').sort(), ['Common Minnow', 'Lake Minnow']);
  assert.deepEqual(en('nothing-like-this'), []);
  assert.equal(fc.trophyTable('', 'zh').length, 4);
  assert.deepEqual(plain(fc.trophyTable('"Grass Carp"', 'zh')), [{ en: 'Grass Carp', zh: '草魚', t: 30000, s: 45000 }]);
});

test('trophyTable sorts by the displayed language', () => {
  assert.deepEqual([...fc.trophyTable('', 'en')].map((f) => f.en), ['Common Carp', 'Common Minnow', 'Grass Carp', 'Lake Minnow']);
});

test('trophyTable is empty without FishData', () => {
  assert.deepEqual([...loadClient({ fishInfo: null, mapInfo: null }).trophyTable('', 'zh')], []);
});
