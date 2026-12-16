// Runs the real Index.html page script against a minimal fake DOM and a fake
// google.script.run whose calls are queued, so tests control when (and in which
// order) server responses arrive.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'apps_script');
const { scriptBody } = require('./load_gs');
// The page includes FishData and MapData before Client.
const CLIENT_JS = scriptBody('FishData.html') + '\n' + scriptBody('MapData.html') + '\n' + scriptBody('Client.html');
const PAGE_JS = [...fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).pop();

const REGIONS = ['GL', 'RU', 'DE', 'US', 'FR', 'CN', 'PL', 'KR', 'JP', 'EN', 'ID'];

function classList() {
  const set = new Set();
  return {
    set,
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    toggle: (c, on) => ((on === undefined ? !set.has(c) : on) ? set.add(c) : set.delete(c)),
    contains: (c) => set.has(c),
  };
}

function boot(server, { storage = {} } = {}) {
  const els = {};
  const el = (id) =>
    els[id] ||
    (els[id] = {
      id, value: '', innerHTML: '', textContent: '', className: '', hidden: false, checked: false, type: 'text', open: true,
      listeners: {}, dataset: {}, classList: classList(),
      addEventListener(t, f) { this.listeners[t] = f; },
      querySelector: () => null,
      insertAdjacentHTML() {},
    });
  const queue = [];
  const calls = [];
  const run = () => {
    let ok = () => {};
    let fail = () => {};
    const r = new Proxy({}, {
      get: (_, name) => {
        if (name === 'withSuccessHandler') return (f) => ((ok = f), r);
        if (name === 'withFailureHandler') return (f) => ((fail = f), r);
        return (...args) => {
          calls.push([name, ...args]);
          queue.push(() => {
            try { ok(server[name](...args)); } catch (e) { fail(e); }
          });
        };
      },
    });
    return r;
  };
  const body = { classList: classList() };
  const docListeners = {};
  const tabs = ['list', 'bait', 'fish', 'trophy'].map((view) => ({
    dataset: { view }, listeners: {}, classList: classList(),
    addEventListener(t, f) { this.listeners[t] = f; },
  }));
  const attrs = {};
  const documentElement = {
    attrs,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => (attrs[k] = String(v)),
    removeAttribute: (k) => delete attrs[k],
  };
  const ctx = {
    document: {
      documentElement,
      getElementById: el,
      querySelectorAll: (sel) => (sel === '.tabs button' ? tabs : []),
      addEventListener: (t, f) => (docListeners[t] = f),
      body,
    },
    window: { matchMedia: () => ({ matches: false }) },
    localStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => (storage[k] = v) },
    setTimeout, clearTimeout,
    google: { script: { get run() { return run(); } } },
  };
  vm.createContext(ctx);
  vm.runInContext(CLIENT_JS + '\n' + PAGE_JS, ctx);
  const page = {
    els, calls, body, storage, htmlAttrs: attrs,
    /** Deliver queued responses; n limits how many. */
    flush(n = Infinity) {
      while (queue.length && n-- > 0) queue.shift()();
    },
    pending: () => queue.length,
    change(id, value) {
      el(id).value = value;
      el(id).listeners.change();
    },
    click(id) { el(id).listeners.click(); },
    tab(view) { tabs.find((t) => t.dataset.view === view).listeners.click(); },
    /** Click an element carrying data-* attributes, optionally inside a bait-stats row. */
    clickData(dataset, { rowBait = null } = {}) {
      const target = {
        dataset,
        closest(sel) {
          if (sel === 'tr') return rowBait ? { querySelector: (q) => (q === '.link[data-bait]' ? rowBaitEl : null) } : null;
          const attrs = [...sel.matchAll(/\[data-([a-z]+)\]/g)].map((m) => m[1]);
          return attrs.some((a) => a in dataset) ? target : null;
        },
      };
      const rowBaitEl = rowBait ? { dataset: { bait: rowBait } } : null;
      docListeners.click({ target });
    },
    toggleRegion(region, checked) {
      el('f-regions-box').listeners.change({ target: { value: region, checked } });
    },
    value: (id) => el(id).value,
    status: () => el('status').textContent || el('status').innerHTML,
    list: () => el('list-body').innerHTML,
    /** Record loads the server performed, whichever call asked for them. */
    recordCalls: () => server.loads,
  };
  return page;
}

