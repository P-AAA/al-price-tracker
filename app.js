/* app.js — 加载数据、筛选、KPI、历史表格、手工录入（localStorage）、调用图表与导出 */
(function () {
  'use strict';

  var MANUAL_KEY = 'al_manual_prices_v1';
  var STATUS_TEXT = { ok: '正常', suspect: '存疑', stale: '滞后', failed: '失败' };
  var ALL = '__ALL__';

  var state = {
    auto: [],
    manualFile: [],
    manualLocal: [],
    presets: [],
    filters: { spec: ALL, category: ALL, start: '', end: '', markets: [], sources: [] },
    trendDays: 30,
    ready: false
  };

  function $(id) { return document.getElementById(id); }
  function num(v) { var n = Number(v); return (v === null || v === undefined || v === '' || isNaN(n)) ? null : n; }
  function avgOf(r) { var a = num(r.price_avg); return a !== null ? a : num(r.price); }
  function fmt(v, d) {
    var n = num(v);
    if (n === null) return '—';
    return n.toLocaleString('zh-CN', { minimumFractionDigits: d === undefined ? 0 : d, maximumFractionDigits: d === undefined ? 2 : d });
  }
  function fmtSigned(v) {
    var n = num(v);
    if (n === null) return '—';
    return (n > 0 ? '+' : '') + fmt(n);
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function uniq(arr) { var seen = {}, out = []; arr.forEach(function (x) { if (x !== null && x !== undefined && x !== '' && !seen[x]) { seen[x] = 1; out.push(x); } }); return out; }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function toast(msg, ms) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, ms || 3200);
  }
  function badge(status) {
    var s = String(status || '').toLowerCase();
    var txt = STATUS_TEXT[s] || s || '未知';
    return '<span class="badge ' + esc(s) + '">' + esc(txt) + ' ' + esc(s) + '</span>';
  }
  function domainOf(url) {
    if (!url) return '';
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url.slice(0, 28); }
  }
  function sourceLink(url) {
    if (!url) return '<span style="color:#9ca3af">—</span>';
    var safe = String(url);
    if (!/^https?:\/\//i.test(safe)) return '<span class="wrap" title="' + esc(safe) + '">' + esc(safe.slice(0, 24)) + '</span>';
    return '<a class="src" href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer" title="' + esc(safe) + '">' + esc(domainOf(safe)) + '</a>';
  }

  /* ---------------- 数据规范化 ---------------- */
  function normalizeAuto(r) {
    var o = Object.assign({}, r);
    o.origin = 'auto';
    o.status = String(o.status || 'ok').toLowerCase();
    o.price = num(o.price);
    o.price_low = num(o.price_low);
    o.price_high = num(o.price_high);
    o.price_avg = num(o.price_avg);
    if (o.price_avg === null && o.price !== null) o.price_avg = o.price;
    if (o.price === null && o.price_avg !== null) o.price = o.price_avg;
    o.change = num(o.change);
    o.spec = o.spec || '未分类';
    o.category = o.category || '其他';
    o.market = o.market || '未知';
    o.source = o.source || '未知来源';
    o.data_date = o.data_date || o.date;
    return o;
  }
  function normalizeManual(r, isLocal) {
    var o = Object.assign({}, r);
    o.origin = 'manual';
    o._local = !!isLocal;
    o.status = 'ok';
    o.price_low = num(o.price_low);
    o.price_high = num(o.price_high);
    o.price = num(o.price);
    o.price_avg = num(o.price_avg);
    if (o.price_avg === null && o.price_low !== null && o.price_high !== null) o.price_avg = Math.round(((o.price_low + o.price_high) / 2) * 100) / 100;
    if (o.price_avg === null && o.price !== null) o.price_avg = o.price;
    if (o.price === null && o.price_avg !== null) o.price = o.price_avg;
    o.change = num(o.change);
    o.spec = o.spec || '人工录入';
    o.category = o.category || '其他';
    o.market = o.market || '人工';
    o.source = o.source || '人工录入';
    o.unit = o.unit || '元/吨';
    o.currency = o.currency || 'CNY';
    o.data_date = o.data_date || o.date;
    return o;
  }
  function manualKey(r) {
    return [r.date, r.time || '', r.spec, r.category, r.market, r.source, r.price_low, r.price_high, r.price_avg].join('|');
  }
  function mergedManual() {
    var seen = {}, out = [];
    state.manualFile.forEach(function (r) { var k = manualKey(r); if (!seen[k]) { seen[k] = 1; out.push(r); } });
    state.manualLocal.forEach(function (r) { out.push(r); });
    out.sort(function (a, b) { return String(b.date + (b.time || '')).localeCompare(String(a.date + (a.time || ''))); });
    return out;
  }
  function stripInternal(r) {
    var o = {};
    Object.keys(r).forEach(function (k) { if (k[0] !== '_') o[k] = r[k]; });
    return o;
  }

  function loadJson(url) {
    return fetch(url + '?t=' + Date.now(), { cache: 'no-store' }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    });
  }

  function loadAll() {
    var pAuto = loadJson('data/al_price.json').catch(function (e) { console.warn('al_price.json', e); toast('读取 data/al_price.json 失败：' + e.message); return []; });
    var pManual = loadJson('data/manual_prices.json').catch(function () { return []; });
    var pConfig = loadJson('config/sources.json').catch(function () { return null; });
    return Promise.all([pAuto, pManual, pConfig]).then(function (res) {
      var autoArr = Array.isArray(res[0]) ? res[0] : (res[0] && res[0].records) || [];
      state.auto = autoArr.map(normalizeAuto);
      var manualArr = Array.isArray(res[1]) ? res[1] : [];
      state.manualFile = manualArr.map(function (r) { return normalizeManual(r, false); });
      state.manualLocal = [];
      try {
        var raw = localStorage.getItem(MANUAL_KEY);
        var arr = raw ? JSON.parse(raw) : [];
        if (Array.isArray(arr)) state.manualLocal = arr.map(function (r) { return normalizeManual(r, true); });
      } catch (e) { console.warn('localStorage 读取失败', e); }
      var presets = (res[2] && res[2].manual_presets) || [];
      state.presets = presets.length ? presets : [
        { label: '衢州元立插边板（钢厂采购价）', category: '钢厂采购价', spec: '插边板', source_tag: 'Mysteel 人工', market: '衢州元立' },
        { label: '废铝回收价', category: '废铝', spec: '废铝', source_tag: 'Mysteel 人工', market: '本地回收' },
        { label: '云金属展示价（长江 A00铝）', category: '现货', spec: 'A00铝', source_tag: '云金属（人工抄录）', market: '长江' },
        { label: '其他人工价格', category: '其他', spec: '其他', source_tag: '人工录入', market: '' }
      ];
      state.ready = true;
    });
  }

  /* ---------------- 筛选 UI ---------------- */
  function fillSelect(sel, values, keepAllLabel) {
    var opts = ['<option value="' + ALL + '">' + keepAllLabel + '</option>'];
    values.forEach(function (v) { opts.push('<option value="' + esc(v) + '">' + esc(v) + '</option>'); });
    sel.innerHTML = opts.join('');
  }
  function fillChecks(container, values, selectedArr) {
    container.innerHTML = values.map(function (v) {
      var checked = selectedArr.indexOf(v) >= 0 ? ' checked' : '';
      return '<label><input type="checkbox" value="' + esc(v) + '"' + checked + '><span>' + esc(v) + '</span></label>';
    }).join('');
  }
  function initFilters() {
    var specs = uniq(state.auto.map(function (r) { return r.spec; }));
    var cats = uniq(state.auto.map(function (r) { return r.category; }));
    var markets = uniq(state.auto.map(function (r) { return r.market; })).sort();
    var sources = uniq(state.auto.map(function (r) { return r.source; })).sort();
    fillSelect($('fSpec'), specs, '全部品种');
    fillSelect($('fCategory'), cats, '全部类别');
    state.filters.spec = ALL;
    state.filters.category = ALL;
    state.filters.start = '';
    state.filters.end = '';
    state.filters.markets = markets.slice();
    state.filters.sources = sources.slice();
    fillChecks($('fMarket'), markets, state.filters.markets);
    fillChecks($('fSource'), sources, state.filters.sources);
    $('fStart').value = '';
    $('fEnd').value = '';

    $('fSpec').onchange = function () { state.filters.spec = this.value; render(); };
    $('fCategory').onchange = function () { state.filters.category = this.value; render(); };
    $('fStart').onchange = function () { state.filters.start = this.value; render(); };
    $('fEnd').onchange = function () { state.filters.end = this.value; render(); };
    $('fMarket').onchange = function () {
      state.filters.markets = Array.prototype.slice.call(this.querySelectorAll('input:checked')).map(function (el) { return el.value; });
      render();
    };
    $('fSource').onchange = function () {
      state.filters.sources = Array.prototype.slice.call(this.querySelectorAll('input:checked')).map(function (el) { return el.value; });
      render();
    };
    $('btnReset').onclick = function () {
      var allM = Array.prototype.slice.call($('fMarket').querySelectorAll('input')).map(function (el) { return el.value; });
      var allS = Array.prototype.slice.call($('fSource').querySelectorAll('input')).map(function (el) { return el.value; });
      $('fMarket').querySelectorAll('input').forEach(function (el) { el.checked = true; });
      $('fSource').querySelectorAll('input').forEach(function (el) { el.checked = true; });
      $('fSpec').value = ALL; $('fCategory').value = ALL; $('fStart').value = ''; $('fEnd').value = '';
      state.filters = { spec: ALL, category: ALL, start: '', end: '', markets: allM, sources: allS };
      render();
      toast('已重置筛选');
    };
  }

  function matchFilters(r, opts) {
    opts = opts || {};
    var f = state.filters;
    if (!opts.ignoreSpecCat) {
      if (f.spec !== ALL && r.spec !== f.spec) return false;
      if (f.category !== ALL && r.category !== f.category) return false;
    }
    if (f.start && r.date < f.start) return false;
    if (f.end && r.date > f.end) return false;
    if (f.markets.length && f.markets.indexOf(r.market) < 0) return false;
    if (f.sources.length && f.sources.indexOf(r.source) < 0) return false;
    return true;
  }
  function getFiltered() {
    return state.auto.filter(function (r) { return matchFilters(r); }).sort(function (a, b) {
      return String(b.date + '|' + (b.category || '')).localeCompare(String(a.date + '|' + (a.category || '')));
    });
  }
  function getBasisScope() {
    return state.auto.filter(function (r) { return matchFilters(r, { ignoreSpecCat: true }); });
  }

  /* ---------------- KPI ---------------- */
  function pickKpi(filtered) {
    var valid = filtered.filter(function (r) { return r.status !== 'failed' && avgOf(r) !== null; });
    if (!valid.length) return null;
    valid.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      var ap = a.status === 'ok' ? 0 : 1, bp = b.status === 'ok' ? 0 : 1;
      if (ap !== bp) return ap - bp;
      var ac = a.category === '现货' ? 0 : 1, bc = b.category === '现货' ? 0 : 1;
      if (ac !== bc) return ac - bc;
      return String(a.source).localeCompare(String(b.source));
    });
    var rec = valid[0];
    var change = rec.change;
    if (change === null) {
      var prev = state.auto.filter(function (r) {
        return r.date < rec.date && r.source === rec.source && r.spec === rec.spec && r.category === rec.category && r.market === rec.market && r.status === 'ok' && avgOf(r) !== null;
      }).sort(function (a, b) { return a.date < b.date ? 1 : -1; })[0];
      if (prev) change = Math.round((avgOf(rec) - avgOf(prev)) * 100) / 100;
    }
    return { rec: rec, change: change };
  }
  function renderKpi(filtered) {
    var grid = $('kpiGrid');
    var k = pickKpi(filtered);
    if (!k) {
      grid.innerHTML = '<div class="kpi"><div class="label">最新铝价</div><div class="value small">暂无有效数据</div><div class="foot">请调整筛选或等待抓取</div></div>';
      return;
    }
    var r = k.rec;
    var chg = k.change;
    var chgCls = chg === null ? 'flat' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat';
    var range = (r.price_low !== null && r.price_low !== undefined) ? ('区间 ' + fmt(r.price_low) + ' ~ ' + fmt(r.price_high)) : '单一价';
    var pct = (chg !== null && avgOf(r)) ? ((chg / (avgOf(r) - chg)) * 100) : null;
    var html = '';
    html += '<div class="kpi"><div class="label">最新价格</div><div class="value">' + fmt(avgOf(r)) + ' <span style="font-size:12px;font-weight:400;color:#6b7280">' + esc(r.unit || '') + '</span></div><div class="foot">' + range + '</div></div>';
    html += '<div class="kpi"><div class="label">日涨跌</div><div class="value ' + chgCls + '">' + fmtSigned(chg) + (pct !== null ? ' <span style="font-size:12px;font-weight:400">(' + (pct > 0 ? '+' : '') + pct.toFixed(2) + '%)</span>' : '') + '</div><div class="foot">' + (r.change !== null ? '来源字段涨跌' : '按前一条有效记录推算') + '</div></div>';
    html += '<div class="kpi"><div class="label">数据日期</div><div class="value small">' + esc(r.data_date || r.date) + '</div><div class="foot">记录日期 ' + esc(r.date) + '</div></div>';
    html += '<div class="kpi"><div class="label">来源 / 类别</div><div class="value small">' + esc(r.source) + '</div><div class="foot">类别：' + esc(r.category) + (r.origin === 'manual' ? '（人工录入）' : '（自动抓取）') + '</div></div>';
    html += '<div class="kpi"><div class="label">市场 / 合约</div><div class="value small">' + esc(r.market || '—') + '</div><div class="foot">' + (r.contract ? '合约：' + esc(r.contract) : '无合约（现货/基准价）') + '</div></div>';
    html += '<div class="kpi"><div class="label">状态</div><div class="value small">' + badge(r.status) + '</div><div class="foot">抓取：' + esc(r.fetched_at || '—') + '</div></div>';
    grid.innerHTML = html;
  }

  /* ---------------- 历史表格 ---------------- */
  function renderHistory(filtered) {
    var tbody = $('historyTable').querySelector('tbody');
    $('historyCount').textContent = '当前筛选共 ' + filtered.length + ' 条（自动抓取记录永久保留，不自动删除）';
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:#6b7280;padding:18px">当前筛选下暂无记录</td></tr>';
      return;
    }
    tbody.innerHTML = filtered.map(function (r) {
      var chg = r.change;
      var chgCls = chg === null ? 'flat' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat';
      return '<tr>' +
        '<td>' + esc(r.date) + '</td>' +
        '<td>' + esc(r.time || '—') + '</td>' +
        '<td>' + esc(r.data_date || r.date) + '</td>' +
        '<td>' + esc(r.spec) + '</td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td>' + esc(r.market) + '</td>' +
        '<td>' + esc(r.source) + '</td>' +
        '<td class="num">' + fmt(r.price_low) + '</td>' +
        '<td class="num">' + fmt(r.price_high) + '</td>' +
        '<td class="num"><b>' + fmt(avgOf(r)) + '</b></td>' +
        '<td class="num ' + chgCls + '">' + fmtSigned(chg) + '</td>' +
        '<td>' + esc(r.contract || '—') + '</td>' +
        '<td>' + badge(r.status) + '</td>' +
        '<td>' + sourceLink(r.source_url) + '</td>' +
        '<td class="wrap" title="' + esc(r.note || '') + '">' + esc(r.note || '—') + '</td>' +
        '</tr>';
    }).join('');
  }

  /* ---------------- 手工录入 ---------------- */
  function initManualForm() {
    var presetSel = $('mPreset');
    presetSel.innerHTML = state.presets.map(function (p, i) { return '<option value="' + i + '">' + esc(p.label) + '</option>'; }).join('');
    function applyPreset() {
      var p = state.presets[Number(presetSel.value)] || state.presets[0];
      if (!p) return;
      $('mCategory').value = p.category || '其他';
      $('mSpec').value = p.spec || '';
      $('mSource').value = p.source_tag || '人工录入';
      $('mMarket').value = p.market || '';
    }
    presetSel.onchange = applyPreset;
    $('mDate').value = todayStr();
    applyPreset();

    $('btnManualSave').onclick = function () {
      var date = $('mDate').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast('请选择日期'); return; }
      var source = $('mSource').value.trim();
      if (!source) { toast('请填写来源标签（如 Mysteel 人工 / 云金属人工抄录）'); return; }
      var low = num($('mLow').value), high = num($('mHigh').value), avg = num($('mAvg').value);
      if (avg === null && low !== null && high !== null) avg = Math.round(((low + high) / 2) * 100) / 100;
      if (avg === null && low !== null && high === null) { avg = low; }
      if (avg === null && high !== null && low === null) { avg = high; }
      if (avg === null || avg <= 0) { toast('请填写均价/单一价，或同时填写最低价和最高价'); return; }
      if (low === null && high === null) low = high = avg;
      var rec = {
        date: date,
        time: $('mTime').value || null,
        data_date: date,
        spec: $('mSpec').value.trim() || '人工录入',
        category: $('mCategory').value,
        market: $('mMarket').value.trim() || '人工',
        source: source,
        source_url: $('mUrl').value.trim(),
        contract: null,
        price: avg,
        price_low: low,
        price_high: high,
        price_avg: avg,
        change: num($('mChange').value),
        unit: $('mUnit').value.trim() || '元/吨',
        currency: 'CNY',
        fetched_at: new Date().toISOString(),
        entered_at: new Date().toISOString(),
        status: 'ok',
        origin: 'manual',
        note: $('mNote').value.trim(),
        _local: true,
        _id: String(Date.now()) + Math.random().toString(16).slice(2, 8)
      };
      state.manualLocal.push(normalizeManual(rec, true));
      persistLocal();
      ['mLow', 'mHigh', 'mAvg', 'mChange', 'mNote'].forEach(function (id) { $(id).value = ''; });
      renderManual();
      toast('已保存到本浏览器 localStorage；长期保存请点击“下载 manual_prices.json”并提交到仓库 data/manual_prices.json');
    };
    $('btnManualReset').onclick = function () {
      ['mLow', 'mHigh', 'mAvg', 'mChange', 'mUrl', 'mNote', 'mTime'].forEach(function (id) { $(id).value = ''; });
      $('mDate').value = todayStr();
      applyPreset();
    };
    $('btnManualJson').onclick = function () {
      var merged = mergedManual().map(function (r) { var o = stripInternal(r); o.origin = 'manual'; o.status = 'ok'; return o; });
      AlExport.downloadJson(merged, 'manual_prices.json');
      toast('已下载 manual_prices.json（共 ' + merged.length + ' 条）；请提交/合并到仓库 data/manual_prices.json 长期保存');
    };
    $('btnManualCsv').onclick = function () {
      AlExport.exportManualCsv(mergedManual().map(function (r) { return { date: r.date, time: r.time || '', spec: r.spec, category: r.category, market: r.market, source: r.source, price_low: r.price_low, price_high: r.price_high, price_avg: r.price_avg, change: r.change, unit: r.unit, source_url: r.source_url || '', note: r.note || '', entered_at: r.entered_at || r.fetched_at || '' }; }), '手工录入全部记录.csv');
      toast('已导出手工录入全部记录 CSV');
    };
  }
  function persistLocal() {
    try {
      var arr = state.manualLocal.map(function (r) { var o = stripInternal(r); o.entered_at = r.entered_at || r.fetched_at || ''; return o; });
      localStorage.setItem(MANUAL_KEY, JSON.stringify(arr));
    } catch (e) { toast('localStorage 写入失败（浏览器可能禁用了本地存储）：' + e.message); }
  }
  function renderManual() {
    var merged = mergedManual();
    $('manualCount').textContent = '共 ' + merged.length + ' 条（仓库文件 ' + state.manualFile.length + ' 条 + 本浏览器 ' + state.manualLocal.length + ' 条）';
    var tbody = $('manualTable').querySelector('tbody');
    if (!merged.length) {
      tbody.innerHTML = '<tr><td colspan="14" style="text-align:center;color:#6b7280;padding:18px">暂无手工录入记录</td></tr>';
    } else {
      tbody.innerHTML = merged.map(function (r) {
        var chg = r.change;
        var chgCls = chg === null ? 'flat' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat';
        var action = r._local
          ? '<button class="btn link" data-del-local="' + esc(r._id || '') + '">删除本地</button>'
          : '<span style="color:#9ca3af;font-size:12px">仓库文件</span>';
        return '<tr>' +
          '<td>' + esc(r.date) + '</td>' +
          '<td>' + esc(r.time || '—') + '</td>' +
          '<td>' + esc(r.category) + '</td>' +
          '<td>' + esc(r.spec) + '</td>' +
          '<td>' + esc(r.market) + '</td>' +
          '<td>' + esc(r.source) + ' <span class="badge manual" style="font-size:10.5px;padding:0 5px">人工</span></td>' +
          '<td class="num">' + fmt(r.price_low) + '</td>' +
          '<td class="num">' + fmt(r.price_high) + '</td>' +
          '<td class="num"><b>' + fmt(avgOf(r)) + '</b></td>' +
          '<td class="num ' + chgCls + '">' + fmtSigned(chg) + '</td>' +
          '<td>' + esc(r.unit) + '</td>' +
          '<td>' + sourceLink(r.source_url) + '</td>' +
          '<td class="wrap" title="' + esc(r.note || '') + '">' + esc(r.note || '—') + '</td>' +
          '<td>' + action + '</td>' +
          '</tr>';
      }).join('');
      tbody.querySelectorAll('[data-del-local]').forEach(function (btn) {
        btn.onclick = function () {
          var id = btn.getAttribute('data-del-local');
          state.manualLocal = state.manualLocal.filter(function (r) { return String(r._id || '') !== id; });
          persistLocal();
          renderManual();
          toast('已删除该条本地记录（仓库文件中的记录不受影响）');
        };
      });
    }
    if (window.AlCharts) AlCharts.renderManual(merged);
  }

  /* ---------------- 导出按钮 ---------------- */
  function sortAsc(recs) {
    return recs.slice().sort(function (a, b) {
      return String(a.date + '|' + (a.category || '') + '|' + (a.source || '')).localeCompare(String(b.date + '|' + (b.category || '') + '|' + (b.source || '')));
    });
  }
  function initToolbar() {
    $('btnExportCsv').onclick = function () {
      var rows = sortAsc(getFiltered());
      AlExport.exportAutoCsv(rows, '铝价_当前筛选_' + todayStr() + '.csv');
      toast('已导出当前筛选 CSV（' + rows.length + ' 条，UTF-8 BOM）');
    };
    $('btnExportXlsx').onclick = function () {
      var rows = sortAsc(getFiltered());
      if (AlExport.exportAutoXlsx(rows, '铝价_当前筛选_' + todayStr() + '.xlsx')) toast('已导出当前筛选 Excel（明细/汇总/基差序列，' + rows.length + ' 条）');
    };
    $('btnExportAllCsv').onclick = function () {
      var rows = sortAsc(state.auto);
      AlExport.exportAutoCsv(rows, '铝价_全量历史_' + todayStr() + '.csv');
      toast('已导出全量历史 CSV（' + rows.length + ' 条，不受当前筛选限制）');
    };
    $('btnExportAllXlsx').onclick = function () {
      var rows = sortAsc(state.auto);
      if (AlExport.exportAutoXlsx(rows, '铝价_全量历史_' + todayStr() + '.xlsx')) toast('已导出全量历史 Excel（明细/汇总/基差序列，' + rows.length + ' 条，不受当前筛选限制）');
    };
    document.querySelectorAll('[data-png]').forEach(function (btn) {
      btn.onclick = function () { AlCharts.exportPng(btn.getAttribute('data-png'), btn.getAttribute('data-name') || 'chart'); };
    });
    document.querySelectorAll('#trendRange button').forEach(function (btn) {
      btn.onclick = function () {
        document.querySelectorAll('#trendRange button').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        state.trendDays = Number(btn.getAttribute('data-days')) || 30;
        render();
      };
    });
  }

  /* ---------------- 主渲染 ---------------- */
  function render() {
    if (!state.ready) return;
    var filtered = getFiltered();
    renderKpi(filtered);
    renderHistory(filtered);
    var specSel = state.filters.spec === ALL ? null : state.filters.spec;
    var catSel = state.filters.category === ALL ? null : state.filters.category;
    if (window.AlCharts && window.Chart) {
      AlCharts.renderTrend(filtered, state.trendDays);
      AlCharts.renderCompare(filtered, specSel, catSel);
      AlCharts.renderBasis(getBasisScope());
      AlCharts.renderBar(filtered, specSel, catSel);
      AlCharts.renderStatus(filtered);
    }
    renderManual();
    var latestFetch = state.auto.map(function (r) { return r.fetched_at || ''; }).sort().slice(-1)[0];
    $('pageUpdated').textContent = '最近抓取：' + (latestFetch || '—') + ' · 自动记录 ' + state.auto.length + ' 条';
  }

  function boot() {
    loadAll().then(function () {
      initFilters();
      initManualForm();
      initToolbar();
      render();
    }).catch(function (e) {
      console.error(e);
      toast('初始化失败：' + e.message, 6000);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
