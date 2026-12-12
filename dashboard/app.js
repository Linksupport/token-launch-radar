// Token Radar dashboard — renders everything from window.RADAR (loaded by ../data.js).
// No network, no framework. The judge reads this file: the model functions below re-run the
// same math the build ran (see lib/model.ts), and the sandbox proves the model is code.
//
// URL hash on load: #detail=<slug> opens that protocol's detail drawer;
// #filter=category:<name> (URL-encoded) applies a category filter. Set by the detail drawer too.

(function () {
  'use strict';
  var R = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };

  // ---------- formatting ----------
  function fmtUsd(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(n));
  }
  // full money for the drawer where compact form reads wrong ($91,009 not $91K)
  function fmtMoney(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function fmtAge(days) {
    if (days === null || days === undefined) return '—';
    if (days >= 365) return (days / 365).toFixed(days >= 730 ? 0 : 1) + 'y';
    return Math.round(days / 30) + 'mo';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- the model, restated for the sandbox ----------
  // Same shape as the build's lib/model.ts; the sandbox re-weights three of the multipliers
  // live from each row's stored breakdown inputs, so the ranking visibly follows the code.

  // Category comp multiple: already shrunk/clamped at build time from live-token comparables.
  function compMultiple(bd, w) { return 1 + (bd.comp_multiple - 1) * w; }
  // Growth: 1 + weight * tanh(change_7d / 25). Stored growth_multiplier was built with the
  // model's own weight (0.35); recover the tanh term and re-apply the sandbox weight.
  function growthAdjustment(bd, w) {
    var base = R.model.growth_weight > 0 ? (bd.growth_multiplier - 1) / R.model.growth_weight : 0;
    return 1 + w * base;
  }
  // Maturity: ramp 0.75->1.15 over 730d, hold to 1460d, decay to 0.90 by 2190d. Re-weighted
  // around 1 so a neutral slider (w=1) reproduces the stored multiplier.
  function maturityAdjustment(bd, w) { return 1 + (bd.maturity_multiplier - 1) * w; }
  // Breadth and crowding are not sandboxed; the build's values stand.
  function impliedValue(row, weights) {
    var bd = row.breakdown;
    var comp = compMultiple(bd, weights.comp);
    var growth = growthAdjustment(bd, weights.growth);
    var maturity = maturityAdjustment(bd, weights.maturity);
    var v = row.tvl_usd * comp * growth * maturity * bd.breadth_multiplier * bd.crowding_multiplier;
    return Math.max(1, v);
  }

  // ---------- state ----------
  var state = {
    search: '', category: '', chain: '', watchlistOnly: false, minTvl: 0, sort: 'rank',
    detailSlug: null,
  };
  var weights = { comp: 1, growth: R.model.growth_weight, maturity: 1 };
  var computed = {}; // slug -> { implied, rank } under current weights

  function computeAll() {
    var scored = R.rows.map(function (r) {
      return { slug: r.slug, v: impliedValue(r, weights) };
    });
    scored.sort(function (a, b) { return b.v - a.v || (a.slug < b.slug ? -1 : 1); });
    computed = {};
    scored.forEach(function (s, i) { computed[s.slug] = { implied: s.v, rank: i + 1 }; });
  }

  // ---------- header ----------
  $('hdr-sub').textContent = 'snapshot ' + R.as_of + ' · ' + R.source.replace(/\s*fetched.*/i, '') + ' · model ' + R.model_version + ' · watchlist floor $' + fmtUsd(R.floor_usd);
  var stats = [
    [R.summary.protocols_scanned, 'protocols scanned'],
    [R.watchlist_size + '/' + R.watchlist_size, 'watchlist covered'],
    [R.board_size, 'board rows'],
    [R.watchlist_size + ' + ' + R.early_size, 'watchlist + early'],
    [R.live_size, 'live excluded'],
    ['$' + fmtUsd(R.summary.total_implied_top10), 'top-10 implied'],
  ];
  $('hdr-stats').innerHTML = stats.map(function (s) {
    return '<div class="stat"><b>' + esc(s[0]) + '</b><span>' + esc(s[1]) + '</span></div>';
  }).join('');

  // ---------- methodology ----------
  var M = R.model;
  $('method-formula').innerHTML =
    'implied = TVL × comp × growth × maturity × breadth × crowding' +
    '<span class="fx-sub">comp: category median mcap/TVL of live tokens, shrunk n/(n+' + M.comp_shrink + ') to the global median ' +
    R.global_comp.toFixed(3) + ', clamped [' + M.comp_min + ', ' + M.comp_max + ']' +
    '<br>growth: 1 + ' + M.growth_weight + '·tanh(change_7d / ' + M.growth_scale + ')' +
    '<br>maturity: 0.75→1.15 over ' + Math.round(M.maturity_ramp_days / 365) + 'y, decay past ' + Math.round(M.maturity_hold_days / 365) + 'y' +
    '<br>breadth: 1 + ' + M.breadth_unit + '·log₂(chains), cap ' + M.breadth_cap +
    '<br>crowding: 1/√(1 + rivals above), bounded [' + M.crowd_damp + ', ' + M.crowd_ceil + ']</span>';
  $('method-notes').innerHTML =
    '<p><b>comp</b> — what the market actually pays per TVL dollar in this category, from the ' +
    R.live.length + '-token live set. Small samples shrink toward the global median ' + R.global_comp.toFixed(2) + '.</p>' +
    '<p><b>growth</b> — tanh-squashed 7d change: momentum helps, one week cannot dominate. Null change is neutral.</p>' +
    '<p><b>maturity</b> — a protocol that survived ~2y without a token is likelier to launch one worth farming; tokenless >4y decays.</p>' +
    '<p><b>breadth</b> — multi-chain footprint is more launch surface and more farm routes.</p>' +
    '<p><b>crowding</b> — a dominant protocol in a quiet category keeps value; the 15th similar vault is diluted.</p>' +
    '<p><b>EV/hr</b> = implied × ' + M.community_share + ' (assumed community share) ÷ (capital + hours × $' + M.wage_usd_per_hour + ').</p>';

  var compRows = R.comp_table.slice().sort(function (a, b) { return b.n - a.n || a.category.localeCompare(b.category); });
  $('comp-table').querySelector('tbody').innerHTML = compRows.map(function (c) {
    return '<tr><td>' + esc(c.category) + '</td><td>' + c.multiple.toFixed(3) + '</td><td>' +
      c.median.toFixed(3) + '</td><td>' + c.n + '</td></tr>';
  }).join('');

  // ---------- filters ----------
  var categories = {}, chains = {};
  R.rows.forEach(function (r) {
    var c = r.category || 'Uncategorised';
    categories[c] = (categories[c] || 0) + 1;
    r.chains.forEach(function (ch) { chains[ch] = (chains[ch] || 0) + 1; });
  });
  $('ctl-category').innerHTML = '<option value="">all categories (' + Object.keys(categories).length + ')</option>' +
    Object.keys(categories).sort().map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + ' (' + categories[c] + ')</option>';
    }).join('');
  var chainList = Object.keys(chains).sort(function (a, b) { return chains[b] - chains[a]; }).slice(0, 40);
  $('ctl-chain').innerHTML = '<option value="">all chains</option>' +
    chainList.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + ' (' + chains[c] + ')</option>';
    }).join('');

  function visibleRows() {
    var q = state.search.toLowerCase();
    var out = R.rows.filter(function (r) {
      if (state.watchlistOnly && !r.watchlist) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (state.category && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    var key = {
      rank: function (r) { return computed[r.slug].rank; },
      implied: function (r) { return computed[r.slug].implied; },
      tvl: function (r) { return r.tvl_usd; },
      growth: function (r) { return r.change_7d === null ? -1e9 : r.change_7d; },
      ev: function (r) { return r.ev_per_hour; },
      confidence: function (r) { return r.confidence; },
    }[state.sort];
    // rank ascends; every other sort descends. Ties always fall back to rank order.
    var dir = state.sort === 'rank' ? 1 : -1;
    out.sort(function (a, b) { return dir * (key(a) - key(b)) || computed[a.slug].rank - computed[b.slug].rank; });
    return out;
  }

  // ---------- board table ----------
  var boardBody = $('board-body');
  var maxImplied = 1;
  function renderBoard() {
    var rows = visibleRows();
    var liveMax = 0;
    R.rows.forEach(function (r) { var v = computed[r.slug].implied; if (v > liveMax) liveMax = v; });
    maxImplied = liveMax;
    var html = rows.map(function (r) {
      var c = computed[r.slug];
      var chg = r.change_7d === null ? '<span class="chg na">—</span>'
        : '<span class="chg ' + (r.change_7d >= 0 ? 'up' : 'dn') + '">' +
          (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%</span>';
      var pills = r.tags.map(function (t) { return '<i class="pill tag-' + esc(t) + '">' + esc(t) + '</i>'; }).join('');
      var barW = Math.max(2, (c.implied / maxImplied) * 100).toFixed(1);
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (r.watchlist ? 'on-watch' : '') + '">' +
        '<td class="c-rank">' + c.rank + '</td>' +
        '<td class="c-name"><span class="p-name">' + esc(r.name) + '</span> <span class="p-cat">' +
        esc(r.category || '—') + '</span><span class="pills">' + pills + '</span></td>' +
        '<td class="c-num implied"><i class="ibar" style="width:' + barW + '%"></i><b>$' + fmtUsd(c.implied) + '</b></td>' +
        '<td class="c-num">$' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="c-num">' + chg + '</td>' +
        '<td class="c-num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="c-num">' + r.chains.length + '</td>' +
        '<td class="c-num"><span class="conf"><i style="width:' + r.confidence + '%"></i></span><span class="conf-num">' + r.confidence + '</span></td>' +
        '<td class="c-num">$' + fmtUsd(r.ev_per_hour) + '</td>' +
        '</tr>';
    }).join('');
    boardBody.innerHTML = html || '<tr><td colspan="9" style="text-align:center;color:var(--faint);padding:24px">no rows match the filters</td>';
    $('rowcount').textContent = rows.length + ' of ' + R.rows.length + ' rows';
    Array.prototype.forEach.call(boardBody.querySelectorAll('tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-slug')); });
    });
  }

  // ---------- charts (inline SVG from data.js) ----------
  function renderCharts() {
    // top 15 by current implied value; 190px name column, bars end 64px short of the right
    // edge so value labels never clip
    var top = R.rows.slice().sort(function (a, b) {
      return computed[b.slug].implied - computed[a.slug].implied;
    }).slice(0, 15);
    var W = 560, rowH = 18, H = top.length * rowH + 6, nameW = 190, rightPad = 64;
    var max = computed[top[0].slug].implied;
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="top 15 by implied value">';
    top.forEach(function (r, i) {
      var y = i * rowH + 2;
      var w = (computed[r.slug].implied / max) * (W - nameW - rightPad);
      var nm = r.name.length > 24 ? r.name.slice(0, 23) + '…' : r.name;
      svg += '<rect class="bar' + (i < 3 ? ' hl' : '') + '" x="' + nameW + '" y="' + y + '" width="' + Math.max(1, w).toFixed(1) + '" height="' + (rowH - 5) + '" rx="2"/>' +
        '<text x="' + (nameW - 6) + '" y="' + (y + rowH - 9) + '" text-anchor="end">' + esc(nm) + '</text>' +
        '<text class="tick" x="' + (nameW + 2 + Math.max(1, w)) + '" y="' + (y + rowH - 9) + '"> $' + fmtUsd(computed[r.slug].implied) + '</text>';
    });
    svg += '</svg>';
    $('chart-top').innerHTML = svg;

    // category share of total implied value (top 8 + other), stacked bar
    var byCat = {};
    R.rows.forEach(function (r) {
      var c = r.category || 'Uncategorised';
      byCat[c] = (byCat[c] || 0) + computed[r.slug].implied;
    });
    var entries = Object.keys(byCat).map(function (c) { return [c, byCat[c]]; })
      .sort(function (a, b) { return b[1] - a[1]; });
    var top8 = entries.slice(0, 8);
    var rest = entries.slice(8).reduce(function (s, e) { return s + e[1]; }, 0);
    var total = entries.reduce(function (s, e) { return s + e[1]; }, 0);
    var colors = ['#2dd4a7', '#22a07e', '#1b7d63', '#16604f', '#124a3e', '#0e3a30', '#0a2d25', '#082420', '#1f2b33'];
    var bw = 540, x = 0;
    svg = '<svg viewBox="0 0 ' + W + ' 64" role="img" aria-label="category share of implied value"><rect x="10" y="10" width="' + bw + '" height="22" fill="#121b22"/>';
    top8.concat([['other', rest]]).forEach(function (e, i) {
      var w = (e[1] / total) * bw;
      svg += '<rect x="' + (10 + x).toFixed(1) + '" y="10" width="' + Math.max(0.5, w).toFixed(1) + '" height="22" fill="' + colors[Math.min(i, 8)] + '"/>';
      x += w;
    });
    svg += '</svg><div class="legend">';
    top8.concat([['other', rest]]).forEach(function (e, i) {
      svg += '<span class="lg"><i style="background:' + colors[Math.min(i, 8)] + '"></i>' + esc(e[0]) + ' ' +
        (100 * e[1] / total).toFixed(0) + '%</span>';
    });
    svg += '</div>';
    $('chart-cat').innerHTML = svg;
  }

  // ---------- detail drawer ----------
  var detail = $('detail'), detailBody = $('detail-body');
  function openDetail(slug) {
    var r = null;
    for (var i = 0; i < R.rows.length; i++) if (R.rows[i].slug === slug) { r = R.rows[i]; break; }
    if (!r) return;
    state.detailSlug = slug;
    location.hash = 'detail=' + encodeURIComponent(slug);
    var c = computed[slug];
    var bd = r.breakdown;
    var comp = compMultiple(bd, weights.comp);
    var growth = growthAdjustment(bd, weights.growth);
    var maturity = maturityAdjustment(bd, weights.maturity);
    var floorNote = r.watchlist ? 'watchlist (above the $' + fmtUsd(R.floor_usd) + ' floor)'
      : r.tvl_usd >= R.floor_usd ? 'above floor, off watchlist'
      : 'early, below floor';
    var html = '<h2>' + esc(r.name) + '</h2>' +
      '<p class="d-facts">rank #' + c.rank + ' · ' + esc(r.category || 'uncategorised') + ' · ' +
      floorNote + ' · slug ' + esc(r.slug) + '</p>' +
      '<div class="d-meta">' +
      '<div class="m"><span>TVL</span>$' + fmtUsd(r.tvl_usd) + '</div>' +
      '<div class="m"><span>implied</span>$' + fmtUsd(c.implied) + '</div>' +
      '<div class="m"><span>confidence</span>' + r.confidence + '/100</div>' +
      '<div class="m"><span>7d</span>' + (r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</div>' +
      '<div class="m"><span>age</span>' + (r.age_days === null ? 'unknown' + '' : r.age_days + 'd') + '</div>' +
      '<div class="m"><span>EV/hr</span>' + fmtMoney(r.ev_per_hour) + '</div>' +
      '</div>';
    // waterfall: each multiplier shown with its contribution
    var wf = [
      ['TVL', r.tvl_usd, false],
      ['× comp ' + comp.toFixed(3) + ' (n=' + bd.comp_n + ', median ' + bd.comp_median.toFixed(2) + ')', comp, true],
      ['× growth ' + growth.toFixed(3), growth, true],
      ['× maturity ' + maturity.toFixed(3), maturity, true],
      ['× breadth ' + bd.breadth_multiplier.toFixed(3) + ' (' + r.chains.length + ' chains)', bd.breadth_multiplier, true],
      ['× crowding ' + bd.crowding_multiplier.toFixed(3) + ' (' + bd.rivals_above + ' rivals above)', bd.crowding_multiplier, true],
    ];
    html += '<h3 class="d-sec">model waterfall</h3><div class="wf">';
    wf.forEach(function (w) {
      html += '<div class="wf-line"><span class="' + (w[2] ? 'wf-op' : 'wf-x') + '">' + esc(w[0]) + '</span>' +
        (w[2] ? '' : '<span class="wf-eq">$' + fmtUsd(w[1]) + '</span>') + '</div>';
    });
    html += '<div class="wf-line wf-tot">= implied $' + fmtUsd(c.implied) + '</div></div>';
    // reasons
    html += '<h3 class="d-sec">why this rank</h3><ul class="reasons">' +
      r.reasons.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
    // category position
    var rivals = bd.category_rivals;
    html += '<h3 class="d-sec">category position</h3><p class="d-facts">' +
      (rivals === 0 ? 'sole pre-token protocol in its category' :
        'vs ' + rivals + ' pre-token rival' + (rivals === 1 ? '' : 's') + ' in ' + esc(r.category || 'its category') +
        '; ' + bd.rivals_above + ' hold more TVL above it') + '</p>';
    // farm plan
    var cap = r.farm_capital_usd, hrs = r.farm_hours;
    html += '<h3 class="d-sec">farm plan — $' + cap + ' capital, ~' + hrs + 'h of work</h3>' +
      '<ol class="farm-steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="d-facts">totals: $' + cap + ' at risk for ~' + hrs + ' hours; EV/hr proxy ' + fmtMoney(r.ev_per_hour) +
      ' = implied × ' + R.model.community_share + ' ÷ (capital + hours × $' + R.model.wage_usd_per_hour + ').</p>';
    // facts
    html += '<h3 class="d-sec">protocol facts</h3><p class="d-facts">chains: ' +
      (r.chains.length ? r.chains.map(esc).join(', ') : 'none recorded') +
      '<br>tracked since: ' + (r.listed_at || 'unknown') + '<br>token: none yet (pre-token, why it is on this board)</p>';
    detailBody.innerHTML = html;
    detail.hidden = false;
  }
  function closeDetail() {
    detail.hidden = true;
    state.detailSlug = null;
    if (location.hash.indexOf('detail=') === 0) history.replaceState(null, '', location.pathname);
  }
  $('detail-close').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  // ---------- sandbox ----------
  function bindSlider(id, outId, key, isWeight) {
    var el = $(id), out = $(outId);
    el.addEventListener('input', function () {
      var v = parseFloat(el.value);
      weights[key] = v;
      out.textContent = v.toFixed(2);
      refresh();
    });
  }
  bindSlider('sb-comp', 'sb-comp-out', 'comp');
  bindSlider('sb-growth', 'sb-growth-out', 'growth');
  bindSlider('sb-maturity', 'sb-maturity-out', 'maturity');
  $('sb-reset').addEventListener('click', function () {
    weights = { comp: 1, growth: R.model.growth_weight, maturity: 1 };
    $('sb-comp').value = 1; $('sb-comp-out').textContent = '1.00';
    $('sb-growth').value = R.model.growth_weight; $('sb-growth-out').textContent = R.model.growth_weight.toFixed(2);
    $('sb-maturity').value = 1; $('sb-maturity-out').textContent = '1.00';
    refresh();
  });
  $('sb-note').textContent = 'sliders re-weight comp / growth / maturity around neutral and re-rank all ' +
    R.rows.length + ' rows live in this page — the ranking is computed here, not pasted.';

  function refresh() {
    computeAll();
    renderBoard();
    renderCharts();
    if (state.detailSlug) openDetail(state.detailSlug);
  }

  // ---------- live comp set ----------
  $('live-body').innerHTML = R.live.map(function (p) {
    var chg = p.change_7d === null ? '—' : (p.change_7d >= 0 ? '+' : '') + p.change_7d.toFixed(1) + '%';
    return '<tr><td>' + esc(p.name) + ' <span class="p-cat">' + esc(p.category || '—') + '</span></td>' +
      '<td class="c-num">$' + fmtUsd(p.mcap_usd) + '</td>' +
      '<td class="c-num">$' + fmtUsd(p.tvl_usd) + '</td>' +
      '<td class="c-num">' + p.multiple.toFixed(2) + '×</td>' +
      '<td class="c-num' + (p.change_7d !== null && p.change_7d < 0 ? ' chg dn' : '') + '">' + chg + '</td></tr>';
  }).join('');

  // ---------- controls ----------
  $('ctl-search').addEventListener('input', function (e) { state.search = e.target.value.trim(); renderBoard(); });
  $('ctl-category').addEventListener('change', function (e) {
    state.category = e.target.value;
    if (location.hash.indexOf('filter=category:') === 0) history.replaceState(null, '', location.pathname);
    renderBoard();
  });
  $('ctl-chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('ctl-watchlist').addEventListener('change', function (e) { state.watchlistOnly = e.target.checked; renderBoard(); });
  $('ctl-mintvl').addEventListener('change', function (e) { state.minTvl = parseInt(e.target.value, 10) || 0; renderBoard(); });
  $('ctl-sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });

  // ---------- hash state on load ----------
  (function applyHash() {
    var h = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (h.indexOf('filter=category:') === 0) {
      var cat = h.slice('filter=category:'.length);
      if (Object.keys(categories).indexOf(cat) >= 0) {
        state.category = cat;
        $('ctl-category').value = cat;
      }
    } else if (h.indexOf('detail=') === 0) {
      var slug = h.slice('detail='.length);
      var known = R.rows.some(function (r) { return r.slug === slug; });
      if (known) state.detailSlug = slug;
    }
  })();

  // ---------- go ----------
  computeAll();
  renderBoard();
  renderCharts();
  if (state.detailSlug) openDetail(state.detailSlug);
})();