const rec = (region) => ({ f: 'Pike', w: 1000, l: 'Lake', b: 'Spoon', p: 'player-' + region, d: '2026-09-28', fs: 1000, ls: 5000, r: 1 });

/**
 * Fake server. getPageData mirrors the real one: a single region is answered in full;
 * for ALL only regions listed in `serverCached` are returned and the rest are missing.
 * Every record load (direct or inside getPageData) is logged in `loads`.
 */
function server(overrides = {}, { serverCached = [] } = {}) {
  const srv = {
    loads: [],
    getRegions: () => REGIONS,
    getWeeks: () => ['2026-09-28', '2026-09-21'],
    getRecords: (week, region) => ({ week, region, records: [rec(region)], lastPoll: 5000 }),
    ...overrides,
  };
  const load = srv.getRecords;
  srv.getRecords = (week, region) => (srv.loads.push([week, region]), load(week, region));
  srv.getPageData = (region, week, need) => {
    const all = region === 'ALL';
    const weeks = srv.getWeeks(all ? 'GL' : region);
    if (weeks.length === 0) return { weeks, week: null, results: {}, missing: [] };
    const chosen = weeks.includes(week) ? week : weeks[0];
    const regions = all ? REGIONS : [region];
    const wanted = chosen === week && Array.isArray(need) ? regions.filter((r) => need.includes(r)) : regions;
    const results = {};
    const missing = [];
    wanted.forEach((r) => {
      if (!all || serverCached.includes(r)) results[r] = srv.getRecords(chosen, r);
      else missing.push(r);
    });
    return { weeks, week: chosen, results, missing };
  };
  return srv;
}

test('initial load shows GL records', () => {
  const page = boot(server());
  page.flush();
  assert.match(page.list(), /player-GL/);
  assert.match(page.status(), /共 1 筆/);
});

test('switching region replaces the list with that region', () => {
  const page = boot(server());
  page.flush();
  page.change('region', 'RU');
  page.flush();
  assert.match(page.list(), /player-RU/);
  assert.doesNotMatch(page.list(), /player-GL/);
  assert.equal(page.storage['rf4.region'], 'RU');
});

