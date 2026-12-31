/* charts.js — 所有 Chart.js 图表渲染与 PNG 导出（全局对象 AlCharts） */
(function () {
  'use strict';

  var REGISTRY = {};
  var PALETTE = ['#1f5fbf', '#0f8b8d', '#d97706', '#7c3aed', '#be123c', '#4d7c0f', '#0369a1', '#a16207', '#64748b', '#9333ea'];
  var STATUS_COLORS = { ok: '#2e7d32', suspect: '#d97706', stale: '#64748b', failed: '#b91c1c' };
  var STATUS_LABELS = { ok: '正常 ok', suspect: '存疑 suspect', stale: '滞后 stale', failed: '失败 failed' };
  var colorMap = {};

  function $(id) { return document.getElementById(id); }
  function num(v) { var n = Number(v); return (v === null || v === undefined || v === '' || isNaN(n)) ? null : n; }
  function avgOf(r) { var a = num(r.price_avg); return a !== null ? a : num(r.price); }
  function fmt(v, digits) {
    var n = num(v);
    if (n === null) return '—';
    return n.toLocaleString('zh-CN', { minimumFractionDigits: digits === undefined ? 0 : digits, maximumFractionDigits: digits === undefined ? 2 : digits });
  }
  function fmtSigned(v) {
    var n = num(v);
    if (n === null) return '—';
    return (n > 0 ? '+' : '') + fmt(n);
  }
  function validRec(r) {
    if (r.status === 'failed') return false;
    var a = avgOf(r);
    return a !== null && a > 0;
  }
  function colorFor(key) {
    if (!colorMap[key]) {
      var idx = Object.keys(colorMap).length % PALETTE.length;
      colorMap[key] = PALETTE[idx];
    }
    return colorMap[key];
  }
  function uniq(arr) { var seen = {}, out = []; arr.forEach(function (x) { if (!seen[x]) { seen[x] = 1; out.push(x); } }); return out; }
  function sortedDates(recs) { return uniq(recs.map(function (r) { return r.date; })).sort(); }
  function addDays(dateStr, delta) {
    var d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function toggleEmpty(canvasId, isEmpty, msg) {
    var el = $(canvasId + 'Empty');
    if (!el) return;
    if (msg) el.textContent = msg;
    el.classList.toggle('show', !!isEmpty);
  }
  function destroy(id) {
    if (REGISTRY[id]) { try { REGISTRY[id].destroy(); } catch (e) {} delete REGISTRY[id]; }
  }

  var baseOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 }, padding: 10 } },
      tooltip: { titleFont: { size: 12 }, bodyFont: { size: 12 }, callbacks: {} }
    },
    scales: {
      x: { ticks: { font: { size: 10.5 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 }, grid: { color: '#eef2f7' } },
      y: { ticks: { font: { size: 11 } }, grid: { color: '#eef2f7' } }
    }
  };
  function cloneOptions() { return JSON.parse(JSON.stringify(baseOptions)); }

  /* ---------------- 1. 价格趋势折线 ---------------- */
  function renderTrend(filtered, days) {
    var id = 'chartTrend';
    destroy(id);
    var recs = filtered.filter(validRec);
    var note = $('trendNote');
    if (!recs.length) {
      toggleEmpty(id, true, '当前筛选下暂无有效价格记录');
      if (note) note.textContent = '';
      return;
    }
    var maxDate = recs.map(function (r) { return r.date; }).sort().slice(-1)[0];
    var minDate = addDays(maxDate, -(days - 1));
    var view = recs.filter(function (r) { return r.date >= minDate && r.date <= maxDate; });
    if (!view.length) { toggleEmpty(id, true, '所选时间范围内暂无记录'); return; }
    toggleEmpty(id, false);
    var labels = sortedDates(view);
    var groups = {};
    view.forEach(function (r) {
      var key = r.category + '·' + r.spec + '·' + r.market + '·' + r.source;
      if (!groups[key]) groups[key] = { key: key, byDate: {} };
      groups[key].byDate[r.date] = r;
    });
    var keys = Object.keys(groups).sort();
    var datasets = keys.map(function (key) {
      var g = groups[key];
      var meta = {};
      var data = labels.map(function (d) {
        if (g.byDate[d]) { meta[d] = g.byDate[d]; return avgOf(g.byDate[d]); }
        return null;
      });
      return {
        label: key, data: data, _meta: meta,
        borderColor: colorFor(key), backgroundColor: colorFor(key),
        borderWidth: 2, pointRadius: 3, pointHoverRadius: 5, tension: 0.2, spanGaps: true
      };
    });
    var opts = cloneOptions();
    opts.plugins.tooltip.callbacks.afterLabel = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.label];
      if (!m) return '';
      var lines = [];
      if (m.price_low !== null && m.price_low !== undefined) lines.push('区间：' + fmt(m.price_low) + ' ~ ' + fmt(m.price_high));
      lines.push('数据日期：' + (m.data_date || m.date) + '  状态：' + (STATUS_LABELS[m.status] || m.status));
      if (m.change !== null && m.change !== undefined) lines.push('涨跌：' + fmtSigned(m.change));
      if (m.contract) lines.push('合约：' + m.contract);
      return lines;
    };
    REGISTRY[id] = new Chart($(id).getContext('2d'), { type: 'line', data: { labels: labels, datasets: datasets }, options: opts });
    if (note) note.textContent = '当前窗口：' + minDate + ' ~ ' + maxDate + '（最近 ' + days + ' 天，按记录日期）；共 ' + datasets.length + ' 条序列。每条线为单一 类别·品种·市场·来源，不合并不同口径。';
  }

  /* ---------------- 2. 多来源 / 多市场对比（严格同一 spec + category） ---------------- */
  function pickPrimaryGroup(recs, specFilter, catFilter) {
    var valid = recs.filter(validRec);
    var groups = {};
    valid.forEach(function (r) {
      var k = r.spec + '\u0001' + r.category;
      if (!groups[k]) groups[k] = { spec: r.spec, category: r.category, count: 0, sources: {}, markets: {} };
      groups[k].count++;
      groups[k].sources[r.source] = 1;
      groups[k].markets[r.market] = 1;
    });
    var list = Object.keys(groups).map(function (k) {
      var g = groups[k];
      g.sourceCount = Object.keys(g.sources).length;
      return g;
    });
    if (!list.length) return null;
    if (specFilter && catFilter) {
      var hit = list.filter(function (g) { return g.spec === specFilter && g.category === catFilter; })[0];
      if (hit) return hit;
    }
    list.sort(function (a, b) {
      if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount;
      var ap = a.category === '现货' ? 1 : 0, bp = b.category === '现货' ? 1 : 0;
      if (bp !== ap) return bp - ap;
      return b.count - a.count;
    });
    return list[0];
  }

  function renderCompare(filtered, specFilter, catFilter) {
    var id = 'chartCompare';
    destroy(id);
    var note = $('compareNote');
    var g = pickPrimaryGroup(filtered, specFilter, catFilter);
    if (!g) {
      toggleEmpty(id, true, '当前筛选下暂无多来源对比数据');
      if (note) note.textContent = '';
      return;
    }
    var recs = filtered.filter(function (r) { return validRec(r) && r.spec === g.spec && r.category === g.category; });
    var labels = sortedDates(recs);
    var series = {};
    recs.forEach(function (r) {
      var k = r.source + ' · ' + r.market;
      if (!series[k]) series[k] = { byDate: {} };
      series[k].byDate[r.date] = r;
    });
    var keys = Object.keys(series).sort();
    var datasets = keys.map(function (k) {
      var meta = {};
      var data = labels.map(function (d) {
        var r = series[k].byDate[d];
        if (r) { meta[d] = r; return avgOf(r); }
        return null;
      });
      return {
        label: k, data: data, _meta: meta,
        borderColor: colorFor(g.category + '|' + k), backgroundColor: colorFor(g.category + '|' + k),
        borderWidth: 2, pointRadius: 3, tension: 0.2, spanGaps: true
      };
    });
    toggleEmpty(id, false);
    var opts = cloneOptions();
    opts.plugins.tooltip.callbacks.afterLabel = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.label];
      if (!m) return '';
      var lines = ['来源：' + m.source + '  市场：' + m.market];
      if (m.price_low !== null && m.price_low !== undefined) lines.push('区间：' + fmt(m.price_low) + ' ~ ' + fmt(m.price_high));
      lines.push('数据日期：' + (m.data_date || m.date) + '  状态：' + (STATUS_LABELS[m.status] || m.status));
      if (m.contract) lines.push('合约：' + m.contract);
      return lines;
    };
    REGISTRY[id] = new Chart($(id).getContext('2d'), { type: 'line', data: { labels: labels, datasets: datasets }, options: opts });
    if (note) note.textContent = '当前对比口径：' + g.spec + ' · ' + g.category + '（共 ' + keys.length + ' 个来源/市场）；仅在相同 spec + category 内对比，期货 / 现货 / 基准价 / 废铝 / 钢厂采购价不混图。';
  }

  /* ---------------- 3. 基差 / 价差 ---------------- */
  function renderBasis(dateFilteredAuto) {
    var id = 'chartBasis';
    destroy(id);
    var note = $('basisNote');
    var recs = dateFilteredAuto.filter(validRec);
    var spotRecs = recs.filter(function (r) { return r.category === '现货' && r.spec === 'A00铝' && /长江/.test(r.market || ''); });
    if (!spotRecs.length) spotRecs = recs.filter(function (r) { return r.category === '现货' && /长江/.test(r.market || ''); });
    if (!spotRecs.length) spotRecs = recs.filter(function (r) { return r.category === '现货'; });
    var futRecs = recs.filter(function (r) { return r.category === '期货'; });
    var spotBy = {}, futBy = {};
    spotRecs.forEach(function (r) { if (!spotBy[r.date]) spotBy[r.date] = r; });
    futRecs.forEach(function (r) { if (!futBy[r.date]) futBy[r.date] = r; });
    var dates = Object.keys(spotBy).filter(function (d) { return futBy[d]; }).sort();
    if (!dates.length) {
      toggleEmpty(id, true, '暂无基差数据（需同一记录日期同时存在现货与期货记录）');
      if (note) note.textContent = '';
      return;
    }
    var meta = {};
    var data = dates.map(function (d) {
      var s = spotBy[d], f = futBy[d];
      var diff = avgOf(s) - avgOf(f);
      meta[d] = { basis: diff, s: s, f: f };
      return diff;
    });
    toggleEmpty(id, false);
    var opts = cloneOptions();
    opts.plugins.legend.display = false;
    opts.plugins.tooltip.callbacks.label = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.label];
      if (!m) return '';
      return '基差（现货均价 − 期货）：' + fmtSigned(m.basis);
    };
    opts.plugins.tooltip.callbacks.afterLabel = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.label];
      if (!m) return '';
      return [
        '现货：' + m.s.source + ' ' + m.s.market + ' ' + fmt(avgOf(m.s)) + '（数据日期 ' + (m.s.data_date || m.s.date) + '）',
        '期货：' + m.f.source + ' ' + (m.f.contract || '') + ' ' + fmt(avgOf(m.f)) + '（数据日期 ' + (m.f.data_date || m.f.date) + '）'
      ];
    };
    REGISTRY[id] = new Chart($(id).getContext('2d'), {
      type: 'bar',
      data: { labels: dates, datasets: [{
        label: '长江 A00铝现货均价 − SHFE 沪铝主力结算价', data: data, _meta: meta,
        backgroundColor: data.map(function (v) { return v >= 0 ? 'rgba(31,95,191,.65)' : 'rgba(190,18,60,.6)'; }),
        borderColor: data.map(function (v) { return v >= 0 ? '#1f5fbf' : '#be123c'; }),
        borderWidth: 1, borderRadius: 3, maxBarThickness: 46
      }] },
      options: opts
    });
    if (note) note.textContent = '口径：长江 A00铝现货均价 − SHFE 沪铝主力结算价（按记录日期配对，仅取当日同时存在现货与期货的记录；受日期范围与来源多选影响，不受品种/类别单选限制）。';
  }

  /* ---------------- 4. 来源对比柱状图 ---------------- */
  function renderBar(filtered, specFilter, catFilter) {
    var id = 'chartBar';
    destroy(id);
    var note = $('barNote');
    var g = pickPrimaryGroup(filtered, specFilter, catFilter);
    if (!g) { toggleEmpty(id, true, '当前筛选下暂无来源对比数据'); if (note) note.textContent = ''; return; }
    var recs = filtered.filter(function (r) { return validRec(r) && r.spec === g.spec && r.category === g.category; });
    var latest = recs.map(function (r) { return r.date; }).sort().slice(-1)[0];
    var rows = recs.filter(function (r) { return r.date === latest; });
    var map = {};
    rows.forEach(function (r) { map[r.source + ' · ' + r.market] = r; });
    var keys = Object.keys(map).sort();
    if (!keys.length) { toggleEmpty(id, true, '暂无数据'); return; }
    toggleEmpty(id, false);
    var opts = cloneOptions();
    opts.plugins.legend.display = false;
    opts.scales.x.distribution = 'series';
    opts.scales.x.ticks.maxRotation = 25;
    opts.scales.x.ticks.autoSkip = false;
    opts.scales.x.ticks.maxTicksLimit = 20;
    var dataset = {
      label: latest + ' 价格',
      data: keys.map(function (k) { return avgOf(map[k]); }),
      _meta: keys.map(function (k) { return map[k]; }),
      backgroundColor: keys.map(function (k) {
        var st = map[k].status;
        return st === 'suspect' ? 'rgba(217,119,6,.65)' : st === 'stale' ? 'rgba(100,116,139,.55)' : 'rgba(31,95,191,.65)';
      }),
      borderColor: keys.map(function (k) {
        var st = map[k].status;
        return st === 'suspect' ? '#b45309' : st === 'stale' ? '#475569' : '#1f5fbf';
      }),
      borderWidth: 1, borderRadius: 4, maxBarThickness: 90
    };
    opts.plugins.tooltip.callbacks.label = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.dataIndex];
      if (!m) return '';
      return '均价/价格：' + fmt(avgOf(m)) + (m.unit ? ' ' + m.unit : '');
    };
    opts.plugins.tooltip.callbacks.afterLabel = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.dataIndex];
      if (!m) return '';
      var lines = [];
      if (m.price_low !== null && m.price_low !== undefined) lines.push('区间：' + fmt(m.price_low) + ' ~ ' + fmt(m.price_high));
      lines.push('类别：' + m.category + '  数据日期：' + (m.data_date || m.date));
      lines.push('状态：' + (STATUS_LABELS[m.status] || m.status));
      if (m.contract) lines.push('合约：' + m.contract);
      return lines;
    };
    REGISTRY[id] = new Chart($(id).getContext('2d'), { type: 'bar', data: { labels: keys, datasets: [dataset] }, options: opts });
    if (note) note.textContent = '日期 ' + latest + '（' + g.spec + ' · ' + g.category + '）；仅同一 spec + category 内对比；柱色：蓝=正常，橙=存疑，灰=滞后。';
  }

  /* ---------------- 5. 状态分布 ---------------- */
  function renderStatus(filtered) {
    var id = 'chartStatus';
    destroy(id);
    var counts = { ok: 0, suspect: 0, stale: 0, failed: 0 };
    filtered.forEach(function (r) { if (counts[r.status] !== undefined) counts[r.status]++; });
    var total = counts.ok + counts.suspect + counts.stale + counts.failed;
    var note = $('statusNote');
    if (!total) { toggleEmpty(id, true, '暂无数据'); if (note) note.textContent = ''; return; }
    var order = ['ok', 'suspect', 'stale', 'failed'];
    var labels = [], data = [], bg = [], bd = [];
    order.forEach(function (k) {
      if (counts[k] > 0) { labels.push(STATUS_LABELS[k]); data.push(counts[k]); bg.push(STATUS_COLORS[k] + 'cc'); bd.push(STATUS_COLORS[k]); }
    });
    toggleEmpty(id, false);
    var opts = cloneOptions();
    opts.plugins.legend.position = 'right';
    opts.scales = {};
    REGISTRY[id] = new Chart($(id).getContext('2d'), {
      type: 'doughnut',
      data: { labels: labels, datasets: [{ data: data, backgroundColor: bg, borderColor: bd, borderWidth: 1 }] },
      options: opts
    });
    if (note) note.textContent = '当前筛选下共 ' + total + ' 条记录：' + order.map(function (k) { return STATUS_LABELS[k] + ' ' + counts[k]; }).join('，') + '。';
  }

  /* ---------------- 6. 手工录入图 ---------------- */
  function renderManual(manualRecords) {
    var id = 'chartManual';
    destroy(id);
    var recs = manualRecords.filter(function (r) { return avgOf(r) !== null; });
    if (!recs.length) { toggleEmpty(id, true, '暂无手工录入记录'); return; }
    recs = recs.slice().sort(function (a, b) { return String(a.date + (a.time || '')).localeCompare(String(b.date + (b.time || ''))); });
    var labels = recs.map(function (r) { return r.date + ' ' + (r.spec || '') + (r.market ? '(' + r.market + ')' : ''); });
    var opts = cloneOptions();
    opts.plugins.legend.display = false;
    opts.scales.x.ticks.maxRotation = 25;
    opts.scales.x.ticks.autoSkip = false;
    opts.scales.x.ticks.maxTicksLimit = 20;
    var ds = {
      label: '人工录入（非自动抓取）',
      data: recs.map(avgOf), _meta: recs,
      backgroundColor: recs.map(function (r) { return colorFor('manual|' + r.category) + 'aa'; }),
      borderColor: recs.map(function (r) { return colorFor('manual|' + r.category); }),
      borderWidth: 1, borderRadius: 4, maxBarThickness: 70
    };
    opts.plugins.tooltip.callbacks.label = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.dataIndex];
      if (!m) return '';
      return '均价/价格：' + fmt(avgOf(m)) + (m.unit ? ' ' + m.unit : '');
    };
    opts.plugins.tooltip.callbacks.afterLabel = function (ctx) {
      var m = ctx.dataset._meta && ctx.dataset._meta[ctx.dataIndex];
      if (!m) return '';
      var lines = ['类别：' + m.category + '  来源：' + m.source + '（人工录入，非自动抓取）'];
      if (m.price_low !== null && m.price_low !== undefined) lines.push('区间：' + fmt(m.price_low) + ' ~ ' + fmt(m.price_high));
      if (m.change !== null && m.change !== undefined) lines.push('涨跌：' + fmtSigned(m.change));
      if (m.note) lines.push('备注：' + m.note);
      return lines;
    };
    toggleEmpty(id, false);
    REGISTRY[id] = new Chart($(id).getContext('2d'), { type: 'bar', data: { labels: labels, datasets: [ds] }, options: opts });
  }

  /* ---------------- PNG 导出 ---------------- */
  function exportPng(canvasId, filename) {
    var chart = REGISTRY[canvasId];
    if (!chart) { alert('当前图表暂无数据，无法导出 PNG'); return; }
    var src = chart.canvas;
    var out = document.createElement('canvas');
    var scale = 2;
    out.width = src.width * scale;
    out.height = src.height * scale;
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(src, 0, 0, out.width, out.height);
    var a = document.createElement('a');
    a.href = out.toDataURL('image/png');
    a.download = (filename || canvasId) + '_' + new Date().toISOString().slice(0, 10) + '.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  window.AlCharts = {
    renderTrend: renderTrend, renderCompare: renderCompare, renderBasis: renderBasis,
    renderBar: renderBar, renderStatus: renderStatus, renderManual: renderManual,
    exportPng: exportPng, helpers: { avgOf: avgOf, num: num, fmt: fmt, fmtSigned: fmtSigned }
  };
})();
