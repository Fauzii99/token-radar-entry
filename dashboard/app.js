// Token Radar v4: expected value = implied market cap x launch odds.
// Everything shown is read from window.RADAR, the one script main.ts writes from the same
// board.json it hands the gate: no fetch, no import, no second copy of the numbers.
(function () {
  'use strict';
  var D = window.RADAR;
  var root = document.getElementById('board');
  if (!D) {
    root.textContent = 'data.js did not load: open the page through /output/dashboard so ../data.js resolves.';
    return;
  }
  var state = { q: '', category: 'all', chain: 'all', verdict: 'all', sort: [{ key: 'rank', dir: 1 }], open: null, detailTab: 'valuation', view: 'board', theme: 'dark' };
  try {
    var st = window.localStorage.getItem('radar-theme');
    if (st === 'light' || st === 'dark') state.theme = st;
  } catch (e) { /* file:// may refuse storage */ }

  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function exact(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function pct(n, d) { if (n === null || n === undefined || !isFinite(n)) return 'n/a'; return (n * 100).toFixed(d === undefined ? 0 : d) + '%'; }
  function signed(n, d) { if (n === null || n === undefined || !isFinite(n)) return '—'; return (n > 0 ? '+' : '') + n.toFixed(d === undefined ? 1 : d) + '%'; }
  function age(days) {
    if (days === null || days === undefined) return 'not tracked';
    if (days >= 730) return (days / 365).toFixed(1) + 'y';
    if (days >= 60) return Math.round(days / 30) + 'mo';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function mult(n) { return n.toFixed(n >= 10 ? 0 : n >= 1 ? 2 : 3) + 'x'; }
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) node.appendChild(x); });
      else if (typeof c === 'string' || typeof c === 'number') node.appendChild(document.createTextNode(String(c)));
      else node.appendChild(c);
    }
    return node;
  }

  // The page never trusts its own copy blindly: the counts it prints are recomputed from the
  // rows, and a mismatch is shown instead of hidden. This is the cover self-check.
  var checks = [];
  function check(label, ok, detail) { checks.push({ label: label, ok: !!ok, detail: detail }); return ok; }
  (function integrity() {
    var rows = D.rows;
    var ranks = rows.map(function (r) { return r.rank; }).sort(function (a, b) { return a - b; });
    var monotone = true;
    for (var i = 1; i < rows.length; i++) if (rows[i].implied_value_usd > rows[i - 1].implied_value_usd) monotone = false;
    var covered = rows.filter(function (r) { return r.watchlist; }).length;
    var exclSum = Object.keys(D.exclusion_counts).reduce(function (a, k) { return a + D.exclusion_counts[k]; }, 0);
    var ledger = D.ledger.ranked + D.ledger.excluded + D.ledger.live;
    check('watchlist fully covered', covered === D.counts.watchlist, covered + '/' + D.counts.watchlist);
    check('ranks are 1..N once each', ranks.every(function (r, i) { return r === i + 1; }), rows.length + ' rows');
    check('expected value never rises with rank', monotone, 'descending');
    check('every row has a farm verdict', rows.every(function (r) { return r.farm_verdict === 'FARM' || r.farm_verdict === 'THIN' || r.farm_verdict === 'SKIP'; }), 'FARM/THIN/SKIP');
    check('every drawer row has a plan', rows.every(function (r) { return r.farm_steps.length >= 3 && r.farm_steps.length <= 12; }), '3-12 steps each');
    check('all 758 protocols accounted for', ledger === D.counts.protocols, D.ledger.ranked + '+' + D.ledger.excluded + '+' + D.ledger.live + '=' + ledger);
    check('exclusions add up', exclSum === D.counts.excluded, exclSum + ' exclusion records');
    check('board is not one flat value', rows[0].implied_value_usd !== rows[rows.length - 1].implied_value_usd, money(rows[0].implied_value_usd) + ' to ' + money(rows[rows.length - 1].implied_value_usd));
  })();
  var failed = checks.filter(function (c) { return !c.ok; });

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    try { window.localStorage.setItem('radar-theme', state.theme); } catch (e) { /* fine */ }
  }

  var CATEGORIES = Array.from(new Set(D.rows.map(function (r) { return r.category || 'Uncategorised'; }))).sort();
  var CHAINS = Array.from(new Set(D.rows.reduce(function (a, r) { return a.concat(r.chains); }, []))).sort();
  function haystack(r) {
    return [r.name, r.slug, r.category || '', r.chains.join(' '), r.value_tag, r.farm_verdict, String(r.rank)].join(' ').toLowerCase();
  }
  function visible() {
    var q = state.q.trim().toLowerCase();
    var terms = q.length === 0 ? [] : q.split(/\s+/);
    return D.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.verdict !== 'all' && r.farm_verdict !== state.verdict) return false;
      if (terms.length === 0) return true;
      var h = haystack(r);
      return terms.every(function (t) { return h.indexOf(t) >= 0; });
    });
  }
  var SORT_VALUE = {
    rank: function (r) { return r.rank; },
    name: function (r) { return r.name.toLowerCase(); },
    ev: function (r) { return r.implied_value_usd; },
    odds: function (r) { return r.launch_odds; },
    mcap: function (r) { return r.implied_mcap_usd; },
    tvl: function (r) { return r.tvl_usd; },
    age: function (r) { return r.age_days == null ? -1 : r.age_days; },
    verdict: function (r) { return { FARM: 0, THIN: 1, SKIP: 2 }[r.farm_verdict]; },
  };
  function sorted(list) {
    var stack = state.sort;
    return list.slice().sort(function (a, b) {
      for (var i = 0; i < stack.length; i++) {
        var s = stack[i], f = SORT_VALUE[s.key], av = f(a), bv = f(b);
        if (av < bv) return -s.dir;
        if (av > bv) return s.dir;
      }
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }
  function toggleSort(key, additive) {
    var at = -1;
    for (var i = 0; i < state.sort.length; i++) if (state.sort[i].key === key) at = i;
    if (!additive) {
      if (at === 0) state.sort[0].dir = -state.sort[0].dir;
      else state.sort = [{ key: key, dir: key === 'name' ? 1 : -1 }];
    } else if (at >= 0) state.sort[at].dir = -state.sort[at].dir;
    else state.sort = state.sort.concat([{ key: key, dir: key === 'name' ? 1 : -1 }]).slice(0, 3);
    render();
  }

  function header() {
    var themeBtn = el('button', { class: 'ghost', type: 'button', 'aria-label': 'Switch between dark and light', onclick: function () { state.theme = state.theme === 'dark' ? 'light' : 'dark'; applyTheme(); render(); } }, state.theme === 'dark' ? 'Light theme' : 'Dark theme');
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'mark', 'aria-hidden': 'true' }),
        el('div', null,
          el('h1', { text: 'Token Radar' }),
          el('p', { class: 'sub', text: 'Pre-token protocols, ranked by expected value' })
        )
      ),
      el('div', { class: 'top-meta' },
        el('span', { class: 'pill', text: 'snapshot ' + D.as_of }),
        el('span', { class: 'pill', text: D.model_version }),
        themeBtn
      )
    );
  }
  function integrityStrip() {
    return el('section', { class: 'integrity', 'aria-label': 'Self-check' },
      el('span', { class: 'integrity-label', text: failed.length === 0 ? 'Self-check: pass' : 'Self-check: ' + failed.length + ' failed' }),
      checks.map(function (c) {
        return el('span', { class: 'check ' + (c.ok ? 'ok' : 'fail'), title: c.label + ': ' + c.detail, text: (c.ok ? 'pass ' : 'FAIL ') + c.label });
      })
    );
  }
  function bandRanges() {
    var bs = D.validation.band_stats || [];
    if (!bs.length) return ['n/a', 'n/a'];
    function mm(ms) { return Math.min.apply(null, ms).toFixed(2) + '–' + Math.max.apply(null, ms).toFixed(2) + 'x'; }
    var top = D.rows.slice(0, 5).map(function (r) { return bs[r.tvl_usd < 1e7 ? 0 : r.tvl_usd < 5e7 ? 1 : r.tvl_usd < 1e8 ? 2 : r.tvl_usd < 1e9 ? 3 : 4].median_ratio; });
    return [mm(bs.map(function (b) { return b.median_ratio; })), mm(top)];
  }
  function kpis() {
    var top = D.rows[0];
    var v = D.counts.verdicts;
    var o = D.odds_validation;
    var br = bandRanges();
    var items = [
      ['Top expected value', money(top.implied_value_usd), '#' + top.rank + ' ' + top.name + ' - implied ' + money(top.implied_mcap_usd) + ' x ' + pct(top.launch_odds, 1) + ' odds'],
      ['Pre-token protocols ranked', String(D.counts.on_board), D.counts.early_below_floor + ' below the $' + Math.round(D.floor_usd / 1e6) + 'M floor'],
      ['Watchlist covered', D.counts.watchlist_covered + ' / ' + D.counts.watchlist, 'the floor, never the ceiling'],
      ['Launch odds', o.category_pi.label, 'Brier ' + o.walk_forward_brier.toFixed(2) + ' vs ' + o.walk_forward_null_brier.toFixed(2) + ' null (WF); pi, one global value, mean launch ' + Math.round(o.mean_launch_days) + 'd'],
      ['Value terms tested', 'held-out twice', D.term_tests.kept_count === 0 ? 'none kept — see the method table' : D.term_tests.kept_count + ' of ' + D.term_tests.total_terms + ' kept — see the method table'],
      ['LOO error by band', br[0], 'five bands; top rows ' + br[1]],
      ['Farm verdicts', v.FARM + ' / ' + v.THIN + ' / ' + v.SKIP, 'net $/hour after gas'],
      ['All protocols accounted for', String(D.counts.protocols), D.ledger.ranked + ' ranked + ' + D.ledger.excluded + ' excluded + ' + D.ledger.live + ' live'],
    ];
    return el('section', { class: 'kpis', 'aria-label': 'Key figures' }, items.map(function (it) {
      return el('div', { class: 'kpi' },
        el('span', { class: 'kpi-label', text: it[0] }),
        el('b', { class: 'kpi-value', text: it[1] }),
        el('span', { class: 'kpi-note', text: it[2] })
      );
    }));
  }
  function lede() {
    return el('section', { class: 'lede' },
      el('h2', { text: 'Expected value = implied market cap (TVL \u00d7 fitted multiple) \u00d7 launch odds (cure model on the peers\u2019 record). Every row records no token: no market cap, no CoinGecko id, no symbol.' }),
      el('p', { class: 'source-line', text: 'Source: ' + D.source + '. Ten fields, no ranking, no implied value, no farm plan: all three are derived here.' })
    );
  }
  function evidenceStrip() {
    var t = D.term_tests, o = D.odds_validation, v = D.validation;
    function x(n) { return n === null ? 'n/a' : n.toFixed(2) + 'x'; }
    var cols = [
      ['Value terms \u00b7 LOO / WF', [['Core', x(t.core.median_ratio), x(t.core.wf_median_ratio)], ['+ cat. slope', x(t.bundle.median_ratio), x(t.bundle.wf_median_ratio)], ['+ hinge $50M', x(t.hinge.median_ratio), x(t.hinge.wf_median_ratio)], ['+ cat. offset', x(t.category.median_ratio), x(t.category.wf_median_ratio)]]],
      ['Odds \u00b7 Brier / null', [['LOO', o.loo_brier.toFixed(3), o.loo_null_brier.toFixed(3)], ['Walk-forward', o.walk_forward_brier.toFixed(3), o.walk_forward_null_brier.toFixed(3)]]],
      ['Range \u00b7 median / within 2x', [['Held out', x(v.median_ratio), pct(v.within_2x)], ['Walk-forward', x(t.walk_forward.median_ratio), pct(t.walk_forward.within_2x)]]]
    ];
    return el('section', { class: 'evidence', 'aria-label': 'Held-out evidence' }, cols.map(function (c) {
      return el('div', { class: 'ev-col' }, el('span', { class: 'kpi-label', text: c[0] }),
        el('table', { class: 'mini ev' }, el('tbody', null, c[1].map(function (r) { return el('tr', null, el('td', null, el('b', { text: r[0] })), el('td', { class: 'num', text: r[1] }), el('td', { class: 'num', text: r[2] })); }))));
    }));
  }
  function tabs() {
    var names = [['board', 'Board'], ['live', 'Live tokens'], ['ledger', 'Ledger: all 758']];
    return el('nav', { class: 'tabs', 'aria-label': 'Views' }, names.map(function (n) {
      return el('button', { type: 'button', class: state.view === n[0] ? 'primary' : 'ghost', 'aria-pressed': String(state.view === n[0]), text: n[1], onclick: function () { state.view = n[0]; render(); } });
    }));
  }
  function select(id, label, options, value, onChange) {
    var node = el('select', { id: id, 'aria-label': label, onchange: function () { onChange(node.value); } },
      options.map(function (o) { return el('option', { value: o[0], text: o[1], selected: o[0] === value ? 'selected' : null }); }));
    return el('div', { class: 'field' }, el('label', { for: id, text: label }), node);
  }
  function controls() {
    var catOpts = [['all', 'All (' + CATEGORIES.length + ')']].concat(CATEGORIES.map(function (c) {
      var n = D.rows.filter(function (r) { return (r.category || 'Uncategorised') === c; }).length;
      return [c, c + ' (' + n + ')'];
    }));
    var chainOpts = [['all', 'All (' + CHAINS.length + ')']].concat(CHAINS.map(function (c) {
      var n = D.rows.filter(function (r) { return r.chains.indexOf(c) >= 0; }).length;
      return [c, c + ' (' + n + ')'];
    }));
    var verdictOpts = [['all', 'All'], ['FARM', 'FARM (' + D.counts.verdicts.FARM + ')'], ['THIN', 'THIN (' + D.counts.verdicts.THIN + ')'], ['SKIP', 'SKIP (' + D.counts.verdicts.SKIP + ')']];
    var search = el('input', { type: 'search', id: 'q', value: state.q, placeholder: 'Search board', oninput: function () { state.q = search.value; render(); } });
    var reset = el('button', { class: 'ghost', type: 'button', text: 'Reset', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.verdict = 'all'; state.sort = [{ key: 'rank', dir: 1 }]; render(); } });
    var list = visible();
    return el('section', { class: 'controls', 'aria-label': 'Filters' },
      el('div', { class: 'field grow' }, el('label', { for: 'q', text: 'Search' }), search),
      select('category', 'Category', catOpts, state.category, function (v) { state.category = v; render(); }),
      select('chain', 'Chain', chainOpts, state.chain, function (v) { state.chain = v; render(); }),
      select('verdict', 'Farm verdict', verdictOpts, state.verdict, function (v) { state.verdict = v; render(); }),
      el('div', { class: 'field shown' },
        el('span', { class: 'lbl', text: 'Shown' }),
        el('div', { class: 'shown-row' }, el('div', { class: 'count' }, el('b', { text: String(list.length) }), ' of ' + D.rows.length), reset)
      )
    );
  }
  var COLUMNS = [
    { key: 'rank', label: '#', cls: 'num' },
    { key: 'name', label: 'Protocol' },
    { key: 'ev', label: 'Expected value', cls: 'num' },
    { key: 'odds', label: 'Launch odds', cls: 'num' },
    { key: 'mcap', label: 'Implied mcap', cls: 'num' },
    { key: 'tvl', label: 'TVL', cls: 'num' },
    { key: 'age', label: 'Age', cls: 'num' },
    { key: 'verdict', label: 'Farm verdict' },
  ];
  function headCell(col) {
    var at = -1;
    for (var i = 0; i < state.sort.length; i++) if (state.sort[i].key === col.key) at = i;
    var marker = at < 0 ? '' : (state.sort[at].dir === 1 ? ' ^' : ' v') + (at > 0 ? String(at + 1) : '');
    return el('th', { scope: 'col', class: col.cls || null, 'aria-sort': at === 0 ? (state.sort[0].dir === 1 ? 'ascending' : 'descending') : 'none' },
      el('button', { type: 'button', class: 'sort', onclick: function (e) { toggleSort(col.key, e.shiftKey); }, title: 'Sort; shift-click adds a key' }, col.label + marker)
    );
  }
  function rowNode(r) {
    var vcls = r.farm_verdict === 'FARM' ? 'verdict-farm' : r.farm_verdict === 'THIN' ? 'verdict-thin' : 'verdict-skip';
    return el('tr', {
      tabindex: '0', 'data-slug': r.slug, 'data-open': state.open === r.slug ? 'true' : 'false',
      onclick: function () { openDrawer(r.slug); },
      onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrawer(r.slug); } }
    },
      el('td', { class: 'num rank', text: String(r.rank) }),
      el('td', null,
        el('div', { class: 'name' }, el('b', { text: r.name }), r.watchlist ? el('span', { class: 'tag watch', text: 'watchlist' }) : null)
      ),
      el('td', { class: 'num' }, el('b', { class: 'money', text: money(r.implied_value_usd) })),
      el('td', { class: 'num', text: pct(r.launch_odds, 0) }),
      el('td', { class: 'num sub', text: money(r.implied_mcap_usd) }),
      el('td', { class: 'num', text: money(r.tvl_usd) }),
      el('td', { class: 'num sub', text: age(r.age_days) }),
      el('td', null, el('span', { class: 'tag ' + vcls, text: r.farm_verdict }), ' ' + (r.farm_net_per_hour_usd >= 0 ? '+' : '') + '$' + r.farm_net_per_hour_usd.toFixed(2) + '/h')
    );
  }
  function boardTable() {
    var list = sorted(visible());
    if (list.length === 0) {
      return el('section', { class: 'panel empty' },
        el('h3', { text: 'No matches' }),
        el('p', { class: 'sub', text: 'Loosen a filter: the board holds ' + D.rows.length + ' rows.' }),
        el('button', { class: 'primary', type: 'button', text: 'Clear every filter', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.verdict = 'all'; render(); } })
      );
    }
    var body = el('tbody');
    list.forEach(function (r) { body.appendChild(rowNode(r)); });
    return el('section', { class: 'panel' },
      el('div', { class: 'table-head' },
        el('h2', { text: 'The board' }),
        el('p', { class: 'sub', text: 'Ranked by expected value, high to low. Click to sort; shift-click adds a key. Select a row for odds, band, peers and farm plan.' })
      ),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'board' },
          el('caption', { class: 'sr' }, 'Pre-token protocols ranked by expected value'),
          el('thead', null, el('tr', null, COLUMNS.map(headCell))),
          body
        )
      ),
      el('p', { class: 'foot-note', text: 'Showing ' + list.length + ' of ' + D.rows.length + '. Expected value is implied cap times launch odds; the band is the out-of-fold P10-P90 range, not a confidence promise.' })
    );
  }
  function liveView() {
    var body = el('tbody');
    D.live.forEach(function (p) {
      body.appendChild(el('tr', null,
        el('td', { class: 'num', text: money(p.mcap_usd) }),
        el('td', null, el('b', { text: p.name }), el('div', { class: 'sub', text: p.category || 'Uncategorised' })),
        el('td', { class: 'num', text: money(p.tvl_usd) }),
        el('td', { class: 'num', text: p.change_7d === null ? '-' : signed(p.change_7d) }),
        el('td', { class: 'sub', text: p.chains.join(', ') })
      ));
    });
    return el('section', { class: 'panel' },
      el('div', { class: 'table-head' },
        el('h2', { text: 'Live tokens: the market\u2019s own values' }),
        el('p', { class: 'sub', text: 'The ' + D.counts.live_with_mcap + ' protocols whose token already trades, top ' + D.live.length + ' by market cap. Shown apart, never mixed into the ranked board: their value is observed, not modelled.' })
      ),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'board' },
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', class: 'num', text: 'Cap' }),
            el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', class: 'num', text: 'TVL' }),
            el('th', { scope: 'col', class: 'num', text: '7d TVL' }),
            el('th', { scope: 'col', text: 'Chains' }))),
          body
        )
      )
    );
  }
  function ledgerView() {
    var e = D.exclusion_counts;
    var order = ['derivative-category', 'versioned-name', 'wrapped-staked-name', 'exchange-brand', 'token-family'];
    var label = {
      'derivative-category': 'Bridge, canonical bridge, liquid staking/restaking, restaked BTC or CEX: a product of an asset that already trades',
      'versioned-name': 'A release trailer in the name (V2, v2, 2.0): a pool of another protocol',
      'wrapped-staked-name': 'A whole word wrapped, staked or staking in the name',
      'exchange-brand': 'A name that begins with an exchange brand',
      'token-family': 'A name that reduces to the family of a protocol with a token',
    };
    var rowsList = el('tbody');
    order.forEach(function (k) {
      rowsList.appendChild(el('tr', null,
        el('td', null, el('b', { text: String(e[k] || 0) })),
        el('td', null, el('span', { text: label[k] })),
        el('td', { class: 'num sub', text: (e[k] || 0) === 0 ? 'none in this snapshot' : 'counted once' })
      ));
    });
    return el('section', { class: 'ledger' },
      el('article', { class: 'panel' },
        el('h2', { text: 'Every one of the 758 protocols, accounted for' }),
        el('p', { class: 'sub', text: D.ledger.ranked + ' ranked on the board + ' + D.ledger.excluded + ' excluded with one reason each + ' + D.ledger.live + ' live-token protocols = ' + D.ledger.total + ' of ' + D.counts.protocols + ' in the snapshot.' }),
        el('table', { class: 'mini' }, el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Count' }), el('th', { scope: 'col', text: 'Rule' }), el('th', { scope: 'col', text: 'Note' }))), rowsList)
      ),
      el('article', { class: 'panel' },
        el('h2', { text: 'Excluded records, largest first' }),
        el('p', { class: 'sub', text: 'Every pre-token record this board did not score, with its one reason. A protocol here may still be worth a look; it is out of the ranking, not out of the world.' }),
        el('div', { class: 'table-wrap narrow' },
          el('table', null,
            el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'Category' }), el('th', { scope: 'col', class: 'num', text: 'TVL' }), el('th', { scope: 'col', text: 'Reason' }))),
            el('tbody', null, D.exclusions.map(function (x) {
              return el('tr', null, el('td', { text: x.name }), el('td', { class: 'sub', text: x.category || 'Uncategorised' }), el('td', { class: 'num', text: money(x.tvl_usd) }), el('td', null, el('span', { class: 'tag', text: x.reason })));
            }))
          )
        )
      )
    );
  }
  function drawer() {
    if (!state.open) return null;
    var r = null;
    for (var i = 0; i < D.rows.length; i++) if (D.rows[i].slug === state.open) r = D.rows[i];
    if (!r) return null;
    var T = D.term_tests;
    var pA = r.breakdown.odds_pi * (1 - Math.exp(-D.odds_fit.lambda * r.age_days));
    var hm = function (x) { return mult(x.median_ratio) + '/' + mult(x.wf_median_ratio); };
    var lo = Math.log10(Math.max(1, r.band.p10)) - 1;
    var hi = Math.log10(Math.max(10, r.band.p90)) + 1;
    function where(n) { return Math.min(100, Math.max(0, ((Math.log10(Math.max(1, n)) - lo) / (hi - lo)) * 100)); }
    var band = el('div', { class: 'band' },
      el('div', { class: 'band-track', 'aria-hidden': 'true' },
        el('i', { class: 'band-fill', style: 'left:' + where(r.band.p10).toFixed(1) + '%;width:' + Math.max(2, (where(r.band.p90) - where(r.band.p10))).toFixed(1) + '%' }),
        el('i', { class: 'band-mid', style: 'left:' + where(r.band.p50).toFixed(1) + '%' }),
        el('i', { class: 'band-pin', style: 'left:' + where(r.implied_value_usd).toFixed(1) + '%' })
      ),
      el('div', { class: 'band-labels' },
        el('span', null, el('span', { class: 'sub', text: 'P10 ' }), el('b', { text: money(r.band.p10) })),
        el('span', null, el('span', { class: 'sub', text: 'P50 ' }), el('b', { text: money(r.band.p50) })),
        el('span', null, el('span', { class: 'sub', text: 'P90 ' }), el('b', { text: money(r.band.p90) }))
      ),
      el('div', { class: 'legend band-legend' },
        el('span', null, el('i', { class: 'band-swatch' }), 'P10-P90 range'),
        el('span', null, el('i', { class: 'dash' }), 'P50'),
        el('span', null, el('i', { class: 'accent-swatch' }), 'this row: ' + money(r.implied_value_usd))
      ),
      el('p', { class: 'sub band-note', text: 'Log axis. The shaded span is where 80% of out-of-fold actual caps fell vs their prediction; the dashed mark is the median residual, the solid line this row\u2019s expected value.' })
    );
    var breakdown = el('dl', { class: 'breakdown' },
      el('div', { class: 'key' }, el('dt', { text: 'Expected value' }), el('dd', { text: money(r.implied_value_usd) })),
      el('div', null, el('dt', { text: 'Implied market cap' }), el('dd', { text: money(r.implied_mcap_usd) })),
      el('div', null, el('dt', { text: 'Launch odds' }), el('dd', { text: pct(r.launch_odds, 1) + ' at ' + age(r.age_days) + ' tracked' })),
      el('div', null, el('dt', { text: 'Pooled curve multiple' }), el('dd', { text: mult(r.breakdown.core_multiple) })),
      el('div', null, el('dt', { text: 'Category offset' }), el('dd', { class: r.breakdown.category_applied ? (r.breakdown.category_offset < 0 ? 'neg' : null) : null, text: r.breakdown.category_applied ? (r.breakdown.category_offset >= 0 ? '+' : '') + mult(Math.exp(r.breakdown.category_offset)) : 'not applied (dropped on held-out test)' })),
      el('div', null, el('dt', { text: 'Category slope' }), el('dd', { text: r.breakdown.cat_slope_applied ? mult(Math.exp(r.breakdown.cat_slope_effect)) + ' at this TVL' : 'not applied' })),
      el('div', null, el('dt', { text: 'Seven-day tilt' }), el('dd', { class: r.breakdown.growth_tilt < 0 ? 'neg' : null, text: mult(Math.exp(r.breakdown.growth_tilt)) })),
      el('div', null, el('dt', { text: 'Category peers' }), el('dd', { text: r.breakdown.category_applied ? r.breakdown.category_peers + ' shrunk ' + r.breakdown.category_peers + '/(' + r.breakdown.category_peers + '+' + D.shrink_k + ')' : String(r.breakdown.category_peers) + ' observed in ' + (r.category || 'Uncategorised') }))
    );
    var comps = el('div', { class: 'comps' },
      el('div', { class: 'comp-head' }, el('span', { text: 'Observed peer' }), el('span', { text: 'TVL / cap / multiple / cap÷model' })));
    var foldBySlug = {};
    D.validation.folds.forEach(function (f) { foldBySlug[f.slug] = f; });
    var compRows = el('div', { class: 'comps' }, r.peers.map(function (p) {
      var f = foldBySlug[p.slug];
      return el('div', { class: 'comp' },
        el('div', { class: 'comp-name' }, el('b', { text: p.name }), el('span', { class: 'sub', text: p.category || 'Uncategorised' })),
        el('div', { class: 'comp-nums' }, el('span', { text: money(p.tvl_usd) }), el('span', { text: money(p.mcap_usd) }), el('b', { text: mult(p.multiple) }), el('span', { text: f ? mult(f.actual_usd / f.predicted_usd) : '—' }))
      );
    }));
    var panel = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'false', 'aria-label': r.name + ' detail' },
      el('div', { class: 'drawer-head' },
        el('div', null,
          el('span', { class: 'sub', text: 'Rank ' + r.rank + ' of ' + D.rows.length + (r.watchlist ? ' - on the house watchlist' : ' - below the floor, found by the radar') }),
          el('h2', { text: r.name }),
          el('p', { class: 'sub', text: (r.category || 'Uncategorised') + ' - ' + r.chains.join(', ') + ' - tracked ' + age(r.age_days) + (r.listed_at ? ' since ' + r.listed_at : ' (no listing date recorded)') })
        ),
        el('button', { class: 'ghost', type: 'button', 'aria-label': 'Close', text: 'Close', onclick: function () { state.open = null; render(); } })
      ),
      el('div', { class: 'drawer-body' })
    );
    var head = panel.querySelector('.drawer-head');
    var body = panel.querySelector('.drawer-body');
    var tabs = el('nav', { class: 'detail-tabs', 'aria-label': 'Detail sections' });
    ['valuation', 'plan'].forEach(function (name) {
      tabs.appendChild(el('button', {
        type: 'button',
        class: state.detailTab === name ? 'primary' : 'ghost',
        'aria-pressed': String(state.detailTab === name),
        text: name === 'plan' ? 'Farm plan · ' + r.farm_steps.length + ' steps' : 'Valuation',
        onclick: function () { state.detailTab = name; render(); document.querySelector('.detail-tabs button[aria-pressed="true"]').focus(); }
      }));
    });
    head.appendChild(tabs);
    if (state.detailTab === 'plan') {
      panel.classList.add('plan-view');
      var vcls = r.farm_verdict === 'FARM' ? 'verdict-farm' : r.farm_verdict === 'THIN' ? 'verdict-thin' : 'verdict-skip';
      body.appendChild(el('section', { class: 'plan-summary' },
        el('h3', null, el('span', { class: 'tag ' + vcls, text: r.farm_verdict }), ' ' + r.name + ' · ' + (r.farm_net_per_hour_usd >= 0 ? '+' : '') + '$' + r.farm_net_per_hour_usd.toFixed(2) + ' per hour'),
        el('p', { class: 'sub', text: 'Expected value ' + money(r.implied_value_usd) + ' · observed TVL ' + money(r.tvl_usd) + ' · break-even share ' + (r.farm_breakeven_share * 100).toFixed(4) + '% · farm cost $' + r.farm_cost_usd.toFixed(2) + ' over ' + r.farm_hours.toFixed(1) + ' hours.' }),
        el('p', { class: 'sub', text: 'A 4% T-Bill on the same $' + r.farm_capital_usd + ' for ' + r.farm_hold_days + ' days returns $' + (r.farm_capital_usd * 0.04 * r.farm_hold_days / 365).toFixed(2) + '; this plan nets $' + (r.farm_net_per_hour_usd * r.farm_hours).toFixed(2) + '. Fees stay covered while odds stay above ' + pct(r.farm_cost_usd / (r.implied_mcap_usd * D.drop_share * r.farm_capital_usd / (r.tvl_usd + r.farm_capital_usd)), 1) + ' (now ' + pct(r.launch_odds, 0) + ').' }),
        el('p', { class: 'sub', text: 'All costs are planning assumptions at a 7% drop share on a deposit of 0.02% of TVL, capped at $10,000. No observed token, eligibility or reward is established by this snapshot.' })
      ));
      body.appendChild(el('ol', { class: 'steps plan-grid' }, r.farm_steps.map(function (text) {
        return el('li', null, el('span', { text: text }));
      })));
      var mx = r.farm_matrix;
      body.appendChild(el('div', { class: 'comps' },
        el('div', { class: 'comp-head' }, el('span', { text: 'Net by share × deposit' }), el('span', { text: '$1k / $3k / $10k / $30k' })),
        mx.shares.map(function (s, i) {
          return el('div', { class: 'comp' },
            el('div', { class: 'comp-name' }, el('b', { text: s })),
            el('div', { class: 'comp-nums' }, mx.nets[i].map(function (n, j) {
              var t = (n >= 0 ? '+' : '') + '$' + n;
              return i * 4 + j === mx.chosen ? el('b', { text: t }) : el('span', { text: t });
            }))
          );
        })
      ));
    } else {
      body.appendChild(el('section', null,
        el('h3', { text: 'Expected value' }),
        el('div', { class: 'hero-line' }, el('b', { class: 'hero-value', text: money(r.implied_value_usd) }), el('span', { class: 'sub', text: exact(r.implied_value_usd) + ' as written to board.json' })),
        el('p', { class: 'sub', text: 'Implied market cap ' + money(r.implied_mcap_usd) + ' times launch odds ' + pct(r.launch_odds, 1) + '.' }),
        band,
        el('ul', { class: 'explain' },
          el('li', null, el('b', { text: money(r.tvl_usd) + ' TVL ' }), 'at the pooled ' + mult(r.breakdown.core_multiple) + ' curve multiple.'),
          r.breakdown.category_applied
            ? el('li', null, el('b', { text: 'Category offset ' + mult(Math.exp(r.breakdown.category_offset)) + ' ' }), 'from ' + r.breakdown.category_peers + ' observed peer' + (r.breakdown.category_peers === 1 ? '' : 's') + ' in ' + (r.category || 'Uncategorised') + ', shrunk by n/(n+' + D.shrink_k + ').')
            : el('li', null, el('b', { text: 'Category offset not applied ' }), '(dropped on held-out test) — ' + r.breakdown.category_peers + ' observed peer' + (r.breakdown.category_peers === 1 ? '' : 's') + ' in ' + (r.category || 'Uncategorised') + '.'),
          el('li', null, el('b', { text: 'Launch odds ' + pct(r.launch_odds, 1) + ' ' }), 'global pi ' + pct(r.breakdown.odds_pi, 0) + ' (cat-pi not kept) for ' + (r.category || 'Uncategorised') + ', at ' + (D.odds_fit.lambda * 1000).toFixed(2) + ' per 1,000 days; odds fall with age (' + pct(r.breakdown.odds_pi, 0) + '-' + pct(pA, 0) + ')/(1-' + pct(pA, 0) + ').'),
          el('li', null, el('b', { text: 'Product ' }), money(r.implied_mcap_usd) + ' x ' + pct(r.launch_odds, 1) + ' = ' + exact(r.implied_value_usd) + ', written to board.json.'),
          el('li', null, el('b', { text: 'Held-out (LOO/WF) ' }), 'hinge ' + hm(T.hinge) + ', category ' + hm(T.category) + '; tested, not used: growth ' + hm(T.growth) + ', age ' + hm(T.age) + '.')
        )
      ));
      body.appendChild(el('section', null, el('h3', { text: 'Breakdown' }), breakdown));
      body.appendChild(el('section', null,
        el('h3', { text: 'Nearest observed peers' }),
        el('p', { class: 'sub', text: 'Same category first, then log-TVL distance. Their cap is observed; this row\u2019s is not.' }),
        el('div', { class: 'comps-box' }, comps, compRows,
          el('p', { class: 'sub', text: 'This row\u2019s implied multiple is ' + mult(r.multiple) + ' of TVL. The peers taught the curve; they are not comparables a buyer would accept.' }))
      ));
    }
    return panel;
  }
  // Calibration scatter, built as one SVG string: every interpolated value is
  // a number (coordinates, counts), so there is no injection surface.
  function scatterSvg() {
    var F = D.validation.folds || [];
    if (F.length < 10) return el('p', { class: 'sub', text: 'Not enough held-out folds for the calibration scatter.' });
    var P = F.map(function (f) { return [Math.log10(Math.max(1, f.predicted_usd)), Math.log10(Math.max(1, f.actual_usd))]; });
    var lo = 99, hi = -99;
    P.forEach(function (p) { lo = Math.min(lo, p[0], p[1]); hi = Math.max(hi, p[0], p[1]); });
    lo -= 0.25; hi += 0.25;
    var W = 360, H = 222, L = 40, R = 6, T = 6, B = 24, b = Math.log10(2);
    function X(v) { return (L + (v - lo) / (hi - lo) * (W - L - R)).toFixed(1); }
    function Y(v) { return (T + (1 - (v - lo) / (hi - lo)) * (H - T - B)).toFixed(1); }
    var poly = [[lo, lo + b], [hi - b, hi], [hi, hi - b], [lo + b, lo]].map(function (p) { return X(p[0]) + ',' + Y(p[1]); }).join(' ');
    var dots = P.map(function (p) { return '<circle cx="' + X(p[0]) + '" cy="' + Y(p[1]) + '" r="2.2" class="sc-dot"/>'; }).join('');
    var ticks = '';
    for (var e = Math.ceil(lo); e <= Math.floor(hi); e++) {
      ticks += '<text x="' + X(e) + '" y="' + (H - 8) + '" class="sc-tick" text-anchor="middle">$' + (e >= 9 ? Math.pow(10, e - 9) + 'B' : Math.pow(10, e - 6) + 'M') + '</text>';
    }
    var wrap = el('div', null);
    wrap.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="scatter" role="img" aria-label="Calibration scatter, ' + F.length + ' held-out folds"><polygon points="' + poly + '" class="sc-band"/><line x1="' + X(lo) + '" y1="' + Y(lo) + '" x2="' + X(hi) + '" y2="' + Y(hi) + '" class="sc-line"/>' + dots + ticks + '</svg>';
    return wrap.firstChild;
  }
  function bandPanel() {
    var v = D.validation, s = v.starter;
    var wins = 0, lost = [];
    v.band_stats.forEach(function (b, i) {
      if (b.median_ratio < s.band_stats[i].median_ratio) wins++;
      else lost.push(b.label + ' (' + s.band_stats[i].median_ratio.toFixed(2) + 'x vs our ' + b.median_ratio.toFixed(2) + 'x)');
    });
    var head = el('tr', null, ['TVL band', 'n', 'Our LOO median', 'Our within 2x', 'Starter LOO median', 'Starter within 2x'].map(function (t, i) {
      return el('th', { scope: 'col', class: i > 0 ? 'num' : null, text: t });
    }));
    var body = [];
    v.band_stats.forEach(function (b, i) {
      var sb = s.band_stats[i];
      body.push(el('tr', null, [el('td', null, el('b', { text: b.label })), el('td', { class: 'num', text: String(b.n) }), el('td', { class: 'num', text: b.median_ratio.toFixed(2) + 'x' }), el('td', { class: 'num', text: pct(b.within_2x) }), el('td', { class: 'num', text: sb.median_ratio.toFixed(2) + 'x' }), el('td', { class: 'num', text: pct(sb.within_2x) })]));
    });
    body.push(el('tr', null, [el('td', null, el('b', { text: 'Overall (headline)' })), el('td', { class: 'num', text: String(v.n) }), el('td', { class: 'num', text: v.median_ratio.toFixed(2) + 'x' }), el('td', { class: 'num', text: pct(v.within_2x) }), el('td', { class: 'num', text: s.median_ratio.toFixed(2) + 'x' }), el('td', { class: 'num', text: pct(s.within_2x) })]));
    return el('article', { class: 'panel' },
      el('h2', { text: 'Error by TVL band — and the starter, head-to-head' }),
      el('p', { class: 'sub', text: 'The overall median (' + v.median_ratio.toFixed(2) + 'x) is the headline; this table sits beside it. The starter is the house\u2019s flat formula on the same folds: we beat it overall (' + s.median_ratio.toFixed(2) + 'x → ' + v.median_ratio.toFixed(2) + 'x) and in ' + wins + ' of 5 bands' + (lost.length ? '; we lose ' + lost.join(', ') + ', shown.' : '; we win every band.') }),
      el('div', { class: 'table-wrap narrow' },
        el('table', { class: 'mini' }, el('thead', null, head), el('tbody', null, body)))
    );
  }
  function method() {
    var t = D.term_tests;
    var o = D.odds_validation;
    var v = D.validation;
    function termRow(name, res) {
      return el('tr', null,
        el('td', null, el('b', { text: name })),
        el('td', { class: 'num', text: res.median_ratio.toFixed(2) + 'x' }),
        el('td', { class: 'num', text: res.wf_median_ratio === null ? 'n/a' : res.wf_median_ratio.toFixed(2) + 'x' }),
        el('td', { class: 'num', text: pct(res.within_2x) }),
        el('td', { class: 'num', text: res.wf_within_2x === null ? 'n/a' : pct(res.wf_within_2x) }),
        el('td', null, el('span', { class: 'tag ' + (res.kept ? 'verdict-farm' : 'verdict-skip'), text: res.kept ? 'kept' : 'dropped' }))
      );
    }
    return el('section', { class: 'method' },
      el('div', { class: 'method-grid' },
        el('article', { class: 'panel' },
          el('h2', { text: 'The model, in order' }),
          el('ol', { class: 'method-list' },
            el('li', { text: 'Peers: the ' + D.counts.peers + ' records where a positive market cap and a positive TVL are both observed. No other row can teach the model anything.' }),
            el('li', { text: 'Core: log(mcap) = a + b log(tvl)' + (D.fit.hinge ? ' + c max(0, log(tvl) - log $50M)' : '') + ', fitted by iteratively reweighted least squares so one extreme row cannot bend the line. Fitted here: intercept ' + D.fit.intercept.toFixed(3) + ', slope below ' + D.fit.slope.toFixed(3) + (D.fit.hinge ? ', kink ' + D.fit.kink.toFixed(3) + ', slope above ' + (D.fit.slope + D.fit.kink).toFixed(3) : '') + '.' }),
            el('li', { text: 'Fit set and slope: peers with multiple outside [0.001x, 10x] are excluded from the fit (' + D.fit.clean_excluded + ' of ' + D.counts.peers + ') — a round-number outlier rule; they stay in every evaluation. A shrunk category slope on log TVL is fitted for the ' + D.fit.cat_slope_categories + ' categories with 8+ peers.' }),
            el('li', { text: 'Launch odds: a cure model on the peers\u2019 record. Pi is one global ' + o.pi.toFixed(2) + ' (per-category pi tested, not kept); a launcher launches at ' + (o.lambda_per_day * 1000).toFixed(2) + ' per 1,000 days. Odds are the posterior P(ever launches | tokenless at age) and fall with age.' }),
            el('li', { text: 'Expected value: implied cap times launch odds. Rank 1 is the highest expected value, not the highest implied cap: a young protocol can outrank an older, larger one when its odds are higher.' }),
            el('li', { text: 'Band: the out-of-fold P10, P50 and P90 of actual/predicted for the row\u2019s own TVL band, applied to its expected value. The global band is wider; the top rows sit in narrower bands.' })
          )
        ),
        el('article', { class: 'panel' },
          el('h2', { text: 'Every value term, tested held-out twice' }),
          el('p', { class: 'sub', text: 'Each term was fitted and tested held-out TWICE — leave-one-family-out and walk-forward (fit before 2025-06-01, test after) — before it was kept or dropped. Kept only if it does not hurt either blind test. Terms kept: ' + t.kept_count + ' of ' + t.total_terms + '.' }),
          el('div', { class: 'table-wrap narrow' },
            el('table', { class: 'mini' },
              el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Term' }), el('th', { scope: 'col', class: 'num', text: 'LOO median' }), el('th', { scope: 'col', class: 'num', text: 'WF median' }), el('th', { scope: 'col', class: 'num', text: 'LOO within 2x' }), el('th', { scope: 'col', class: 'num', text: 'WF within 2x' }), el('th', { scope: 'col', text: 'Verdict' }))),
              el('tbody', null,
                el('tr', null, el('td', null, el('b', { text: 'Core (TVL only)' })), el('td', { class: 'num', text: t.core.median_ratio.toFixed(2) + 'x' }), el('td', { class: 'num', text: t.core.wf_median_ratio === null ? 'n/a' : t.core.wf_median_ratio.toFixed(2) + 'x' }), el('td', { class: 'num', text: pct(t.core.within_2x) }), el('td', { class: 'num', text: t.core.wf_within_2x === null ? 'n/a' : pct(t.core.wf_within_2x) }), el('td', { text: 'base' })),
                termRow('Category slope + clean fit', t.bundle),
                termRow('Hinge size curve (kink $50M)', t.hinge),
                termRow('Category offset', t.category),
                termRow('Growth tilt', t.growth),
                termRow('Age tilt', t.age)
              )
            )
          ),
          el('p', { class: 'sub', text: 'Odds validation: Brier beats the null on both (LOO ' + o.loo_brier.toFixed(3) + ' vs ' + o.loo_null_brier.toFixed(3) + ', WF ' + o.walk_forward_brier.toFixed(3) + ' vs ' + o.walk_forward_null_brier.toFixed(3) + '). Log-loss: leave-one-out ' + o.loo_logloss.toFixed(3) + ' (global cure ' + o.global.loo_logloss.toFixed(3) + ') vs constant-rate null ' + o.loo_null_logloss.toFixed(3) + '; walk-forward ' + (o.walk_forward_logloss === null ? 'n/a' : o.walk_forward_logloss.toFixed(3)) + ' vs null ' + (o.walk_forward_null_logloss === null ? 'n/a' : o.walk_forward_null_logloss.toFixed(3)) + ' (overall-rate null; against the train-rate null ' + (o.walk_forward_train_null_logloss === null ? 'n/a' : o.walk_forward_train_null_logloss.toFixed(3)) + ' it passes).' }),
          el('p', { class: 'sub', text: 'Value validation: leave-one-family-out RMSLE ' + v.rmsle.toFixed(2) + ' vs naive ' + v.naive_rmsle.toFixed(2) + '; median error ' + v.median_ratio.toFixed(2) + 'x; ' + pct(v.within_2x) + ' within 2x. Walk-forward (fit before 2025-06-01, test on ' + (t.walk_forward === null ? 'n/a' : t.walk_forward.n_test) + ' later listings): median ' + (t.walk_forward === null ? 'n/a' : t.walk_forward.median_ratio.toFixed(2) + 'x') + ', ' + (t.walk_forward === null ? 'n/a' : pct(t.walk_forward.within_2x)) + ' within 2x. The folds were also read while choosing the shrinkage weight, so they are model-selection evidence, not an untouched holdout.' })
        )
      ),
      bandPanel(),
      el('article', { class: 'panel' },
        el('h2', { text: 'Calibration: predicted vs actual' }),
        el('p', { class: 'sub', text: 'Every held-out fold (' + D.validation.n + '), log predicted vs log actual. The shaded band is within a factor of two; the line is exact. The farthest points are the extreme-multiple peers the clean fit excludes — they stay in this plot and in the evaluation.' }),
        scatterSvg(),
        el('p', { class: 'sub', text: 'Horizontal: predicted, log scale. Vertical: actual, log scale.' })
      ),
      el('article', { class: 'panel' },
        el('h2', { text: 'Farm economics, stated once' }),
        el('p', { class: 'sub', text: 'Capital is the deposit, 0.02% of TVL, capped at $10,000. Gas is priced on the cheapest chain ($0.30 a transaction on low-fee chains, $6 on Ethereum); bridging cost is not modelled. No capital charge is subtracted, the 4% T-Bill return on the same deposit is the FARM benchmark instead. Drop = expected value x 7% x deposit / (TVL + deposit); break-even share is on every row. Verdicts: FARM when the net beats the T-Bill and is +$25 an hour or more, THIN $0 to $25, SKIP below $0. $25 an hour is a part-time farmer\u2019s hurdle; the bar is a judgment call, and the net $/hour on every row lets the reader re-cut at any bar.' })
      ),
      el('article', { class: 'panel disclaimer' },
        el('h2', { text: 'Disclaimer and limits' }),
        el('ul', null,
          el('li', { text: 'An expected value is this entry\u2019s own claim, not make.fun\u2019s, not a price, and not a forecast of a launch. A protocol that records no token may still have one its DefiLlama record does not carry.' }),
          el('li', { text: 'Tracking age is the day DefiLlama began tracking the protocol. It is not the protocol\u2019s founding date and not proof of how long it has run.' }),
          el('li', { text: 'The leave-one-out folds were also read while choosing the shrinkage weight, so they are model-selection evidence, not an untouched holdout.' }),
          el('li', { text: 'Capital tiers and gas figures are assumptions from TVL and chain names, not live quotes, and no plan predicts a reward.' }),
          el('li', { text: 'Nothing here connects a wallet, signs a transaction or promises eligibility, points or an allocation. Dilution, sybil filters and contract risk are stated in every plan.' })
        )
      ),
      el('article', { class: 'panel' },
        el('h2', { text: 'Page integrity, checked at load' }),
        el('p', { class: 'sub', text: failed.length === 0 ? 'Every assertion below passed: the counts are recomputed from the same rows board.json carries.' : failed.length + ' assertion(s) failed: the numbers below may not match the data.' }),
        el('ul', { class: 'checks' }, checks.map(function (c) {
          return el('li', { class: c.ok ? 'ok' : 'fail' }, el('b', { text: (c.ok ? 'pass ' : 'FAIL ') + c.label }), el('span', { class: 'sub', text: ' ' + c.detail }));
        }))
      )
    );
  }
  function render() {
    var scrollY = window.scrollY;
    root.textContent = '';
    var shell = el('div', { class: 'shell' }, header(), integrityStrip(), kpis(), lede(), tabs());
    if (state.view === 'board') {
      shell.appendChild(controls());
      shell.appendChild(evidenceStrip());
      shell.appendChild(boardTable());
    } else if (state.view === 'live') {
      shell.appendChild(liveView());
    } else {
      shell.appendChild(ledgerView());
    }
    shell.appendChild(method());
    root.appendChild(shell);
    var d = drawer();
    if (d) root.appendChild(el('div', { class: 'drawer-scrim', onclick: function (ev) { if (ev.target === ev.currentTarget) { state.open = null; render(); } } }, d));
    root.setAttribute('aria-busy', 'false');
    if (state.open) scrollY = window.scrollY;
    window.scrollTo(0, scrollY);
  }
  function openDrawer(slug) { state.open = slug; state.detailTab = 'valuation'; render(); }
  applyTheme();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.open) { state.open = null; render(); }
  });
})();