test('ALL loads every region in parallel and merges with a region tag', () => {
  const page = boot(server());
  page.flush();
  page.change('region', 'ALL');
  page.flush(1); // getPageData: nothing cached on the server
  assert.equal(page.pending(), 10); // the rest requested at once (GL already in the client cache)
  page.flush();
  for (const r of REGIONS) assert.match(page.list(), new RegExp('player-' + r));
  assert.match(page.status(), /共 11 筆/);
  assert.ok(page.body.classList.contains('all-regions'));
  assert.match(page.list(), /col-region" data-label="區域"><span title="RU">俄羅斯</);
});

test('ALL shows progress and a spinner while regions arrive', () => {
  const page = boot(server(), { storage: { 'rf4.region': 'ALL' } });
  page.flush(2); // getRegions, getPageData
  page.flush(3);
  assert.match(page.status(), /spinner/);
  assert.match(page.status(), /載入中 3\/11/);
  assert.ok(page.body.classList.contains('is-loading'));
  page.flush();
  assert.ok(!page.body.classList.contains('is-loading'));
});

test('responses for a replaced load are ignored', () => {
  const page = boot(server(), { storage: { 'rf4.region': 'ALL' } });
  page.flush(2); // getRegions, getPageData -> 11 getRecords queued
  page.flush(4);
  page.change('region', 'RU');
  page.flush(); // the 7 remaining ALL responses arrive late, then getPageData for RU
  assert.match(page.list(), /player-RU/);
  assert.doesNotMatch(page.list(), /player-GL/);
  assert.match(page.status(), /共 1 筆/);
});

test('switching back to a loaded region is served from the client cache', () => {
  const page = boot(server());
  page.flush();
  page.change('region', 'RU');
  page.flush();
  const before = page.recordCalls().length;
  page.change('region', 'GL');
  page.flush();
  assert.equal(page.recordCalls().length, before);
  assert.match(page.list(), /player-GL/);
});

test('reload clears the client cache', () => {
  const page = boot(server());
  page.flush();
  const before = page.recordCalls().length;
  page.click('reload');
  page.flush();
  assert.equal(page.recordCalls().length, before + 1);
});

test('a failing region in ALL is reported while the rest are shown', () => {
  const page = boot(server({
    getRecords: (week, region) => {
      if (region === 'JP') throw new Error('boom');
      return { week, region, records: [rec(region)], lastPoll: 5000 };
    },
  }), { storage: { 'rf4.region': 'ALL' } });
  page.flush();
  assert.match(page.status(), /共 10 筆/);
  assert.match(page.status(), /日本 載入失敗/);
  assert.match(page.list(), /player-RU/);
});

test('ALL asks getPageData for ALL, which reads weeks from GL', () => {
  const srv = server();
  const weeksFor = [];
  const getWeeks = srv.getWeeks;
  srv.getWeeks = (r) => (weeksFor.push(r), getWeeks(r));
  const page = boot(srv, { storage: { 'rf4.region': 'ALL' } });
  page.flush();
  assert.equal(page.calls.find((c) => c[0] === 'getPageData')[1], 'ALL');
  assert.deepEqual(weeksFor, ['GL']);
});

test('a single region loads with one server call after the regions', () => {
  const page = boot(server());
  page.flush();
  assert.deepEqual(page.calls.map((c) => c[0]), ['getRegions', 'getPageData']);
  assert.match(page.list(), /player-GL/);
});

test('ALL takes server-cached regions from getPageData and fetches only the rest', () => {
  const page = boot(server({}, { serverCached: REGIONS.filter((r) => r !== 'JP') }), { storage: { 'rf4.region': 'ALL' } });
  page.flush();
  assert.deepEqual(page.calls.filter((c) => c[0] === 'getRecords').map((c) => c[2]), ['JP']);
  assert.match(page.status(), /共 11 筆/);
});

test('changing week in ALL batches through getPageData before falling back to getRecords', () => {
  const page = boot(server({}, { serverCached: REGIONS }), { storage: { 'rf4.region': 'ALL' } });
  page.flush();
  page.change('week', '2026-09-21');
  page.flush();
  assert.equal(page.calls.filter((c) => c[0] === 'getRecords').length, 0);
  assert.deepEqual(page.calls.at(-1).slice(0, 3), ['getPageData', 'ALL', '2026-09-21']);
  assert.match(page.status(), /共 11 筆/);
});

test('switching back to a region keeps its week and does not resend cached records', () => {
  const page = boot(server());
  page.flush();
  page.change('week', '2026-09-21');
  page.flush();
  page.change('region', 'RU');
  page.flush();
  page.change('region', 'GL');
  page.flush();
  assert.equal(page.value('week'), '2026-09-21');
  assert.equal(JSON.stringify(page.calls.at(-1)), JSON.stringify(['getPageData', 'GL', '2026-09-21', []]));
});

function allLoaded() {
  const page = boot(server(), { storage: { 'rf4.region': 'ALL' } });
  page.flush();
  return page;
}

test('ALL mode renders a region checkbox per region, all ticked', () => {
  const page = allLoaded();
  const box = page.els['f-regions-box'].innerHTML;
  for (const r of REGIONS) assert.match(box, new RegExp(`value="${r}" checked`));
});

test('unticking a region removes its records; ticking brings them back', () => {
  const page = allLoaded();
  page.toggleRegion('RU', false);
  assert.doesNotMatch(page.list(), /player-RU/);
  assert.match(page.list(), /player-CN/);
  page.toggleRegion('RU', true);
  assert.match(page.list(), /player-RU/);
});

test('none / all buttons', () => {
  const page = allLoaded();
  page.clickData({ regions: 'none' });
  assert.match(page.list(), /沒有符合的紀錄/);
  page.clickData({ regions: 'all' });
  assert.match(page.list(), /player-ID/);
});

test('bait stats show regions; clicking a region chip filters to that region and bait', () => {
  const page = allLoaded();
  page.tab('bait');
  assert.match(page.els['bait-body'].innerHTML, /data-region="RU" title="RU">俄羅斯<b>1<\/b>/);
  page.clickData({ region: 'RU' }, { rowBait: 'Spoon' });
  assert.equal(page.value('f-bait'), '"Spoon"');
  assert.match(page.list(), /player-RU/);
  assert.doesNotMatch(page.list(), /player-CN/);
  assert.match(page.els['f-regions-box'].innerHTML, /value="RU" checked/);
  assert.doesNotMatch(page.els['f-regions-box'].innerHTML, /value="CN" checked/);
});

test('clear resets the region filter to all regions', () => {
  const page = allLoaded();
  page.toggleRegion('RU', false);
  page.click('clear');
  assert.match(page.list(), /player-RU/);
});

test('the region filter does not apply in single-region mode', () => {
  const page = allLoaded();
  page.toggleRegion('RU', false);
  page.change('region', 'RU');
  page.flush();
  assert.match(page.list(), /player-RU/);
});

test('theme button cycles auto -> light -> dark -> auto and remembers the choice', () => {
  const page = boot(server());
  page.flush();
  assert.match(page.els.theme.textContent, /自動/);
  page.click('theme');
  assert.equal(page.htmlAttrs['data-theme'], 'light');
  assert.equal(page.storage['rf4.theme'], 'light');
  page.click('theme');
  assert.equal(page.htmlAttrs['data-theme'], 'dark');
  assert.match(page.els.theme.textContent, /深色/);
  page.click('theme');
  assert.equal(page.htmlAttrs['data-theme'], undefined);
  assert.equal(page.storage['rf4.theme'], 'auto');
});

test('the head script applies a saved theme before first paint', () => {
  const html = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
  const head = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  for (const [saved, expected] of [['dark', 'dark'], ['light', 'light'], ['auto', undefined], ['bogus', undefined]]) {
    const attrs = {};
    const ctx = {
      document: { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } },
      localStorage: { getItem: () => saved },
    };
    vm.createContext(ctx);
    vm.runInContext(head, ctx);
    assert.equal(attrs['data-theme'], expected, saved);
  }
});

