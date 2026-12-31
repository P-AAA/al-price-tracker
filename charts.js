/* charts.js — 单一核心价格趋势图 + 独立导出画布（趋势图 PNG / 完整看板 PNG）（全局对象 AlCharts） */
(function () {
  'use strict';

  var mainChart = null;
  var PALETTE = ['#2563eb', '#ea580c', '#7c3aed', '#0891b2', '#db2777', '#ca8a04', '#4f46e5', '#be123c', '#0369a1', '#9a3412'];
  var colorMap = {};
  var STATUS_TEXT = { ok: '正常', suspect: '存疑', stale: '滞后', failed: '失败' };
  var FONT = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  var MODE_LABELS = { shfe: '沪铝期货', ccmn: '长江 A00 铝', compare: '铝价综合对比' };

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
  function hashKey(str) {
    var h = 0;
    for (var i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  function colorFor(key) {
    if (!colorMap[key]) {
      var known = [
        [/SHFE|沪铝期货/i, '#2563eb'],
        [/CCMN|长江/i, '#ea580c'],
        [/MetalCharts|基准/i, '#7c3aed'],
        [/人工/, '#0891b2']
      ];
      var hit = null;
      for (var i = 0; i < known.length; i++) if (known[i][0].test(key)) { hit = known[i][1]; break; }
      if (hit) colorMap[key] = hit;
      else {
        var used = Object.keys(colorMap).map(function (k) { return colorMap[k]; });
        var pick = PALETTE.filter(function (c) { return used.indexOf(c) < 0; })[0];
        colorMap[key] = pick || PALETTE[hashKey(key) % PALETTE.length];
      }
    }
    return colorMap[key];
  }
  function dateOf(r) { return String(r.data_date || r.date || ''); }
  function uniq(arr) { var seen = {}, out = []; arr.forEach(function (x) { if (x !== null && x !== undefined && x !== '' && !seen[x]) { seen[x] = 1; out.push(x); } }); return out; }
  function addDays(dateStr, delta) {
    var d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function validRec(r) {
    if (String(r.status || '').toLowerCase() === 'failed') return false;
    var a = avgOf(r);
    return a !== null && a > 0;
  }
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  /* 构造趋势曲线：
     - mode=shfe 沪铝期货；mode=ccmn 长江 A00 铝；mode=compare 铝价综合对比
     - 按 来源+品种+类别+市场 独立成线，不同类别绝不合并均价/涨跌幅
     - x 轴使用实际数据日期（data_date），缺失日期保留 null，不插值、不填充 */
  function buildSeries(records, opts) {
    opts = opts || {};
    var mode = opts.mode || 'custom';
    var spec = opts.spec, category = opts.category;
    var selected = Array.isArray(opts.sources) ? opts.sources : null;
    var range = opts.range || '30';
    var valid = records.filter(validRec);
    var scope;
    if (mode === 'compare') {
      scope = valid;
    } else if (mode === 'shfe') {
      scope = valid.filter(function (r) { return r.spec === '沪铝主力' && r.category === '期货'; });
    } else if (mode === 'ccmn') {
      scope = valid.filter(function (r) { return r.spec === 'A00铝' && r.category === '现货'; });
    } else {
      scope = valid.filter(function (r) { return r.spec === spec && r.category === category; });
    }
    var emptyMsg = mode === 'compare' ? '暂无有效价格记录，无法进行综合对比' : '当前品种下暂无有效价格记录';
    if (!scope.length) return { labels: [], datasets: [], minDate: '', maxDate: '', unit: '', units: [], mode: mode, modeLabel: MODE_LABELS[mode] || '', empty: emptyMsg };
    if (Array.isArray(selected)) {
      scope = scope.filter(function (r) { return selected.indexOf(sourceKeyOf(r)) >= 0 || selected.indexOf(r.source) >= 0; });
      if (!scope.length) return { labels: [], datasets: [], minDate: '', maxDate: '', unit: '', units: [], mode: mode, modeLabel: MODE_LABELS[mode] || '', empty: '所选来源下暂无记录，请勾选至少一条曲线' };
    }
    var allDates = scope.map(dateOf).filter(Boolean).sort();
    var maxDate = allDates[allDates.length - 1];
    var minDate;
    if (range === 'all') minDate = allDates[0];
    else minDate = addDays(maxDate, -(Math.max(1, Number(range)) - 1));
    var inWindow = scope.filter(function (r) { var d = dateOf(r); return d >= minDate && d <= maxDate; });
    if (!inWindow.length) return { labels: [], datasets: [], minDate: addDays(maxDate, -(Math.max(1, Number(range || 30)) - 1)), maxDate: maxDate, unit: '', units: [], mode: mode, modeLabel: MODE_LABELS[mode] || '', empty: '所选时间范围下暂无记录' };

    var groups = {};
    var order = [];
    inWindow.forEach(function (r) {
      var key = [r.source || '未知来源', r.spec || '', r.category || '', r.market || ''].join('|');
      if (!groups[key]) {
        var label = (r.source || '未知来源') + ' · ' + (r.category || '未分类');
        if (r.origin === 'manual' && label.indexOf('人工') < 0) label += '（人工补录）';
        groups[key] = {
          key: key, label: label, source: r.source || '未知来源', spec: r.spec || '', category: r.category || '',
          market: r.market || '', origin: r.origin || 'auto', byDate: {}, order: order.length
        };
        order.push(key);
      }
      var dx = dateOf(r);
      var prev = groups[key].byDate[dx];
      // 同一来源同一实际日期有重复时，优先保留非人工/抓取时间更新的记录，但不跨日期插值
      if (!prev || String(r.fetched_at || r.entered_at || '') >= String(prev.fetched_at || prev.entered_at || '')) groups[key].byDate[dx] = r;
    });
    var labels = uniq(inWindow.map(dateOf)).filter(Boolean).sort();
    var keys = Object.keys(groups).sort(function (a, b) {
      var ga = groups[a], gb = groups[b];
      if (ga.origin !== gb.origin) return ga.origin === 'auto' ? -1 : 1;
      return ga.order - gb.order;
    });
    var units = uniq(inWindow.map(function (r) { return r.unit || ''; }).filter(Boolean));
    var unit = units.length === 1 ? units[0] : (units[0] || '');
    var datasets = keys.map(function (key) {
      var g = groups[key];
      var meta = {};
      var groupUnits = {};
      var data = labels.map(function (d) {
        var r = g.byDate[d];
        if (r) { meta[d] = r; if (r.unit) groupUnits[r.unit] = 1; return avgOf(r); }
        return null; // 缺失日期保持 null，不填充、不插值
      });
      var dsUnit = Object.keys(groupUnits)[0] || unit || '';
      var color = colorFor(g.source + '|' + g.category);
      return {
        key: g.key, label: g.label, source: g.source, spec: g.spec, category: g.category, market: g.market, origin: g.origin,
        unit: dsUnit, data: data, _meta: meta,
        borderColor: color, backgroundColor: color,
        borderWidth: 2.2, pointRadius: window.innerWidth < 600 ? 2.2 : 2.8, pointHoverRadius: 5.2,
        pointHitRadius: 14, pointBackgroundColor: '#ffffff', pointBorderColor: color, pointBorderWidth: 1.8,
        tension: 0.15, spanGaps: false, fill: false
      };
    });
    return {
      labels: labels, datasets: datasets, minDate: labels[0], maxDate: labels[labels.length - 1],
      unit: unit, units: units, mode: mode, modeLabel: MODE_LABELS[mode] || (spec || ''),
      spec: spec || '', category: category || '', empty: ''
    };
  }
  function sourceKeyOf(r) { return r.source; }

  function rangeLabel(range, minDate, maxDate) {
    if (!minDate || !maxDate) return '';
    var r = range === 'all' ? '全部历史' : ('最近 ' + range + ' 天');
    return r + ' · ' + minDate + ' ~ ' + maxDate;
  }

  function baseChartOptions(extra) {
    var mobile = window.innerWidth < 600;
    var opts = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 6, right: 4, bottom: 0, left: 0 } },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            usePointStyle: true, pointStyle: 'circle', boxWidth: 8, boxHeight: 8,
            padding: mobile ? 9 : 12, font: { size: mobile ? 10.5 : 11.5, family: FONT }, color: '#334155'
          }
        },
        tooltip: {
          backgroundColor: 'rgba(15,27,45,.96)', titleFont: { size: 12, family: FONT }, bodyFont: { size: 12, family: FONT },
          padding: 10, cornerRadius: 7, displayColors: true, boxWidth: 8, boxHeight: 8, boxPadding: 3,
          callbacks: {
            title: function (items) {
              return items && items.length ? '日期：' + items[0].label : '';
            },
            label: function (ctx) {
              var v = ctx.parsed && ctx.parsed.y;
              var unit = ctx.dataset._unit || '';
              return ctx.dataset.label + '：' + fmt(v) + (unit ? ' ' + unit : '');
            },
            afterLabel: function (ctx) {
              var m = ctx.dataset._meta && ctx.dataset._meta[ctx.label];
              if (!m) return '';
              var lines = [];
              lines.push('来源：' + (m.source || '—') + ' · 类别：' + (m.category || '—'));
              if (m.price_low !== null && m.price_low !== undefined) lines.push('区间：' + fmt(m.price_low) + ' ~ ' + fmt(m.price_high));
              lines.push('数据日期：' + (m.data_date || m.date) + ' · 状态：' + (STATUS_TEXT[m.status] || m.status));
              if (m.change !== null && m.change !== undefined) lines.push('涨跌：' + fmtSigned(m.change));
              if (m.contract) lines.push('合约：' + m.contract);
              if (m.origin === 'manual') lines.push('来源类型：人工补录（非自动抓取）');
              return lines;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: '#cbd5e1' },
          ticks: {
            color: '#475569', font: { size: mobile ? 10 : 11, family: FONT }, maxRotation: 0, autoSkip: true,
            maxTicksLimit: mobile ? 5 : 10,
            callback: function (value, index) {
              var raw = this.getLabelForValue(value);
              if (this.chart.data.labels.length && String(this.chart.data.labels[0]).length === 10) {
                var span = String(this.chart.data.labels[0]).slice(0, 4) !== String(this.chart.data.labels[this.chart.data.labels.length - 1]).slice(0, 4);
                return span ? raw : raw.slice(5);
              }
              return raw;
            }
          }
        },
        y: {
          grace: '6%',
          grid: { color: '#e2e8f0', drawTicks: false },
          border: { display: false },
          ticks: {
            color: '#475569', font: { size: 11, family: FONT }, padding: 6,
            callback: function (value) { return fmt(value); }
          }
        }
      }
    };
    if (extra) {
      Object.keys(extra).forEach(function (k) {
        if (k === 'plugins') Object.keys(extra.plugins).forEach(function (p) { opts.plugins[p] = extra.plugins[p]; });
        else if (k === 'scales') Object.keys(extra.scales).forEach(function (s) { opts.scales[s] = Object.assign(opts.scales[s] || {}, extra.scales[s]); });
        else opts[k] = extra[k];
      });
    }
    return opts;
  }

  function setEmpty(show, msg) {
    var el = $('chartTrendEmpty');
    if (!el) return;
    if (msg) el.textContent = msg;
    el.classList.toggle('show', !!show);
  }

  var _touchHandler = null;
  var _touchCanvas = null;
  function bindTouchTooltip(canvas, chart) {
    if (_touchCanvas && _touchHandler) { try { _touchCanvas.removeEventListener('touchstart', _touchHandler); _touchCanvas.removeEventListener('touchmove', _touchHandler); } catch (e) {} }
    _touchHandler = function (e) {
      if (!mainChart || mainChart !== chart) return;
      var t = e.touches && e.touches[0];
      if (!t) return;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      var x = t.clientX - rect.left;
      var rawIdx = chart.scales.x.getValueForPixel(x);
      if (rawIdx === null || rawIdx === undefined || isNaN(rawIdx)) return;
      var maxIdx = chart.data.labels.length - 1;
      var idx = Math.max(0, Math.min(maxIdx, Math.round(rawIdx)));
      function activeAt(i) {
        var a = [];
        chart.data.datasets.forEach(function (ds, di) { if (!ds.hidden && ds.data[i] !== null && ds.data[i] !== undefined) a.push({ datasetIndex: di, index: i }); });
        return a;
      }
      var active = activeAt(idx);
      if (!active.length) {
        for (var d = 1; d <= 14 && !active.length; d++) {
          if (idx + d <= maxIdx) active = activeAt(idx + d);
          if (!active.length && idx - d >= 0) active = activeAt(idx - d);
          if (active.length) idx = active[0].index;
        }
      }
      if (!active.length) return;
      var first = active[0];
      var px = chart.scales.x.getPixelForValue(idx);
      var py = chart.scales.y.getPixelForValue(chart.data.datasets[first.datasetIndex].data[idx]);
      chart.tooltip.setActiveElements(active, { x: px, y: py });
      chart.update('none');
      if (e.cancelable) e.preventDefault();
    };
    _touchCanvas = canvas;
    canvas.addEventListener('touchstart', _touchHandler, { passive: false });
    canvas.addEventListener('touchmove', _touchHandler, { passive: false });
  }

  function renderTrend(records, opts) {
    opts = opts || {};
    var canvas = $('chartTrend');
    if (!canvas || !window.Chart) { setEmpty(true, '图表组件未加载'); return; }
    if (mainChart) { try { mainChart.destroy(); } catch (e) {} mainChart = null; }
    var built = buildSeries(records, opts);
    var note = $('trendNote');
    var sub = $('trendSub');
    if (sub) {
      if (opts.mode === 'compare') sub.textContent = '铝价综合对比 · 各来源按「来源 + 类别」独立成线，不同类别不合并均价与涨跌幅；缺失日期保持空缺，不插值。点击图例或右上来源筛选可隐藏/显示单条曲线。';
      else sub.textContent = (built.modeLabel || '价格趋势') + ' · 按来源分线；人工补录作为独立来源参与，不同价格类别不混合，缺失日期不插值。';
    }
    if (!built.datasets.length) {
      setEmpty(true, built.empty || '暂无数据');
      if (note) note.textContent = '';
      return;
    }
    setEmpty(false);
    built.datasets.forEach(function (ds) { ds._unit = ds.unit || built.unit; });
    var chartOptions = baseChartOptions({});
    if (built.unit && window.innerWidth >= 600) {
      chartOptions.scales.y.title = { display: true, text: '单位：' + built.units.join(' / '), color: '#475569', font: { size: 11, weight: '600', family: FONT }, padding: { bottom: 2 } };
    }
    chartOptions.scales.x.ticks.callback = function (value) {
      var raw = this.getLabelForValue(value);
      var labels = this.chart.data.labels || [];
      if (labels.length && String(labels[0]).length === 10) {
        var span = String(labels[0]).slice(0, 4) !== String(labels[labels.length - 1]).slice(0, 4);
        return span ? raw : raw.slice(5);
      }
      return raw;
    };
    chartOptions.plugins.tooltip.callbacks.title = function (items) { return items && items.length ? '日期：' + items[0].label : ''; };
    mainChart = new window.Chart(canvas.getContext('2d'), { type: 'line', data: { labels: built.labels, datasets: built.datasets }, options: chartOptions });
    bindTouchTooltip(canvas, mainChart);
    if (note) {
      var parts = [
        '统计区间：' + built.minDate + ' ~ ' + built.maxDate + '（按实际数据日期，' + (opts.range === 'all' ? '全部历史' : '最近 ' + opts.range + ' 天') + '）',
        '共 ' + built.datasets.length + ' 条来源曲线',
        built.units.length > 1 ? '注意：当前包含不同单位（' + built.units.join(' / ') + '），仅同图展示原始价格，不做换算，请核对口径' : (built.unit ? '单位：' + built.unit : ''),
        '缺失日期不填充、不插值；悬停/触摸查看日期、价格、来源与类别；点击图例可单独隐藏曲线'
      ];
      note.textContent = parts.filter(Boolean).join(' · ');
    }
  }

  /* 创建离屏 Chart.js 趋势画布（白底，用于导出） */
  function renderOffscreenTrend(built, width, height, opts) {
    opts = opts || {};
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var datasets = built.datasets.map(function (ds) {
      return Object.assign({}, ds, {
        _unit: ds.unit || built.unit, borderWidth: 2.6, pointRadius: 3.4, pointHoverRadius: 5, spanGaps: false
      });
    });
    var plugins = {
      legend: {
        position: 'bottom',
        labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 9, boxHeight: 9, padding: 16, font: { size: 14, family: FONT }, color: '#334155' }
      },
      tooltip: { enabled: false }
    };
    if (opts.title) {
      plugins.title = {
        display: true, text: opts.title, align: 'start', color: '#0f1b2d',
        font: { size: 24, weight: '600', family: FONT }, padding: { top: 2, bottom: 4 }
      };
      plugins.subtitle = {
        display: true, text: opts.subtitle || '', align: 'start', color: '#475569',
        font: { size: 13.5, family: FONT }, padding: { bottom: 12 }
      };
    }
    var footerPlugin = {
      id: 'alFooter',
      afterDraw: function (chart) {
        if (!opts.footer) return;
        var ctx = chart.ctx;
        ctx.save();
        ctx.font = '12px ' + FONT;
        ctx.fillStyle = '#64748b';
        ctx.textAlign = 'left';
        var ca = chart.chartArea || (chart.layout && chart.layout.chartArea); ctx.fillText(opts.footer, ca ? ca.left : 20, chart.height - 8);
        ctx.restore();
      }
    };
    var chart = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { labels: built.labels, datasets: datasets },
      options: {
        responsive: false,
        maintainAspectRatio: false,
        animation: false,
        devicePixelRatio: 2,
        layout: { padding: { top: opts.title ? 22 : 12, right: 18, bottom: opts.footer ? 30 : 12, left: 12 } },
        plugins: plugins,
        scales: {
          x: {
            grid: { display: false }, border: { color: '#cbd5e1' },
            ticks: { color: '#475569', font: { size: 12, family: FONT }, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 }
          },
          y: {
            grace: '6%', grid: { color: '#e2e8f0', drawTicks: false }, border: { display: false },
            title: built.units && built.units.length ? { display: true, text: '单位：' + built.units.join(' / '), color: '#475569', font: { size: 12, weight: '600', family: FONT } } : undefined,
            ticks: { color: '#475569', font: { size: 12, family: FONT }, callback: function (v) { return fmt(v); } }
          }
        }
      },
      plugins: [footerPlugin]
    });
    return { chart: chart, canvas: canvas };
  }

  function canvasToBlob(canvas, filename, cb) {
    canvas.toBlob(function (blob) {
      if (!blob) { if (cb) cb(null); return; }
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1600);
      if (cb) cb(blob);
    }, 'image/png');
  }

  /* 单独导出趋势图 PNG：含标题、图例、日期范围、单位、来源说明 */
  function exportTrendPng(series, filename) {
    if (!window.Chart) { if (window.alert) window.alert('图表组件未加载，无法导出趋势图'); return false; }
    if (!series || !series.datasets || !series.datasets.length) {
      if (window.alert) window.alert('当前没有可导出的趋势数据');
      return false;
    }
    var title = series.mode === 'compare' ? '铝价综合对比（按来源 + 价格类别）' : ('价格趋势 · ' + (series.modeLabel || series.spec || ''));
    var unitText = (series.units && series.units.length ? series.units.join(' / ') : (series.unit || '—'));
    var subtitle = '统计区间：' + series.minDate + ' ~ ' + series.maxDate + '　·　单位：' + unitText + '　·　按来源+类别分线，不同类别不合并；缺失日期不插值';
    var footer = '数据来源：SHFE 沪铝期货（主源）· CCMN 长江现货 A00铝 · MetalCharts 备援 · 人工补录不自动抓取 Mysteel；仅展示真实历史记录';
    var out = renderOffscreenTrend(series, 1400, 760, { title: title, subtitle: subtitle, footer: footer });
    // 白底合成，防止透明背景在部分查看器中变黑
    var finalCanvas = document.createElement('canvas');
    finalCanvas.width = out.canvas.width;
    finalCanvas.height = out.canvas.height;
    var fctx = finalCanvas.getContext('2d');
    fctx.fillStyle = '#ffffff';
    fctx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);
    fctx.drawImage(out.canvas, 0, 0);
    try { out.chart.destroy(); } catch (e) {}
    canvasToBlob(finalCanvas, filename || ('铝价趋势_' + series.spec + '_' + series.maxDate + '.png'));
    return true;
  }

  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    var line = '';
    var lines = [];
    for (var i = 0; i < text.length; i++) {
      var test = line + text[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = text[i];
        if (maxLines && lines.length >= maxLines) break;
      } else line = test;
    }
    if (line && (!maxLines || lines.length < maxLines)) lines.push(line);
    lines.forEach(function (l, idx) { ctx.fillText(l, x, y + idx * lineHeight); });
    return lines.length;
  }

  /* 导出完整看板 PNG：独立标准导出布局，不截当前屏幕、不改页面布局 */
  function exportDashboardPng(payload) {
    if (!window.Chart) { if (window.alert) window.alert('图表组件未加载，无法导出看板图片'); return false; }
    var d = payload || {};
    var kpis = d.kpis || [];
    var W = 1600, M = 56, scale = 2;
    var kpiCols = Math.max(1, Math.min(kpis.length || 1, 4));
    var kpiRows = Math.max(1, Math.ceil((kpis.length || 1) / kpiCols));
    var headerH = 118;
    var kpiCardH = 126, kpiGap = 16;
    var kpiH = kpiRows * kpiCardH + (kpiRows - 1) * kpiGap;
    var trendH = 640;
    var recentRows = (d.recent || []).length;
    var recentH = 62 + 34 + recentRows * 34 + 20;
    var footerH = 104;
    var H = headerH + kpiH + 24 + trendH + 24 + recentH + 18 + footerH + 20;

    var canvas = document.createElement('canvas');
    canvas.width = W * scale;
    canvas.height = H * scale;
    var ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#f4f6f9';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';

    // 顶部标题
    var y = 38;
    roundRect(ctx, M, y, 44, 44, 10);
    ctx.fillStyle = '#1d4ed8'; ctx.fill();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(M + 13, y + 32); ctx.lineTo(M + 13, y + 23); ctx.moveTo(M + 22, y + 32); ctx.lineTo(M + 22, y + 13); ctx.moveTo(M + 31, y + 32); ctx.lineTo(M + 31, y + 19); ctx.stroke();
    ctx.fillStyle = '#0f1b2d';
    ctx.font = '600 32px ' + FONT;
    ctx.fillText('铝价数据看板', M + 60, y + 30);
    ctx.font = '14px ' + FONT;
    ctx.fillStyle = '#475569';
    ctx.fillText('生成时间：' + (d.generatedAt || '') + '　·　' + (d.scopeText || ''), M + 60, y + 52);
    ctx.textAlign = 'right';
    ctx.font = '13px ' + FONT;
    ctx.fillStyle = '#475569';
    ctx.fillText(d.rangeText || '', W - M, y + 30);
    ctx.textAlign = 'left';

    // KPI 卡片
    var ky = headerH;
    var cardW = (W - M * 2 - kpiGap * (kpiCols - 1)) / kpiCols;
    if (!kpis.length) {
      roundRect(ctx, M, ky, W - M * 2, kpiCardH, 14); ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.fillStyle = '#475569'; ctx.font = '18px ' + FONT; ctx.fillText('暂无有效价格数据', M + 24, ky + 68);
    }
    kpis.forEach(function (k, i) {
      var col = i % kpiCols, row = Math.floor(i / kpiCols);
      var x = M + col * (cardW + kpiGap), cy = ky + row * (kpiCardH + kpiGap);
      roundRect(ctx, x, cy, cardW, kpiCardH, 14);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.strokeStyle = '#d5dce6'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#475569'; ctx.font = '14px ' + FONT;
      ctx.fillText(k.name || '', x + 18, cy + 28);
      ctx.textAlign = 'right';
      ctx.font = '12px ' + FONT;
      ctx.fillStyle = k.manual ? '#6d28d9' : '#475569';
      ctx.fillText(k.tag || '', x + cardW - 18, cy + 28);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#0f1b2d'; ctx.font = '600 30px ' + FONT;
      var valText = (k.value === null || k.value === undefined || k.value === '') ? '—' : String(k.value);
      ctx.fillText(valText, x + 18, cy + 68);
      var vw = ctx.measureText(valText).width;
      ctx.font = '13px ' + FONT; ctx.fillStyle = '#475569';
      ctx.fillText(k.unit || '', x + 22 + vw, cy + 68);
      ctx.font = '600 15px ' + FONT;
      ctx.fillStyle = k.changeDir === 'up' ? '#dc2626' : k.changeDir === 'down' ? '#2563eb' : '#475569';
      ctx.fillText(k.changeText || '—', x + 18, cy + 93);
      ctx.font = '12px ' + FONT; ctx.fillStyle = '#475569';
      ctx.fillText(k.footText || '', x + 18, cy + 113);
    });

    // 趋势面板
    var ty = ky + kpiH + 24;
    roundRect(ctx, M, ty, W - M * 2, trendH, 16);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.strokeStyle = '#d5dce6'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#0f1b2d'; ctx.font = '600 21px ' + FONT;
    ctx.fillText('价格趋势 · ' + (d.specLabel || ''), M + 22, ty + 36);
    ctx.fillStyle = '#475569'; ctx.font = '13.5px ' + FONT;
    ctx.fillText('统计区间：' + (d.trendRangeText || '') + '　·　按来源+类别分线，不同价格类别不混合，缺失日期不插值', M + 22, ty + 59);
    if (d.trendSeries && d.trendSeries.datasets && d.trendSeries.datasets.length) {
      var out = renderOffscreenTrend(d.trendSeries, W - M * 2 - 32, trendH - 84, {
        title: '', subtitle: '', footer: '数据来源：SHFE 沪铝期货（主源）· CCMN 长江现货 A00铝 · MetalCharts 备援 · 人工补录不自动抓取 Mysteel'
      });
      ctx.drawImage(out.canvas, M + 16, ty + 72, W - M * 2 - 32, trendH - 84);
      try { out.chart.destroy(); } catch (e) {}
    } else {
      ctx.fillStyle = '#475569'; ctx.font = '16px ' + FONT;
      ctx.fillText('暂无趋势数据', M + 40, ty + 220);
    }

    // 最近记录
    var ry = ty + trendH + 24;
    roundRect(ctx, M, ry, W - M * 2, recentH, 16);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.strokeStyle = '#d5dce6'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#0f1b2d'; ctx.font = '600 18px ' + FONT;
    ctx.fillText('最近 ' + recentRows + ' 条价格记录', M + 22, ry + 32);
    var cols = [
      { k: 'date', label: '日期', x: M + 22, w: 110 },
      { k: 'spec', label: '品种 / 类别', x: M + 140, w: 200 },
      { k: 'source', label: '来源', x: M + 350, w: 390 },
      { k: 'market', label: '市场', x: M + 750, w: 170 },
      { k: 'price', label: '均价', x: M + 1000, w: 150, right: true },
      { k: 'change', label: '涨跌', x: M + 1160, w: 140, right: true },
      { k: 'status', label: '状态', x: M + 1320, w: 140 }
    ];
    var hy = ry + 58;
    ctx.font = '12px ' + FONT; ctx.fillStyle = '#64748b';
    cols.forEach(function (c) {
      ctx.textAlign = c.right ? 'right' : 'left';
      ctx.fillText(c.label, c.right ? c.x + c.w : c.x, hy);
    });
    ctx.textAlign = 'left';
    ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(M + 18, hy + 8); ctx.lineTo(W - M - 18, hy + 8); ctx.stroke();
    (d.recent || []).forEach(function (r, idx) {
      var rowY = hy + 34 + idx * 34;
      if (idx > 0) {
        ctx.strokeStyle = '#eef2f7'; ctx.beginPath(); ctx.moveTo(M + 18, rowY - 22); ctx.lineTo(W - M - 18, rowY - 22); ctx.stroke();
      }
      cols.forEach(function (c) {
        ctx.font = c.k === 'price' ? '600 13px ' + FONT : '13px ' + FONT;
        ctx.fillStyle = c.k === 'change' ? (r.changeDir === 'up' ? '#dc2626' : r.changeDir === 'down' ? '#2563eb' : '#475569') : '#1f2937';
        ctx.textAlign = c.right ? 'right' : 'left';
        var txt = r[c.k] === null || r[c.k] === undefined ? '—' : String(r[c.k]);
        // 裁剪过长文本
        var maxW = c.w - 8;
        if (ctx.measureText(txt).width > maxW) {
          while (txt.length > 1 && ctx.measureText(txt + '…').width > maxW) txt = txt.slice(0, -1);
          txt += '…';
        }
        ctx.fillText(txt, c.right ? c.x + c.w : c.x, rowY);
      });
      ctx.textAlign = 'left';
    });
    if (!recentRows) {
      ctx.fillStyle = '#475569'; ctx.font = '14px ' + FONT; ctx.fillText('暂无记录', M + 24, hy + 36);
    }

    // 页脚说明
    var fy = ry + recentH + 18;
    ctx.fillStyle = '#475569'; ctx.font = '12.5px ' + FONT;
    var note = d.sourceNote || '数据来源：SHFE 沪铝期货（主源）· CCMN 长江现货 A00铝 · MetalCharts 备援 · 人工补录不自动抓取 Mysteel；期货价/现货价/基准价/人工钢厂与废铝价按类别区分，不混合计算。';
    var lines = wrapText(ctx, note, M, fy + 18, W - M * 2, 20, 3);
    ctx.fillStyle = '#64748b'; ctx.font = '12px ' + FONT;
    ctx.fillText('本图由静态看板按标准导出布局生成，非屏幕截图；每条记录可在看板追溯来源链接。', M, fy + 18 + lines * 20 + 8);

    var filename = '铝价数据看板_' + (d.dateStamp || '') + '.png';
    canvasToBlob(canvas, filename);
    return true;
  }

  window.AlCharts = {
    buildSeries: buildSeries,
    renderTrend: renderTrend,
    exportTrendPng: exportTrendPng,
    exportDashboardPng: exportDashboardPng,
    colorFor: colorFor,
    fmt: fmt,
    fmtSigned: fmtSigned
  };
})();
