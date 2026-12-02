// Token Radar v3 — dashboard.
// Renders window.RADAR (written by main.ts) with no network at all.
// Board: sortable table, category filter, text search, per-protocol
// detail with the full valuation breakdown. Hash state so a view can
// be opened directly: #detail=<slug> or #category=<name>.

(function () {
  'use strict';

  var RADAR = window.RADAR;
  var app = document.getElementById('app');
  if (!RADAR || !RADAR.rows) {
    app.innerHTML = '<p class="loading">No radar data found. Run main.ts first so data.js exists.</p>';
    return;
  }

  var state = { sortKey: 'rank', sortDir: 1, query: '', category: 'all' };

  // ---------- formatting ----------

  function money(value) {
    if (value === null || value === undefined) return '—';
    var abs = Math.abs(value);
    if (abs >= 1e9) return '$' + (value / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return '$' + (value / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return '$' + (value / 1e3).toFixed(1) + 'K';
    return '$' + value.toFixed(0);
  }

  function moneyFull(value) {
    if (value === null || value === undefined) return '—';
    return '$' + Math.round(value).toLocaleString('en-US');
  }

  function pct(value) {
    if (value === null || value === undefined) return '—';
    var sign = value > 0 ? '+' : '';
    return sign + value.toFixed(2) + '%';
  }

  function pctClass(value) {
    if (value === null || value === undefined) return '';
    return value > 0 ? 'pos' : value < 0 ? 'neg' : '';
  }

  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 365) return days + 'd';
    return (days / 365).toFixed(1) + 'y';
  }

  function esc(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function categoryList() {
    var seen = {};
    var out = [];
    RADAR.rows.forEach(function (row) {
      var c = row.category || 'Uncategorised';
      if (!seen[c]) { seen[c] = true; out.push(c); }
    });
    return out.sort();
  }

  // ---------- hash routing ----------

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    var params = {};
    hash.split('&').forEach(function (part) {
      var eq = part.indexOf('=');
      if (eq > 0) params[part.slice(0, eq)] = decodeURIComponent(part.slice(eq + 1));
    });
    return params;
  }

  function setHash(params) {
    var parts = [];
    if (params.detail) parts.push('detail=' + encodeURIComponent(params.detail));
    if (params.category) parts.push('category=' + encodeURIComponent(params.category));
    var next = parts.length ? '#' + parts.join('&') : '#';
    if (window.location.hash !== next) window.location.hash = next;
  }

  // ---------- sorting and filtering ----------

  var SORT_KEYS = {
    rank: function (r) { return r.rank; },
    name: function (r) { return (r.name || '').toLowerCase(); },
    category: function (r) { return (r.category || '').toLowerCase(); },
    tvl_usd: function (r) { return r.tvl_usd; },
    change_7d: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
    age_days: function (r) { return r.age_days === null ? -1 : r.age_days; },
    implied_value_usd: function (r) { return r.implied_value_usd; },
  };

  function visibleRows() {
    var q = state.query.trim().toLowerCase();
    var rows = RADAR.rows.filter(function (row) {
      if (state.category !== 'all' && (row.category || 'Uncategorised') !== state.category) return false;
      if (q && (row.name || '').toLowerCase().indexOf(q) < 0 && (row.slug || '').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = SORT_KEYS[state.sortKey] || SORT_KEYS.rank;
    rows.sort(function (a, b) {
      var va = key(a), vb = key(b);
      if (va < vb) return -1 * state.sortDir;
      if (va > vb) return 1 * state.sortDir;
      return a.rank - b.rank;
    });
    return rows;
  }

  // ---------- views ----------

  function headerHtml() {
    var m = RADAR.model;
    return '' +
      '<header class="topbar">' +
        '<div><h1>Token Radar</h1>' +
        '<p class="muted">Pre-token protocols ranked by implied value — what a token would be worth if the protocol’s record stayed as it is.</p></div>' +
        '<span class="badge">model ' + esc(m.version) + '</span>' +
      '</header>' +
      '<section class="panel"><div class="stat-row">' +
        '<div class="stat-box"><span class="stat">' + RADAR.rows.length + '</span><small>protocols ranked</small></div>' +
        '<div class="stat-box"><span class="stat">' + RADAR.coverage.covered + '/' + RADAR.coverage.total + '</span><small>watchlist covered</small></div>' +
        '<div class="stat-box"><span class="stat">' + money(RADAR.rows[0].implied_value_usd) + '</span><small>top implied value</small></div>' +
        '<div class="stat-box"><span class="stat">' + esc(RADAR.as_of) + '</span><small>snapshot date</small></div>' +
      '</div>' +
      '<p class="muted" style="margin:12px 0 0">Snapshot: ' + esc(RADAR.source) + '. The watchlist floor is ' + moneyFull(RADAR.floor_usd) + ' of TVL. “Records no token” means the snapshot carries no market cap, CoinGecko id or symbol for the protocol — never proof it has none.</p></section>';
  }

  function modelCardHtml() {
    var m = RADAR.model;
    var s = m.slopes;
    var dummies = m.dummy_categories.map(function (c) {
      return '<tr><td>' + esc(c) + '</td><td class="num">×' + m.dummy_multiples[c].toFixed(3) + '</td></tr>';
    }).join('');
    return '' +
      '<section class="panel"><h2>Model card — ' + esc(m.version) + '</h2>' +
      '<p class="equation">log10(implied) = 0.80 · log10(ridge) + 0.15 · log10(category median) + 0.05 · log10(global median)\n' +
      'log10(market cap) = log10(TVL) + category dummy + ' + s.growth.toFixed(4) + ' · growth − ' + Math.abs(s.age).toFixed(4) + ' · age − ' + Math.abs(s.breadth).toFixed(4) + ' · breadth</p>' +
      '<dl class="kv">' +
      '<dt>Ridge fit</dt><dd>λ = ' + m.lambda + ', no intercept, penalty on every column</dd>' +
      '<dt>Growth slope</dt><dd>' + s.growth.toFixed(4) + ' per 1.00 of clamped 7-day change</dd>' +
      '<dt>Age slope</dt><dd>' + s.age.toFixed(4) + ' per year (capped at 3)</dd>' +
      '<dt>Breadth slope</dt><dd>' + s.breadth.toFixed(4) + ' per extra chain (capped at 10)</dd>' +
      '<dt>Global median</dt><dd>market cap / TVL ×' + m.global_multiple.toFixed(4) + '</dd>' +
      '<dt>Cross-validation</dt><dd>median ' + m.cv.median + ' · mean ' + m.cv.mean + ' log10 error, ' + m.cv.repeats + ' repeats, vs v2 baseline ' + m.cv.baseline + ' (' + esc(m.cv.baseline_wins) + ' repeats won)</dd>' +
      '<dt>Fitted on</dt><dd>' + m.traded_count + ' traded protocols (market cap &gt; 0 and TVL &gt; 0)</dd>' +
      '</dl>' +
      '<h3>Category dummies (implied multiple of TVL)</h3>' +
      '<div class="scroll"><table><thead><tr><th>Category</th><th class="num">Multiple</th></tr></thead><tbody>' + dummies + '</tbody></table></div>' +
      '<p class="note">Read honestly: the fitted age slope is negative, so older protocols trade at lower multiples of TVL, and the breadth slope is slightly negative too. That is what the traded set says — the radar reports it instead of assuming age and reach always help.</p>' +
      '</section>';
  }

  function boardHtml() {
    var rows = visibleRows();
    var cats = categoryList();
    var options = '<option value="all">All categories</option>' + cats.map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.category === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var headCells = [
      ['rank', 'Rank'], ['name', 'Protocol'], ['category', 'Category'],
      ['tvl_usd', 'TVL'], ['change_7d', '7d'], ['age_days', 'Age'], ['implied_value_usd', 'Implied value'],
    ].map(function (pair) {
      var arrow = state.sortKey === pair[0] ? (state.sortDir === 1 ? ' ▲' : ' ▼') : '';
      var cls = pair[0] === 'rank' || pair[0] === 'tvl_usd' || pair[0] === 'change_7d' || pair[0] === 'age_days' || pair[0] === 'implied_value_usd' ? 'num sortable' : 'sortable';
      return '<th data-sort="' + pair[0] + '" class="' + cls + '">' + pair[1] + arrow + '</th>';
    }).join('');
    var body = rows.map(function (row) {
      return '<tr data-slug="' + esc(row.slug) + '" class="' + (row.rank <= 3 ? 'top3' : '') + '">' +
        '<td>' + row.rank + '</td>' +
        '<td><strong>' + esc(row.name) + '</strong><br><span class="slug">' + esc(row.slug) + '</span></td>' +
        '<td><span class="tag">' + esc(row.category || '—') + '</span></td>' +
        '<td class="num">' + money(row.tvl_usd) + '</td>' +
        '<td class="num ' + pctClass(row.change_7d) + '">' + pct(row.change_7d) + '</td>' +
        '<td class="num">' + ageText(row.age_days) + '</td>' +
        '<td class="num"><strong>' + money(row.implied_value_usd) + '</strong></td>' +
      '</tr>';
    }).join('');
    return '' +
      '<section class="panel"><h2>Board — ' + rows.length + ' of ' + RADAR.rows.length + ' protocols</h2>' +
      '<div class="toolbar">' +
        '<input type="search" id="q" placeholder="Search name or slug…" value="' + esc(state.query) + '" aria-label="Search protocols">' +
        '<select id="cat" aria-label="Filter by category">' + options + '</select>' +
      '</div>' +
      '<div class="scroll"><table><thead><tr>' + headCells + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="muted" style="margin-top:10px">Click a column header to sort. Click a row for the valuation breakdown and farm plan. Implied value is the model’s claim, not a prediction that a token launches.</p></section>';
  }

  function detailHtml(slug) {
    var row = null;
    RADAR.rows.forEach(function (r) { if (r.slug === slug) row = r; });
    if (!row) return '<section class="panel"><p>No protocol with slug “' + esc(slug) + '” is on the board.</p><a class="back" href="#">← Back to the board</a></section>';
    var m = row.model;
    var steps = row.farm_steps.map(function (step) { return '<li>' + esc(step) + '</li>'; }).join('');
    return '' +
      '<section class="panel">' +
      '<a class="back" href="#">← Back to the board</a>' +
      '<h1>' + esc(row.name) + '</h1>' +
      '<p class="muted">Rank #' + row.rank + ' · ' + esc(row.slug) + ' · <span class="tag">' + esc(row.category || 'Uncategorised') + '</span> · Chains: ' + esc(row.chains.join(', ')) + '</p>' +
      '<dl class="kv">' +
      '<dt>TVL</dt><dd>' + moneyFull(row.tvl_usd) + '</dd>' +
      '<dt>7-day change</dt><dd>' + pct(row.change_7d) + '</dd>' +
      '<dt>Listed</dt><dd>' + esc(row.listed_at || '—') + ' (' + ageText(row.age_days) + ' old)</dd>' +
      '<dt>Implied value</dt><dd><strong>' + moneyFull(row.implied_value_usd) + '</strong></dd>' +
      '</dl></section>' +
      '<section class="panel"><h2>Valuation breakdown</h2>' +
      '<p class="equation">implied = 10 ^ (0.80 · log10(ridge) + 0.15 · log10(category median) + 0.05 · log10(global median))</p>' +
      '<dl class="kv">' +
      '<dt>Ridge prediction</dt><dd>' + moneyFull(m.ridge_pred) + '</dd>' +
      '<dt>Category-median prediction</dt><dd>' + moneyFull(m.cat_median_pred) + '</dd>' +
      '<dt>Global-median prediction</dt><dd>' + moneyFull(m.global_pred) + '</dd>' +
      '<dt>Blend weights</dt><dd>ridge 0.80 · category median 0.15 · global 0.05</dd>' +
      '<dt>Fitted slopes</dt><dd>growth ' + m.slopes.growth.toFixed(4) + ' · age ' + m.slopes.age.toFixed(4) + ' · breadth ' + m.slopes.breadth.toFixed(4) + '</dd>' +
      '<dt>Category dummy</dt><dd>' + (m.dummy_category ? esc(m.dummy_category) + ' ×' + m.dummy_multiple.toFixed(3) : 'none — falls back through the blend') + '</dd>' +
      '<dt>Category multiple</dt><dd>×' + m.category_multiple.toFixed(4) + ' (shrunk toward the global ×' + m.global_multiple.toFixed(4) + ')</dd>' +
      '</dl>' +
      '<p class="note">The ridge term is TVL times the fitted multiple for this protocol’s growth, age, breadth and category. The two median terms are TVL times the (shrunk) category median and the global median of market cap over TVL across the ' + RADAR.model.traded_count + ' traded protocols.</p>' +
      '</section>' +
      '<section class="panel"><h2>How to farm it</h2><ol class="steps">' + steps + '</ol>' +
      '<p class="muted">Each step states what it costs and how long it takes. Amounts are a first-farm size, not advice; a token may never launch, and a farm can lose money.</p></section>';
  }

  function liveHtml() {
    var rows = RADAR.live.map(function (p) {
      var mult = p.mcap_usd / p.tvl_usd;
      return '<tr><td><strong>' + esc(p.name) + '</strong><br><span class="slug">' + esc(p.slug) + '</span></td>' +
        '<td><span class="tag">' + esc(p.category || '—') + '</span></td>' +
        '<td class="num">' + money(p.mcap_usd) + '</td>' +
        '<td class="num">' + money(p.tvl_usd) + '</td>' +
        '<td class="num">×' + mult.toFixed(2) + '</td></tr>';
    }).join('');
    return '' +
      '<section class="panel"><h2>Live — traded protocols at market value</h2>' +
      '<p class="muted">The ' + RADAR.live.length + ' largest traded non-CEX protocols by market cap. These already have tokens, so they are not on the board — they are the comparables the model learns its multiples from.</p>' +
      '<div class="scroll"><table><thead><tr><th>Protocol</th><th>Category</th><th class="num">Market cap</th><th class="num">TVL</th><th class="num">Mcap / TVL</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
  }

  function excludedHtml() {
    var traded = 0, ruledOut = 0;
    RADAR.excluded.forEach(function (e) { if (e.has_token) traded += 1; else ruledOut += 1; });
    var rows = RADAR.excluded.map(function (e) {
      return '<tr><td><strong>' + esc(e.name) + '</strong><br><span class="slug">' + esc(e.slug) + '</span></td>' +
        '<td><span class="tag">' + esc(e.category || '—') + '</span></td>' +
        '<td>' + esc(e.reason) + '</td></tr>';
    }).join('');
    return '' +
      '<section class="panel"><h2>Excluded protocols — ' + RADAR.excluded.length + ' off the board</h2>' +
      '<p class="muted">' + traded + ' already record a token, and ' + ruledOut + ' more are pre-token but excluded by rule: a bridge, canonical bridge, liquid staking, liquid restaking, restaked-BTC or CEX category, a wrapped or staked name, an exchange name, or a version marker. Each row names the exact rule that removed it.</p>' +
      '<div class="scroll"><table><thead><tr><th>Protocol</th><th>Category</th><th>Why it is off the board</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
  }

  function coverageHtml() {
    var belowFloor = RADAR.rows.filter(function (r) { return r.tvl_usd < RADAR.floor_usd; }).length;
    var extra = RADAR.rows.length - RADAR.coverage.total;
    var aboveFloor = extra - belowFloor;
    return '' +
      '<section class="panel"><h2>Watchlist coverage — ' + RADAR.coverage.covered + '/' + RADAR.coverage.total + '</h2>' +
      '<p>Every one of the snapshot’s ' + RADAR.coverage.total + ' watchlist protocols is on the board. The watchlist is a floor, never a ceiling: the board also ranks ' + extra + ' pre-token protocols the watchlist does not name — ' + belowFloor + ' below the ' + moneyFull(RADAR.floor_usd) + ' floor and ' + aboveFloor + ' at or above it that the house’s rule left out on its fuller record (the snapshot carries no parent-protocol field, so the radar ranks them on their own figures).</p></section>';
  }

  // ---------- render ----------

  function render() {
    var params = readHash();
    if (params.category) state.category = params.category;
    if (params.detail) {
      app.innerHTML = '<div class="wrap">' + headerHtml() + detailHtml(params.detail) + modelCardHtml() + '</div>';
      window.scrollTo(0, 0);
      return;
    }
    app.innerHTML = '<div class="wrap">' + headerHtml() + boardHtml() +
      '<div class="grid">' + modelCardHtml() + coverageHtml() + '</div>' +
      liveHtml() + excludedHtml() +
      '<p class="footer">Token Radar ' + esc(RADAR.model.version) + ' · snapshot ' + esc(RADAR.as_of) + ' · ' + esc(RADAR.source) + ' · Implied values are the model’s claim from the snapshot’s own figures; no token launch is predicted.</p></div>';
    bindBoard();
  }

  function bindBoard() {
    var q = document.getElementById('q');
    var cat = document.getElementById('cat');
    if (q) q.addEventListener('input', function () { state.query = q.value; render(); var next = document.getElementById('q'); if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); } });
    if (cat) cat.addEventListener('change', function () { state.category = cat.value; setHash({ category: cat.value === 'all' ? '' : cat.value }); render(); });
    var heads = app.querySelectorAll('th[data-sort]');
    heads.forEach(function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = key === 'name' || key === 'category' ? 1 : -1; }
        render();
      });
    });
    var rows = app.querySelectorAll('tbody tr[data-slug]');
    rows.forEach(function (tr) {
      tr.addEventListener('click', function () { setHash({ detail: tr.getAttribute('data-slug') }); render(); });
    });
  }

  window.addEventListener('hashchange', render);
  render();
})();