test('CSS defines dark tokens for both the OS preference and the forced theme', () => {
  const css = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
  assert.match(css, /prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)/);
  assert.match(css, /:root\[data-theme="dark"\]\s*\{/);
});

const fishServer = () => server({
  getRecords: (week, region) => ({
    week, region, lastPoll: 5000,
    records: [
      { f: 'Common Carp', w: 39867, l: 'Norwegian Sea', b: 'Boilie', p: 'big', d: '2026-09-28', fs: 1000, ls: 5000, r: 1 },
      { f: 'Common Carp', w: 1000, l: 'Mosquito Lake', b: 'Worm', p: 'small', d: '2026-09-28', fs: 2000, ls: 5000, r: 5 },
    ],
  }),
});

test('fish names default to Chinese with English on hover; toggle switches and is remembered', () => {
  const page = boot(fishServer());
  page.flush();
  assert.match(page.list(), /data-fish="Common Carp" title="Common Carp">普通鯉魚</);
  assert.equal(page.els.lang.textContent, '中');
  page.click('lang');
  assert.equal(page.storage['rf4.lang'], 'en');
  assert.match(page.list(), /data-fish="Common Carp" title="普通鯉魚">Common Carp</);
});

test('trophy badge marks records at or above the trophy weight', () => {
  const page = boot(fishServer());
  page.flush();
  const rows = page.list().split('<tr>').slice(1);
  const big = rows.find((r) => r.includes('big'));
  const small = rows.find((r) => r.includes('small'));
  assert.match(big, /class="tb t[12]"/);
  assert.doesNotMatch(small, /class="tb/);
});

test('trophy checkbox shows only trophies', () => {
  const page = boot(fishServer());
  page.flush();
  page.els['f-trophy'].checked = true;
  page.els['f-trophy'].listeners.input();
  return new Promise((resolve) => setTimeout(() => {
    assert.match(page.list(), /big/);
    assert.doesNotMatch(page.list(), /small/);
    resolve();
  }, 250)); // filter input is debounced 200 ms
});

test('location dropdown follows the in-game map order', () => {
  const page = boot(fishServer());
  page.flush();
  const opts = [...page.els['f-location'].innerHTML.matchAll(/<option value="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(opts, ['Mosquito Lake', 'Norwegian Sea']);
});

test('map names follow the language toggle in the list and the location dropdown', () => {
  const page = boot(fishServer());
  page.flush();
  assert.match(page.list(), /data-label="地點" title="Norwegian Sea">挪威海</);
  assert.match(page.els['f-location'].innerHTML, /<option value="Norwegian Sea">挪威海<\/option>/);
  page.click('lang');
  assert.match(page.list(), /data-label="地點" title="挪威海">Norwegian Sea</);
  assert.match(page.els['f-location'].innerHTML, /<option value="Norwegian Sea">Norwegian Sea<\/option>/);
});

test('ALL view shows a world-board record once, on its home region, with a 全球 badge', () => {
  const same = { f: 'Common Carp', w: 39867, l: 'The Amber Lake', b: 'Boilie', p: 'RUI XING', d: '2026-10-05', fs: 1000, ls: 5000 };
  const page = boot(server({
    getRecords: (week, region) => ({
      week, region, lastPoll: 5000,
      records: region === 'GL' ? [{ ...same, r: 3 }] : region === 'CN' ? [{ ...same, r: 1 }] : [],
    }),
  }), { storage: { 'rf4.region': 'ALL' } });
  page.flush();
  const rows = page.list().split('<tr>').slice(1);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /data-label="區域"><span title="CN">中國<\/span><span class="glb" title="也在全球榜（第 3 名）">全球<\/span>/);
  assert.match(page.status(), /共 1 筆/);
});

test('single-region GL view is not folded and shows no badge', () => {
  const page = boot(server());
  page.flush();
  assert.doesNotMatch(page.list(), /class="glb"/);
});

test('trophy tab lists thresholds, hides record filters, and searches as you type', () => {
  const page = boot(fishServer());
  page.flush();
  page.tab('trophy');
  assert.equal(page.els['filters-box'].hidden, true);
  const all = page.els['trophy-body'].innerHTML.split('<tr>').length - 1;
  assert.ok(all >= 250, 'all fish listed: ' + all);
  page.els['trophy-q'].value = '普通鯉魚';
  page.els['trophy-q'].listeners.input();
  const rows = page.els['trophy-body'].innerHTML.split('<tr>').slice(1);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /data-fish="Common Carp"/);
  assert.match(rows[0], /data-label="trophy">20 kg</);
  assert.match(rows[0], /data-label="藍冠">30 kg</);
  page.tab('list');
  assert.equal(page.els['filters-box'].hidden, false);
});

test('clicking a fish in the trophy tab jumps to its records', () => {
  const page = boot(fishServer());
  page.flush();
  page.tab('trophy');
  page.clickData({ fish: 'Common Carp' });
  assert.equal(page.value('f-fish'), '"Common Carp"');
  assert.equal(page.els['view-list'].hidden, false);
  assert.equal(page.els['filters-box'].hidden, false);
  assert.match(page.list(), /big/);
});

test('trophy tab shows a not-found row', () => {
  const page = boot(fishServer());
  page.flush();
  page.tab('trophy');
  page.els['trophy-q'].value = 'zzzz';
  page.els['trophy-q'].listeners.input();
  assert.match(page.els['trophy-body'].innerHTML, /找不到這種魚/);
});

test('region names follow the language toggle everywhere and keep selection and filter', () => {
  const page = allLoaded();
  const { els } = page;
  page.toggleRegion('CN', false);
  assert.match(els.region.innerHTML, /<option value="RU">俄羅斯<\/option>/);
  assert.match(els['f-regions-box'].innerHTML, /value="RU" checked><span title="RU">俄羅斯</);
  assert.match(page.list(), /<span title="RU">俄羅斯<\/span>/);

  page.click('lang');
  assert.match(els.region.innerHTML, /<option value="RU">RU Russia<\/option>/);
  assert.match(els['f-regions-box'].innerHTML, /value="RU" checked><span title="RU">RU</);
  assert.match(els['f-regions-box'].innerHTML, /value="CN"><span/); // still unticked
  assert.match(page.list(), /<span title="RU">RU<\/span>/);
  assert.equal(page.value('region'), 'ALL');
  page.tab('bait');
  assert.match(els['bait-body'].innerHTML, /data-region="RU" title="RU">RU<b>/);
});

test('the header region name follows the saved language and the toggle', () => {
  const page = boot(server(), { storage: { 'rf4.region': 'JP', 'rf4.lang': 'en' } });
  page.flush();
  assert.equal(page.els['region-label'].textContent, 'JP Japan');
  page.click('lang');
  assert.equal(page.els['region-label'].textContent, '日本');
  assert.equal(page.value('region'), 'JP');
});
