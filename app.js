/* app.js — 铝价数据看板：三个一级标签、统一历史体系、人工补录、备份恢复、立即刷新 */
(function () {
  'use strict';

  var MANUAL_KEY = 'al_manual_prices_v2';
  var LEGACY_MANUAL_KEY = 'al_manual_prices_v1';
  var AUTO_BACKUP_KEY = 'al_auto_backup_v1';
  var REFRESH_KEY = 'al_refresh_state_v1';
  var ALL = '__ALL__';
  var STATUS_TEXT = { ok: '正常', suspect: '存疑', stale: '滞后', failed: '失败' };
  var ORIGIN_TEXT = { auto: '自动抓取', manual: '人工补录' };

  var state = {
    autoRepo: [],
    autoBackup: [],
    auto: [],
    manualRepo: [],
    manualLocal: [],
    manual: [],
    all: [],
    config: null,
    refreshCfg: null,
    lastRun: null,
    activeTab: 'dashboard',
    trend: { range: '30', scope: 'all', scopeValue: '', sources: [], _srcKey: '', _srcList: [] },
    backfillReport: null,
    backfill: { state: 'idle', run_id: null, run_url: '', started_at: '', message: '', dry_run: false, report: null, start_date: '', end_date: '', sources: [] },
    backfillPollTimer: null,
    manualForm: { editingId: null, editingBaseId: null, search: '', page: 1, size: 8 },
    history: {
      start: '', end: '', spec: ALL, category: ALL, market: ALL, source: ALL, origin: ALL,
      sort: 'date_desc', page: 1, size: 20
    },
    refresh: { state: 'idle', dismissed: false },
    pollTimer: null,
    ready: false
  };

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
  function nowIso() {
    var d = new Date();
    var off = -d.getTimezoneOffset();
    var sign = off >= 0 ? '+' : '-';
    var oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
    var om = String(Math.abs(off) % 60).padStart(2, '0');
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') +
      'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0') + sign + oh + ':' + om;
  }
  function fmtDateTime(s) {
    if (!s) return '—';
    var t = String(s).replace('T', ' ');
    return t.length >= 16 ? t.slice(0, 16) : t;
  }
  function hashStr(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
  }
  function toast(msg, ms) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, ms || 3200);
  }
  function statusBadge(status) {
    var s = String(status || '').toLowerCase();
    var txt = STATUS_TEXT[s] || s || '未知';
    return '<span class="badge ' + esc(s) + '">' + esc(txt) + '</span>';
  }
  function originBadge(r) {
    if (r.origin === 'manual') return '<span class="badge manual">人工</span>';
    return '<span class="badge auto">自动</span>';
  }
  function domainOf(url) {
    if (!url) return '';
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return String(url).slice(0, 28); }
  }
  function sourceLink(url) {
    if (!url) return '<span style="color:#64748b">—</span>';
    var safe = String(url);
    if (!/^https?:\/\//i.test(safe)) return '<span class="note-cell" title="' + esc(safe) + '">' + esc(safe.slice(0, 24)) + '</span>';
    return '<a class="src-link" href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer" title="' + esc(safe) + '">' + esc(domainOf(safe)) + '</a>';
  }
  function changeClass(v) { var n = num(v); return n === null ? '' : n > 0 ? 'up' : n < 0 ? 'down' : 'flat'; }

  function loadJson(url) {
    return fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    });
  }
  function loadOptionalJson(url) {
    return loadJson(url).catch(function () { return null; });
  }

  /* ---------------- 数据规范化与合并 ---------------- */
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
    o._key = [o.date, o.spec, o.category, o.market, o.source].join('|');
    return o;
  }
  function contentKeyOf(r) {
    return [r.date, r.time || '', r.spec, r.category, r.market, r.source, r.price_low, r.price_high, avgOf(r), r.change, r.unit].join('|');
  }
  function repoManualId(r) { return 'repo_' + hashStr(contentKeyOf(r)); }
  function normalizeManual(r, isLocal) {
    var o = Object.assign({}, r);
    o.origin = 'manual';
    o._local = !!isLocal;
    o.status = String(o.status || 'ok').toLowerCase();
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
    if (o.price_low === null && o.price_high === null && o.price_avg !== null) { o.price_low = o.price_avg; o.price_high = o.price_avg; }
    if (!o._id) o._id = (isLocal ? 'local_' : 'repo_') + hashStr(contentKeyOf(o));
    return o;
  }
  function mergeAuto(repo, backup) {
    var map = {};
    (backup || []).forEach(function (r) { map[r._key] = r; });
    (repo || []).forEach(function (r) { map[r._key] = r; });
    var out = Object.keys(map).map(function (k) { return map[k]; });
    out.sort(function (a, b) {
      return String(a.date + '|' + (a.source || '') + '|' + (a.category || '')).localeCompare(String(b.date + '|' + (b.source || '') + '|' + (b.category || '')));
    });
    return out;
  }
  function mergeManual(repo, local) {
    var map = {};
    (repo || []).forEach(function (r) { map[r._id] = r; });
    (local || []).forEach(function (r) {
      if (r._deleted) { delete map[r._id]; return; }
      map[r._id] = r;
    });
    var list = Object.keys(map).map(function (k) { return map[k]; });
    // 内容完全相同的记录只保留一条（优先本地）
    var seen = {}, dedup = [];
    list.sort(function (a, b) { return (b._local ? 1 : 0) - (a._local ? 1 : 0); });
    list.forEach(function (r) {
      var k = contentKeyOf(r);
      if (seen[k]) return;
      seen[k] = 1;
      dedup.push(r);
    });
    dedup.sort(function (a, b) {
      return String(b.date + '|' + (b.time || '') + '|' + (b.entered_at || b.fetched_at || '')).localeCompare(String(a.date + '|' + (a.time || '') + '|' + (a.entered_at || a.fetched_at || '')));
    });
    return dedup;
  }
  function stripInternal(r) {
    var o = {};
    Object.keys(r).forEach(function (k) { if (k[0] !== '_') o[k] = r[k]; });
    o.origin = 'manual';
    o.status = 'ok';
    return o;
  }
  function recomputeDerived() {
    state.auto = mergeAuto(state.autoRepo, state.autoBackup);
    state.manual = mergeManual(state.manualRepo, state.manualLocal);
    state.all = state.auto.concat(state.manual);
  }
  function persistLocalManual() {
    try {
      var arr = state.manualLocal.map(function (r) {
        var o = stripInternal(r);
        o._id = r._id;
        if (r._deleted) o._deleted = true;
        if (r._overrideOf) o._overrideOf = r._overrideOf;
        return o;
      });
      localStorage.setItem(MANUAL_KEY, JSON.stringify({ version: 2, records: arr }));
    } catch (e) { toast('本浏览器无法写入 localStorage：' + e.message, 5000); }
  }
  function loadLocalManual() {
    var out = [];
    try {
      var raw = localStorage.getItem(MANUAL_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        var arr = Array.isArray(parsed) ? parsed : (parsed && parsed.records) || [];
        out = arr.map(function (r) {
          var o = normalizeManual(r, true);
          o._deleted = !!r._deleted;
          o._overrideOf = r._overrideOf || null;
          return o;
        });
      } else {
        var legacy = localStorage.getItem(LEGACY_MANUAL_KEY);
        if (legacy) {
          var la = JSON.parse(legacy);
          if (Array.isArray(la)) {
            out = la.map(function (r) { return normalizeManual(r, true); });
            state.manualLocal = out;
            persistLocalManual();
            localStorage.removeItem(LEGACY_MANUAL_KEY);
          }
        }
      }
    } catch (e) { console.warn('localStorage 读取失败', e); }
    return out;
  }
  function loadAutoBackup() {
    try {
      var raw = localStorage.getItem(AUTO_BACKUP_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.map(normalizeAuto) : [];
    } catch (e) { return []; }
  }
  function persistAutoBackup() {
    try { localStorage.setItem(AUTO_BACKUP_KEY, JSON.stringify(state.autoBackup.map(function (r) { var o = Object.assign({}, r); delete o._key; return o; }))); } catch (e) {}
  }

  /* ---------------- 加载 ---------------- */
  function fetchRepoData() {
    return Promise.all([
      loadJson('data/al_price.json').catch(function (e) { console.warn('al_price.json', e); toast('读取 data/al_price.json 失败：' + e.message); return []; }),
      loadOptionalJson('data/manual_prices.json'),
      loadOptionalJson('data/last_run.json'),
      loadOptionalJson('data/history_backfill.json')
    ]);
  }
  function loadAll() {
    return Promise.all([
      fetchRepoData(),
      loadOptionalJson('config/sources.json'),
      loadOptionalJson('config/refresh.json')
    ]).then(function (res) {
      var data = res[0] || [];
      var autoArr = Array.isArray(data[0]) ? data[0] : (data[0] && data[0].records) || [];
      state.autoRepo = autoArr.map(normalizeAuto);
      var manualArr = Array.isArray(data[1]) ? data[1] : (data[1] && data[1].records) || [];
      state.manualRepo = manualArr.map(function (r) { return normalizeManual(r, false); });
      state.lastRun = data[2] || null;
      state.backfillReport = data[3] || null;
      state.config = res[1] || null;
      var rcfg = res[2] || {};
      state.refreshCfg = {
        endpoint: typeof rcfg.endpoint === 'string' ? rcfg.endpoint.trim().replace(/\/+$/, '') : '',
        actions_url: rcfg.actions_url || 'https://github.com/P-AAA/al-price-tracker/actions/workflows/fetch-price.yml',
        cooldown_seconds: Number(rcfg.cooldown_seconds || 60)
      };
      try {
        var q = new URLSearchParams(location.search).get('api');
        if (q && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(q)) state.refreshCfg.endpoint = q.replace(/\/+$/, '');
      } catch (e) {}
      state.autoBackup = loadAutoBackup();
      state.manualLocal = loadLocalManual();
      recomputeDerived();
      state.ready = true;
    });
  }
  function reloadDataOnly() {
    return fetchRepoData().then(function (data) {
      var autoArr = Array.isArray(data[0]) ? data[0] : [];
      state.autoRepo = autoArr.map(normalizeAuto);
      var manualArr = Array.isArray(data[1]) ? data[1] : [];
      state.manualRepo = manualArr.map(function (r) { return normalizeManual(r, false); });
      state.lastRun = data[2] || null;
      state.backfillReport = data[3] || null;
      if (state.backfill && state.backfill.report && state.backfillReport) state.backfill.report = state.backfillReport;
      recomputeDerived();
    });
  }

  /* ---------------- 标签切换 ---------------- */
  function switchTab(name) {
    if (['dashboard', 'manual', 'history'].indexOf(name) < 0) name = 'dashboard';
    state.activeTab = name;
    document.querySelectorAll('.tab').forEach(function (btn) {
      var active = btn.getAttribute('data-tab') === name;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'tab-' + name);
    });
    if (name === 'dashboard') renderDashboard();
    else if (name === 'manual') renderManual();
    else if (name === 'history') renderHistory();
  }
  function initTabs() {
    document.querySelectorAll('.tab').forEach(function (btn) {
      btn.onclick = function () { switchTab(btn.getAttribute('data-tab')); };
      btn.onkeydown = function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
        var i = tabs.indexOf(btn);
        var next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        next.focus(); switchTab(next.getAttribute('data-tab'));
      };
    });
  }

  /* ---------------- KPI / 看板 ---------------- */
  function autoSources() {
    var cfg = state.config && state.config.sources ? state.config.sources : [];
    return cfg.filter(function (s) { return s.type !== 'manual' && s.enabled !== false; }).sort(function (a, b) { return Number(a.priority || 50) - Number(b.priority || 50); });
  }
  function allSourcesInData() {
    return uniq(state.all.map(function (r) { return r.source; }));
  }
  function latestRecordFor(sourceNames) {
    var cands = state.all.filter(function (r) {
      if (sourceNames && sourceNames.length && sourceNames.indexOf(r.source) < 0) return false;
      return true;
    }).filter(function (r) { return r.date; });
    if (!cands.length) return null;
    cands.sort(function (a, b) {
      var ka = String(a.date) + '|' + (a.time || '') + '|' + (a.fetched_at || a.entered_at || '');
      var kb = String(b.date) + '|' + (b.time || '') + '|' + (b.fetched_at || b.entered_at || '');
      if (ka === kb) return b.origin === 'manual' ? -1 : 1;
      return ka < kb ? 1 : -1;
    });
    return cands[0];
  }
  function previousValid(r) {
    var cands = state.all.filter(function (x) {
      return x.source === r.source && x.spec === r.spec && x.category === r.category && x.market === r.market &&
        x.status === 'ok' && avgOf(x) !== null && String(x.date) < String(r.date);
    }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    return cands[0] || null;
  }
  function latestKpis() {
    var list = [];
    var seenSources = {};
    autoSources().forEach(function (cfg) {
      var rec = latestRecordFor([cfg.name, cfg.short_name, cfg.id]);
      if (rec) seenSources[rec.source] = 1;
      list.push({
        cfg: cfg, rec: rec,
        name: cfg.name || cfg.short_name,
        sourceNames: [cfg.name, cfg.short_name, cfg.id]
      });
    });
    // 若数据中出现未在配置里的自动来源，也动态展示
    var autoInData = uniq(state.auto.map(function (r) { return r.source; }));
    autoInData.forEach(function (src) {
      if (seenSources[src]) return;
      var exists = list.some(function (k) { return k.rec && k.rec.source === src; });
      if (exists) return;
      list.push({ cfg: null, rec: latestRecordFor([src]), name: src, sourceNames: [src], extraAuto: true });
    });
    // 人工来源：每个来源展示最新一条
    var manualSources = uniq(state.manual.map(function (r) { return r.source; }));
    manualSources.slice(0, 3).forEach(function (src) {
      var rec = latestRecordFor([src]);
      if (rec) list.push({ cfg: null, rec: rec, name: src, sourceNames: [src], manual: true });
    });
    return list.map(function (item) {
      var rec = item.rec;
      var change = null, pct = null;
      if (rec && avgOf(rec) !== null) {
        change = rec.change;
        if (change === null) {
          var prev = previousValid(rec);
          if (prev) change = Math.round((avgOf(rec) - avgOf(prev)) * 100) / 100;
        }
        if (change !== null && avgOf(rec) !== null && (avgOf(rec) - change) !== 0) pct = change / (avgOf(rec) - change) * 100;
      }
      var manual = !!(item.manual || (rec && rec.origin === 'manual'));
      return {
        name: item.name,
        rec: rec, change: change, pct: pct, manual: manual,
        tag: manual ? '人工补录' : (rec ? ((rec.category || '') + ' · ' + (rec.market || '')) : ((item.cfg && item.cfg.category) || '自动抓取')),
        value: rec && avgOf(rec) !== null ? fmt(avgOf(rec)) : '—',
        unit: rec ? (rec.unit || '') : ((item.cfg && item.cfg.unit) || ''),
        status: rec ? rec.status : 'failed',
        dateText: rec ? (avgOf(rec) === null ? ('抓取失败 · 记录 ' + rec.date) : ((rec.data_date && rec.data_date !== rec.date) ? ('数据日期 ' + rec.data_date + ' · 记录 ' + rec.date) : ('数据日期 ' + rec.date))) : '暂无记录',
        rangeText: rec && rec.price_low !== null && rec.price_low !== undefined && rec.price_high !== null ? ('区间 ' + fmt(rec.price_low) + ' ~ ' + fmt(rec.price_high)) : '',
        fetchedText: rec ? fmtDateTime(rec.fetched_at || rec.entered_at) : '',
        sourceUrl: rec ? (rec.source_url || '') : '',
        contract: rec ? (rec.contract || '') : '',
        categoryLine: rec ? ((rec.category || '') + ' · ' + (rec.market || '')) : ''
      };
    });
  }
  function renderKpis() {
    var grid = $('kpiGrid');
    var items = latestKpis();
    if (!items.length) {
      grid.innerHTML = '<div class="empty-box" style="grid-column:1/-1">暂无价格数据，请先运行抓取或到“人工补录”添加记录。</div>';
      return;
    }
    grid.innerHTML = items.map(function (k) {
      var chg = k.change;
      var chgCls = changeClass(chg);
      var chgText = chg === null ? '—' : (fmtSigned(chg) + (k.pct !== null && isFinite(k.pct) ? ' (' + (k.pct > 0 ? '+' : '') + k.pct.toFixed(2) + '%)' : ''));
      return '<article class="kpi">' +
        '<div class="k-top"><span class="k-name" title="' + esc(k.name) + '">' + esc(k.name) + '</span>' +
        '<span class="k-tag' + (k.manual ? ' manual' : '') + '">' + esc(k.manual ? '人工' : '自动') + '</span></div>' +
        '<div class="k-value">' + esc(k.value) + ' <span class="unit">' + esc(k.unit) + '</span></div>' +
        '<div class="k-change ' + chgCls + '">' + esc(chgText) + '</div>' +
        (k.rangeText ? '<div class="k-range">' + esc(k.rangeText) + '</div>' : '') +
        '<div class="k-foot"><span>' + esc(k.dateText) + '</span>' + statusBadge(k.status) + '</div>' +
        '<div class="k-foot"><span class="src-link">' + (k.contract ? '合约 ' + esc(k.contract) + ' · ' : '') + esc(k.categoryLine || k.tag) + '</span>' +
        (k.sourceUrl ? '<a class="src-link" href="' + esc(k.sourceUrl) + '" target="_blank" rel="noopener noreferrer" title="' + esc(k.sourceUrl) + '">来源链接</a>' : '') + '</div>' +
        '</article>';
    }).join('');
  }
  function latestUpdateTime() {
    var times = state.all.map(function (r) { return r.fetched_at || r.entered_at || ''; }).filter(Boolean);
    times.sort();
    return times.length ? times[times.length - 1] : '';
  }
  function renderHeaderMeta() {
    var latest = latestUpdateTime();
    var latestRun = state.lastRun;
    var text = '更新于 ' + (latest ? fmtDateTime(latest) : '—');
    if (latestRun && latestRun.finished_at) text = '最近抓取 ' + fmtDateTime(latestRun.finished_at) + ' · 记录更新 ' + (latest ? fmtDateTime(latest) : '—');
    $('pageUpdated').textContent = text + ' · 自动 ' + state.auto.length + ' 条 · 人工 ' + state.manual.length + ' 条';
    $('dashMeta').textContent = '自动抓取 ' + state.auto.length + ' 条 + 人工补录 ' + state.manual.length + ' 条；卡片按来源动态展示，无数据显示为“—”。';
  }

  function trendScopeLabel() {
    var t = state.trend;
    if (t && t.scope === 'spec') return '指定品种：' + (t.scopeValue || '未选择');
    if (t && t.scope === 'category') return '指定类别：' + (t.scopeValue || '未选择');
    return '全部来源';
  }
  function trendValidBase() {
    return state.all.filter(function (r) {
      if (String(r.status || '').toLowerCase() === 'failed') return false;
      var a = avgOf(r);
      return a !== null && a > 0;
    });
  }
  function trendScopeValues(scope) {
    var field = scope === 'spec' ? 'spec' : scope === 'category' ? 'category' : null;
    if (!field) return [];
    return uniq(trendValidBase().map(function (r) { return r[field]; }).filter(Boolean)).sort(function (a, b) { return String(a).localeCompare(String(b), 'zh-CN'); });
  }
  function trendScopeRecords(scope, scopeValue) {
    var recs = trendValidBase();
    if (scope === 'spec') return recs.filter(function (r) { return r.spec === scopeValue; });
    if (scope === 'category') return recs.filter(function (r) { return r.category === scopeValue; });
    return recs;
  }
  // 只按“对比范围”过滤，不再按品种/类别把其他来源提前过滤掉；来源多选在图表 datasets 构造时按 source 处理
  function trendSourceList(scope, scopeValue) {
    if (scope === undefined) { scope = state.trend.scope; scopeValue = state.trend.scopeValue; }
    var recs = trendScopeRecords(scope, scopeValue);
    var by = {};
    recs.forEach(function (r) {
      var src = r.source || '未知来源';
      if (!by[src]) by[src] = { source: src, manual: false, latest: '', count: 0, cats: {}, specs: {}, markets: {} };
      var b = by[src];
      b.count++;
      if (r.origin === 'manual') b.manual = true;
      if (r.category) b.cats[r.category] = 1;
      if (r.spec) b.specs[r.spec] = 1;
      if (r.market) b.markets[r.market] = 1;
      var d = String(r.data_date || r.date || '');
      if (d > String(b.latest)) b.latest = d;
    });
    var arr = Object.keys(by).map(function (k) {
      var b = by[k];
      b.categories = Object.keys(b.cats);
      b.specsList = Object.keys(b.specs);
      b.markets = Object.keys(b.markets);
      return b;
    });
    arr.sort(function (a, b) {
      if (a.manual !== b.manual) return a.manual ? 1 : -1;
      return String(b.latest).localeCompare(String(a.latest)) || a.source.localeCompare(b.source, 'zh-CN');
    });
    return arr;
  }
  function initTrendControls() {
    var validScopes = ['all', 'spec', 'category'];
    if (validScopes.indexOf(state.trend.scope) < 0) state.trend.scope = 'all';
    var scopeSel = $('trendScope');
    if (scopeSel) scopeSel.value = state.trend.scope;
    var valWrap = $('trendScopeValueWrap');
    var valSel = $('trendScopeValue');
    if (state.trend.scope === 'all') {
      state.trend.scopeValue = '';
      if (valWrap) valWrap.hidden = true;
      if (valSel) valSel.innerHTML = '';
    } else {
      var values = trendScopeValues(state.trend.scope);
      if (!state.trend.scopeValue || values.indexOf(state.trend.scopeValue) < 0) state.trend.scopeValue = values[0] || '';
      if (valWrap) valWrap.hidden = false;
      if (valSel) {
        valSel.innerHTML = values.length ? values.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + '</option>'; }).join('') : '<option value="">暂无可选值</option>';
        valSel.value = state.trend.scopeValue;
      }
    }
    var opts = trendSourceList(state.trend.scope, state.trend.scopeValue);
    var validNames = opts.map(function (o) { return o.source; });
    var scopeKey = state.trend.scope + '|' + (state.trend.scopeValue || '');
    if (state.trend._srcKey !== scopeKey) {
      // 首次进入或切换对比范围：默认全选当前范围内所有具有有效价格的来源
      state.trend._srcKey = scopeKey;
      state.trend.sources = validNames.slice();
    } else {
      var prevAll = Array.isArray(state.trend._srcList) ? state.trend._srcList : [];
      var wasAll = Array.isArray(state.trend.sources) && state.trend.sources.length === prevAll.length && prevAll.every(function (n) { return state.trend.sources.indexOf(n) >= 0; });
      if (!Array.isArray(state.trend.sources)) state.trend.sources = validNames.slice();
      else state.trend.sources = state.trend.sources.filter(function (s) { return validNames.indexOf(s) >= 0; });
      // 数据刷新后若此前是全选，则自动纳入新增的有效来源；若用户主动清空或部分勾选，则保留用户选择
      if (wasAll) state.trend.sources = validNames.slice();
    }
    state.trend._srcList = validNames.slice();
    renderSourcePanel(opts);
  }
  function renderSourcePanel(opts) {
    if (!opts) opts = trendSourceList(state.trend.scope, state.trend.scopeValue);
    var list = $('sourceMsList');
    if (!list) return;
    if (!opts.length) {
      list.innerHTML = '<div style="padding:8px 6px;color:#475569;font-size:12.5px">当前对比范围暂无可用来源</div>';
    } else {
      list.innerHTML = opts.map(function (o) {
        var checked = state.trend.sources.indexOf(o.source) >= 0;
        var specText = o.specsList && o.specsList.length ? o.specsList.join('/') : '';
        var catText = o.categories && o.categories.length ? o.categories.join('/') : '';
        var detail = [specText, catText].filter(Boolean).join(' · ');
        return '<label><input type="checkbox" value="' + esc(o.source) + '"' + (checked ? ' checked' : '') + '>' +
          '<span>' + esc(o.source) + (detail ? ' · ' + esc(detail) : '') + (o.manual ? '（人工）' : '') + '</span><span class="meta">' + o.count + ' 条</span></label>';
      }).join('');
    }
    var total = opts.length, sel = state.trend.sources.length;
    var label;
    if (!total) label = '来源：无可选';
    else if (sel === total) label = '来源：全部（' + total + '）';
    else if (sel === 0) label = '来源：未选择';
    else label = '来源：已选 ' + sel + ' / ' + total;
    var lbl = $('sourceMsLabel'); if (lbl) lbl.textContent = label;
  }
  function initTrendEvents() {
    var scopeSel = $('trendScope');
    if (scopeSel) scopeSel.onchange = function () {
      if (this.value === state.trend.scope) return;
      state.trend.scope = this.value;
      state.trend.scopeValue = '';
      initTrendControls();
      renderDashboard();
    };
    var valSel = $('trendScopeValue');
    if (valSel) valSel.onchange = function () {
      state.trend.scopeValue = this.value;
      initTrendControls();
      renderDashboard();
    };
    document.querySelectorAll('#rangeSeg button').forEach(function (btn) {
      btn.onclick = function () {
        document.querySelectorAll('#rangeSeg button').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        state.trend.range = btn.getAttribute('data-range') || '30';
        renderDashboard();
      };
    });
    var btn = $('sourceMsBtn'), panel = $('sourceMsPanel');
    if (btn && panel) {
      btn.onclick = function (e) {
        e.stopPropagation();
        var open = !panel.hidden;
        panel.hidden = open;
        btn.setAttribute('aria-expanded', open ? 'false' : 'true');
      };
      document.addEventListener('click', function (e) {
        if (!panel.hidden && !$('sourceMs').contains(e.target)) {
          panel.hidden = true;
          btn.setAttribute('aria-expanded', 'false');
        }
      });
      $('sourceMsList').addEventListener('change', function (e) {
        if (e.target && e.target.type === 'checkbox') {
          var vals = Array.prototype.slice.call(this.querySelectorAll('input:checked')).map(function (el) { return el.value; });
          state.trend.sources = vals;
          renderSourcePanel();
          renderDashboard();
        }
      });
      $('msAll').onclick = function () {
        state.trend.sources = trendSourceList(state.trend.scope, state.trend.scopeValue).map(function (o) { return o.source; });
        renderSourcePanel(); renderDashboard();
      };
      $('msNone').onclick = function () {
        state.trend.sources = [];
        renderSourcePanel(); renderDashboard();
      };
    }
  }

  function currentTrendSeries() {
    var opts = { scope: state.trend.scope, scopeValue: state.trend.scopeValue, sources: state.trend.sources, range: state.trend.range };
    var built = window.AlCharts ? AlCharts.buildSeries(state.all, opts) : { labels: [], datasets: [], minDate: '', maxDate: '', unit: '', units: [], scope: state.trend.scope, scopeValue: state.trend.scopeValue, scopeLabel: trendScopeLabel(), sourceCount: 0, specCount: 0, categoryCount: 0, recordCount: 0, empty: '图表组件未加载' };
    built.scope = state.trend.scope;
    built.scopeValue = state.trend.scopeValue;
    built.scopeLabel = built.scopeLabel || trendScopeLabel();
    built.range = state.trend.range;
    return built;
  }

  function recordSortRecent(a, b) {
    var ka = String(a.date) + '|' + (a.time || '') + '|' + (a.fetched_at || a.entered_at || '');
    var kb = String(b.date) + '|' + (b.time || '') + '|' + (b.fetched_at || b.entered_at || '');
    return ka < kb ? 1 : ka > kb ? -1 : 0;
  }
  function renderRecordTable(records, opts) {
    opts = opts || {};
    var isRecent = !!opts.recent;
    if (!records.length) return '<div class="empty-box">暂无价格记录</div>';
    var rows = records.map(function (r) {
      var chg = r.change; var cls = changeClass(chg);
      return '<tr>' +
        '<td>' + esc(r.date) + '</td>' +
        '<td>' + esc(r.spec) + ' <span style="color:#64748b">·</span> ' + esc(r.category) + '</td>' +
        '<td>' + esc(r.source) + ' ' + originBadge(r) + '</td>' +
        '<td>' + esc(r.market) + '</td>' +
        '<td class="num"><b>' + fmt(avgOf(r)) + '</b></td>' +
        '<td class="num ' + cls + '">' + fmtSigned(chg) + '</td>' +
        '<td>' + statusBadge(r.status) + '</td>' +
        '<td>' + (r.contract ? esc(r.contract) : '—') + '</td>' +
        (isRecent ? '' : '<td><button class="btn sm" data-detail="' + esc(r._uid || '') + '">详情</button></td>') +
        '</tr>';
    }).join('');
    var cards = records.map(function (r) {
      var chg = r.change; var cls = changeClass(chg);
      return '<article class="rec-card">' +
        '<div class="rc-top"><span class="rc-date">' + esc(r.date) + ' · 数据日期 ' + esc(r.data_date || r.date) + '</span>' + statusBadge(r.status) + '</div>' +
        '<div class="rc-title">' + esc(r.spec) + ' <span class="badge" style="background:#eef2f7;color:#334155;font-weight:500">' + esc(r.category) + '</span> ' + originBadge(r) + '</div>' +
        '<div class="rc-row"><span class="rc-price">' + fmt(avgOf(r)) + ' <span style="font-size:12px;font-weight:500;color:#475569">' + esc(r.unit || '') + '</span></span>' +
        '<span class="rc-chg ' + cls + '">' + fmtSigned(chg) + '</span></div>' +
        '<div class="rc-foot"><span>' + esc(r.source) + ' · ' + esc(r.market) + '</span>' +
        (isRecent ? '' : '<button class="btn sm" data-detail="' + esc(r._uid || '') + '">详情</button>') + '</div>' +
        '</article>';
    }).join('');
    return '<div class="table-wrap desktop-only"><table><thead><tr>' +
      '<th>日期</th><th>品种 / 类别</th><th>来源</th><th>市场</th><th class="num">均价</th><th class="num">涨跌</th><th>状态</th><th>合约</th>' + (isRecent ? '' : '<th>操作</th>') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="record-cards mobile-only">' + cards + '</div>';
  }
  function attachDetailButtons(container, records) {
    if (!container) return;
    container.querySelectorAll('[data-detail]').forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute('data-detail');
        var rec = records.filter(function (r) { return r._uid === id; })[0];
        if (rec) openDetail(rec);
      };
    });
  }
  function tagRecordUids(records) {
    records.forEach(function (r, i) { r._uid = (r.origin || 'x') + '_' + i + '_' + (r._id || r._key || ''); });
    return records;
  }

  function renderDashboard() {
    if (!state.ready) return;
    renderHeaderMeta();
    renderKpis();
    initTrendControls();
    var series = currentTrendSeries();
    if (window.AlCharts) AlCharts.renderTrend(state.all, { scope: state.trend.scope, scopeValue: state.trend.scopeValue, sources: state.trend.sources, range: state.trend.range });
    var recent = tagRecordUids(state.all.slice().sort(recordSortRecent).slice(0, 10));
    var wrap = $('recentWrap');
    wrap.innerHTML = renderRecordTable(recent, { recent: true });
    attachDetailButtons(wrap, recent);
    window._recentRecords = recent;
    window._trendSeries = series;
  }

  /* ---------------- 详情 ---------------- */
  function openDetail(r) {
    var rows = [
      ['日期', r.date], ['时间', r.time || '—'], ['数据日期', r.data_date || r.date],
      ['品种', r.spec], ['类别', r.category], ['市场', r.market],
      ['来源', r.source], ['数据类型', ORIGIN_TEXT[r.origin] || r.origin],
      ['最低价', r.price_low !== null && r.price_low !== undefined ? fmt(r.price_low) : '—'],
      ['最高价', r.price_high !== null && r.price_high !== undefined ? fmt(r.price_high) : '—'],
      ['均价 / 单一价', fmt(avgOf(r))], ['涨跌', fmtSigned(r.change), 'change', changeClass(r.change)],
      ['单位', r.unit || '—'], ['合约', r.contract || '—'],
      ['抓取时间', r.fetched_at ? fmtDateTime(r.fetched_at) : '—'], ['录入时间', r.entered_at ? fmtDateTime(r.entered_at) : '—'],
      ['状态', (STATUS_TEXT[r.status] || r.status) + ' (' + r.status + ')']
    ];
    var html = '<div class="dlg-grid">';
    rows.forEach(function (kv) {
      var vcls = kv[3] ? ' ' + kv[3] : '';
      html += '<div><div class="k">' + esc(kv[0]) + '</div><div class="v' + vcls + '">' + esc(kv[1]) + '</div></div>';
    });
    html += '<div class="full"><div class="k">来源链接</div><div class="v">' + (r.source_url ? '<a class="src-link" style="max-width:none;white-space:normal;word-break:break-all" href="' + esc(r.source_url) + '" target="_blank" rel="noopener noreferrer">' + esc(r.source_url) + '</a>' : '—') + '</div></div>';
    html += '<div class="full"><div class="k">备注</div><div class="v">' + esc(r.note || '—') + '</div></div>';
    html += '</div>';
    $('detailBody').innerHTML = html;
    var dlg = $('detailDialog');
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }
  function initDetailDialog() {
    $('detailClose').onclick = function () { var d = $('detailDialog'); if (d.close) d.close(); else d.removeAttribute('open'); };
    $('detailDialog').addEventListener('click', function (e) { if (e.target === this) { if (this.close) this.close(); else this.removeAttribute('open'); } });
  }

  /* ---------------- 人工补录 ---------------- */
  function manualSearchFiltered() {
    var q = state.manualForm.search.trim().toLowerCase();
    if (!q) return state.manual.slice();
    return state.manual.filter(function (r) {
      return [r.date, r.spec, r.category, r.market, r.source, r.note, r.unit].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function renderManual() {
    if (!state.ready) return;
    var total = state.manual.length;
    var localCount = state.manualLocal.filter(function (r) { return !r._deleted; }).length;
    $('manualCount').textContent = '共 ' + total + ' 条（仓库底稿 ' + state.manualRepo.length + ' 条 + 本浏览器 ' + localCount + ' 条）';
    var list = manualSearchFiltered();
    var size = state.manualForm.size;
    var pages = Math.max(1, Math.ceil(list.length / size));
    if (state.manualForm.page > pages) state.manualForm.page = pages;
    var pageRows = tagRecordUids(list.slice((state.manualForm.page - 1) * size, state.manualForm.page * size));
    var wrap = $('manualList');
    if (!list.length) {
      wrap.innerHTML = '<div class="empty-box">' + (total ? '没有匹配搜索条件的人工记录' : '还没有人工记录。在上方填写价格并保存后，会出现在这里并参与趋势图。') + '</div>';
    } else {
      var rows = pageRows.map(function (r) {
        var cls = changeClass(r.change);
        return '<tr>' +
          '<td>' + esc(r.date) + '</td>' +
          '<td>' + esc(r.spec) + ' <span style="color:#64748b">·</span> ' + esc(r.category) + '</td>' +
          '<td>' + esc(r.market) + '</td>' +
          '<td>' + esc(r.source) + ' <span class="badge manual">人工</span></td>' +
          '<td class="num">' + (r.price_low !== null ? fmt(r.price_low) : '—') + '</td>' +
          '<td class="num">' + (r.price_high !== null ? fmt(r.price_high) : '—') + '</td>' +
          '<td class="num"><b>' + fmt(avgOf(r)) + '</b></td>' +
          '<td class="num ' + cls + '">' + fmtSigned(r.change) + '</td>' +
          '<td><button class="btn sm" data-edit="' + esc(r._id) + '">编辑</button> <button class="btn sm danger" data-del="' + esc(r._id) + '">删除</button></td>' +
          '</tr>';
      }).join('');
      var cards = pageRows.map(function (r) {
        var cls = changeClass(r.change);
        return '<article class="rec-card">' +
          '<div class="rc-top"><span class="rc-date">' + esc(r.date) + (r.time ? ' ' + esc(r.time) : '') + '</span><span class="badge manual">人工补录</span></div>' +
          '<div class="rc-title">' + esc(r.spec) + ' <span class="badge" style="background:#eef2f7;color:#334155;font-weight:500">' + esc(r.category) + '</span></div>' +
          '<div class="rc-row"><span class="rc-price">' + fmt(avgOf(r)) + ' <span style="font-size:12px;font-weight:500;color:#475569">' + esc(r.unit || '') + '</span></span><span class="rc-chg ' + cls + '">' + fmtSigned(r.change) + '</span></div>' +
          '<div class="rc-foot"><span>' + esc(r.source) + ' · ' + esc(r.market) + '</span></div>' +
          (r.note ? '<div class="rc-foot"><span>' + esc(r.note) + '</span></div>' : '') +
          '<div class="rc-actions"><button class="btn sm" data-edit="' + esc(r._id) + '">编辑</button><button class="btn sm danger" data-del="' + esc(r._id) + '">删除</button></div>' +
          '</article>';
      }).join('');
      wrap.innerHTML = '<div class="table-wrap desktop-only"><table style="min-width:900px"><thead><tr><th>日期</th><th>品种 / 类别</th><th>市场</th><th>来源</th><th class="num">最低</th><th class="num">最高</th><th class="num">均价</th><th class="num">涨跌</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        '<div class="record-cards mobile-only">' + cards + '</div>';
    }
    renderPager($('manualPager'), state.manualForm.page, pages, list.length, function (p) { state.manualForm.page = p; renderManual(); });
    wrap.querySelectorAll('[data-edit]').forEach(function (btn) {
      btn.onclick = function () { startEditManual(btn.getAttribute('data-edit')); };
    });
    wrap.querySelectorAll('[data-del]').forEach(function (btn) {
      btn.onclick = function () { deleteManual(btn.getAttribute('data-del')); };
    });
  }
  function renderPager(el, page, pages, total, onGo) {
    el.innerHTML = '<span>共 ' + total + ' 条 · 第 ' + page + ' / ' + pages + ' 页</span>' +
      '<div class="pages"><button type="button" ' + (page <= 1 ? 'disabled' : '') + ' data-p="' + (page - 1) + '">上一页</button>' +
      '<button type="button" ' + (page >= pages ? 'disabled' : '') + ' data-p="' + (page + 1) + '">下一页</button></div>';
    el.querySelectorAll('button[data-p]').forEach(function (b) {
      b.onclick = function () {
        if (b.disabled) return;
        var p = Number(b.getAttribute('data-p'));
        if (p >= 1 && p <= pages) onGo(p);
      };
    });
  }
  function applyManualPresetDefaults() {
    var presets = (state.config && state.config.manual_presets) || [];
    var specList = uniq(state.all.map(function (r) { return r.spec; }).concat(presets.map(function (p) { return p.spec; })));
    $('specSuggestions').innerHTML = specList.map(function (s) { return '<option value="' + esc(s) + '"></option>'; }).join('');
    var sources = uniq(state.all.map(function (r) { return r.source; }).concat(presets.map(function (p) { return p.source_tag; })));
    $('sourceSuggestions').innerHTML = sources.map(function (s) { return '<option value="' + esc(s) + '"></option>'; }).join('');
  }
  function resetManualForm() {
    state.manualForm.editingId = null;
    state.manualForm.editingBaseId = null;
    $('manualFormTitle').textContent = '新增人工记录';
    $('manualEditBadge').hidden = true;
    $('btnManualSave').textContent = '保存记录';
    $('btnManualCancel').hidden = true;
    $('manualForm').reset();
    $('mDate').value = todayStr();
    $('mUnit').value = '元/吨';
    $('mCategory').value = '现货';
    $('mSpec').value = '';
    $('mMarket').value = '';
    $('mSource').value = '';
  }
  function startEditManual(id) {
    var r = state.manual.filter(function (x) { return x._id === id; })[0];
    if (!r) return;
    state.manualForm.editingId = id;
    state.manualForm.editingBaseId = r._local ? (r._overrideOf || (String(r._id).indexOf('repo_') === 0 ? r._id : null)) : r._id;
    $('manualFormTitle').textContent = '编辑人工记录';
    $('manualEditBadge').hidden = false;
    $('manualEditBadge').textContent = '正在编辑：' + r.date + ' ' + r.spec;
    $('btnManualSave').textContent = '保存修改';
    $('btnManualCancel').hidden = false;
    $('mDate').value = r.date || '';
    $('mSpec').value = r.spec || '';
    $('mCategory').value = r.category || '其他';
    $('mMarket').value = r.market || '';
    $('mSource').value = r.source || '';
    $('mLow').value = r.price_low !== null && r.price_low !== undefined ? r.price_low : '';
    $('mHigh').value = r.price_high !== null && r.price_high !== undefined ? r.price_high : '';
    $('mAvg').value = avgOf(r) !== null ? avgOf(r) : '';
    $('mChange').value = r.change !== null && r.change !== undefined ? r.change : '';
    $('mUnit').value = r.unit || '元/吨';
    $('mTime').value = r.time || '';
    $('mUrl').value = r.source_url || '';
    $('mNote').value = r.note || '';
    switchTab('manual');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $('mSpec').focus({ preventScroll: true });
  }
  function deleteManual(id) {
    var r = state.manual.filter(function (x) { return x._id === id; })[0];
    if (!r) return;
    if (!window.confirm('确认删除这条人工记录？\n' + r.date + ' · ' + r.spec + ' · ' + r.source + ' · ' + fmt(avgOf(r)) + ' ' + (r.unit || ''))) return;
    if (r._local) {
      if (r._overrideOf || String(r._id).indexOf('repo_') === 0) {
        // 仓库底稿的编辑覆盖：删除改为墓碑，避免底稿重新出现
        state.manualLocal = state.manualLocal.filter(function (x) { return x._id !== r._id; });
        var tomb = normalizeManual(stripInternal(r), true);
        tomb._id = r._id; tomb._deleted = true; tomb._overrideOf = r._id;
        state.manualLocal.push(tomb);
      } else {
        state.manualLocal = state.manualLocal.filter(function (x) { return x._id !== r._id; });
      }
    } else {
      // 仓库底稿记录：写本地墓碑隐藏；不会改动仓库文件
      var t = normalizeManual(stripInternal(r), true);
      t._id = r._id; t._deleted = true; t._overrideOf = r._id;
      state.manualLocal = state.manualLocal.filter(function (x) { return x._id !== r._id; });
      state.manualLocal.push(t);
    }
    persistLocalManual();
    recomputeDerived();
    if (state.manualForm.editingId === id) resetManualForm();
    renderAfterDataChange();
    toast('已删除该条人工记录（仅影响本浏览器；仓库文件未改动）');
  }
  function submitManualForm(e) {
    if (e) e.preventDefault();
    var date = $('mDate').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast('请选择日期'); $('mDate').focus(); return; }
    var spec = $('mSpec').value.trim();
    if (!spec) { toast('请填写品种'); $('mSpec').focus(); return; }
    var source = $('mSource').value.trim();
    if (!source) { toast('请填写数据来源（如 Mysteel 人工 / 云金属人工抄录）'); $('mSource').focus(); return; }
    var low = num($('mLow').value), high = num($('mHigh').value), avg = num($('mAvg').value);
    if (low !== null && high !== null && low > high) { toast('最低价不能高于最高价'); return; }
    if (avg === null && low !== null && high !== null) avg = Math.round(((low + high) / 2) * 100) / 100;
    if (avg === null && low !== null && high === null) avg = low;
    if (avg === null && high !== null && low === null) avg = high;
    if (avg === null || avg <= 0) { toast('请填写均价/单一价，或同时填写最低价与最高价'); $('mAvg').focus(); return; }
    if (low === null && high === null) { low = avg; high = avg; }
    var editing = null;
    if (state.manualForm.editingId) {
      editing = state.manual.filter(function (x) { return x._id === state.manualForm.editingId; })[0] || null;
    }
    var now = nowIso();
    var rec = {
      date: date, time: $('mTime').value || null, data_date: date,
      spec: spec, category: $('mCategory').value || '其他',
      market: $('mMarket').value.trim() || '人工',
      source: source, source_url: $('mUrl').value.trim(), contract: null,
      price: avg, price_low: low, price_high: high, price_avg: avg,
      change: num($('mChange').value), unit: $('mUnit').value.trim() || '元/吨', currency: 'CNY',
      fetched_at: editing && editing.fetched_at ? editing.fetched_at : now,
      entered_at: editing && editing.entered_at ? editing.entered_at : now,
      status: 'ok', origin: 'manual', note: $('mNote').value.trim()
    };
    var norm = normalizeManual(rec, true);
    if (editing) {
      norm.fetched_at = editing.fetched_at || now;
      norm.entered_at = editing.entered_at || now;
      norm._id = editing._id;
      if (editing._overrideOf || String(editing._id).indexOf('repo_') === 0) norm._overrideOf = editing._overrideOf || editing._id;
      // 替换本地同 id 记录（含墓碑）
      state.manualLocal = state.manualLocal.filter(function (x) { return x._id !== norm._id; });
      state.manualLocal.push(norm);
      toast('已保存修改（本浏览器）');
    } else {
      norm._id = 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
      state.manualLocal.push(norm);
      toast('已新增人工记录，已进入历史数据与对应品种趋势图');
    }
    persistLocalManual();
    recomputeDerived();
    resetManualForm();
    renderAfterDataChange();
  }
  function importManualJsonFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result || ''));
        var arr = Array.isArray(parsed) ? parsed : (parsed && parsed.manual_prices) || (parsed && parsed.records) || null;
        if (!Array.isArray(arr)) throw new Error('不是有效的 JSON 数组');
        var imported = [];
        arr.forEach(function (raw) {
          if (!raw || typeof raw !== 'object') return;
          var rec = normalizeManual(raw, true);
          if (!rec.date || !rec.spec || !rec.source || avgOf(rec) === null) return;
          rec._id = 'm_' + hashStr(contentKeyOf(rec) + '|' + Math.random().toString(36).slice(2, 6));
          rec._local = true;
          rec.entered_at = rec.entered_at || rec.fetched_at || nowIso();
          imported.push(rec);
        });
        if (!imported.length) throw new Error('文件中没有可用的人工记录');
        state.manualLocal = state.manualLocal.concat(imported);
        persistLocalManual();
        recomputeDerived();
        renderAfterDataChange();
        toast('已导入 ' + imported.length + ' 条人工记录（合并到本浏览器，可在列表中编辑）', 4200);
      } catch (err) {
        toast('导入失败：' + err.message, 4500);
      }
    };
    reader.readAsText(file, 'utf-8');
  }
  function initManualEvents() {
    resetManualForm();
    $('manualForm').addEventListener('submit', submitManualForm);
    $('btnManualReset').onclick = function () { resetManualForm(); toast('已清空表单'); };
    $('btnManualCancel').onclick = function () { resetManualForm(); toast('已取消编辑'); };
    $('manualSearch').addEventListener('input', function () { state.manualForm.search = this.value; state.manualForm.page = 1; renderManual(); });
    $('btnManualExportJson').onclick = function () {
      var arr = state.manual.map(stripInternal);
      AlExport.downloadJson(arr, 'manual_prices.json');
      toast('已导出 manual_prices.json（' + arr.length + ' 条）；提交到仓库 data/manual_prices.json 可跨设备长期保存', 4200);
    };
    $('btnManualImport').onclick = function () { $('manualFileInput').click(); };
    $('manualFileInput').onchange = function () {
      var f = this.files && this.files[0];
      if (f) importManualJsonFile(f);
      this.value = '';
    };
  }

  /* ---------------- 历史数据 ---------------- */
  function fillHistorySelects() {
    var recs = state.all;
    var specs = uniq(recs.map(function (r) { return r.spec; })).sort();
    var cats = uniq(recs.map(function (r) { return r.category; })).sort();
    var markets = uniq(recs.map(function (r) { return r.market; })).sort();
    var sources = uniq(recs.map(function (r) { return r.source; })).sort();
    function fill(id, values, label, cur) {
      var el = $(id);
      el.innerHTML = '<option value="' + ALL + '">' + label + '</option>' + values.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + '</option>'; }).join('');
      el.value = values.indexOf(cur) >= 0 ? cur : ALL;
      return el.value;
    }
    state.history.spec = fill('hSpec', specs, '全部品种', state.history.spec);
    state.history.category = fill('hCategory', cats, '全部类别', state.history.category);
    state.history.market = fill('hMarket', markets, '全部市场', state.history.market);
    state.history.source = fill('hSource', sources, '全部来源', state.history.source);
    $('hOrigin').value = state.history.origin;
    $('hSort').value = state.history.sort;
    $('hStart').value = state.history.start;
    $('hEnd').value = state.history.end;
  }
  function filteredHistory() {
    var f = state.history;
    var arr = state.all.filter(function (r) {
      if (f.start && r.date < f.start) return false;
      if (f.end && r.date > f.end) return false;
      if (f.spec !== ALL && r.spec !== f.spec) return false;
      if (f.category !== ALL && r.category !== f.category) return false;
      if (f.market !== ALL && r.market !== f.market) return false;
      if (f.source !== ALL && r.source !== f.source) return false;
      if (f.origin !== ALL && r.origin !== f.origin) return false;
      return true;
    });
    var dir = 1;
    arr.sort(function (a, b) {
      var res = 0;
      if (f.sort === 'date_desc') res = String(b.date + '|' + (b.time || '')).localeCompare(String(a.date + '|' + (a.time || '')));
      else if (f.sort === 'date_asc') res = String(a.date + '|' + (a.time || '')).localeCompare(String(b.date + '|' + (b.time || '')));
      else if (f.sort === 'avg_desc') res = (avgOf(b) === null ? -Infinity : avgOf(b)) - (avgOf(a) === null ? -Infinity : avgOf(a));
      else if (f.sort === 'avg_asc') res = (avgOf(a) === null ? Infinity : avgOf(a)) - (avgOf(b) === null ? Infinity : avgOf(b));
      else if (f.sort === 'change_desc') res = (num(b.change) === null ? -Infinity : num(b.change)) - (num(a.change) === null ? -Infinity : num(a.change));
      if (res === 0) res = String(b.fetched_at || b.entered_at || '').localeCompare(String(a.fetched_at || a.entered_at || ''));
      return res * dir;
    });
    return arr;
  }
  function renderHistory() {
    if (!state.ready) return;
    renderBackfillPanel();
    fillHistorySelects();
    var list = filteredHistory();
    var size = state.history.size;
    var pages = Math.max(1, Math.ceil(list.length / size));
    if (state.history.page > pages) state.history.page = pages;
    var pageRows = tagRecordUids(list.slice((state.history.page - 1) * size, state.history.page * size));
    $('historyMeta').textContent = '全部 ' + state.all.length + ' 条（自动 ' + state.auto.length + ' + 人工 ' + state.manual.length + '）；当前筛选 ' + list.length + ' 条。';
    var wrap = $('historyList');
    if (!list.length) {
      wrap.innerHTML = '<div class="empty-box">当前筛选条件下没有记录。可尝试放宽日期范围或重置筛选。</div>';
    } else {
      var rows = pageRows.map(function (r) {
        var cls = changeClass(r.change);
        return '<tr>' +
          '<td>' + esc(r.date) + '</td>' +
          '<td>' + esc(r.data_date || r.date) + '</td>' +
          '<td>' + esc(r.spec) + '</td>' +
          '<td>' + esc(r.category) + '</td>' +
          '<td>' + esc(r.market) + '</td>' +
          '<td>' + esc(r.source) + '</td>' +
          '<td>' + originBadge(r) + '</td>' +
          '<td class="num">' + (r.price_low !== null && r.price_low !== undefined ? fmt(r.price_low) : '—') + '</td>' +
          '<td class="num">' + (r.price_high !== null && r.price_high !== undefined ? fmt(r.price_high) : '—') + '</td>' +
          '<td class="num"><b>' + fmt(avgOf(r)) + '</b></td>' +
          '<td class="num ' + cls + '">' + fmtSigned(r.change) + '</td>' +
          '<td>' + esc(r.unit || '—') + '</td>' +
          '<td>' + statusBadge(r.status) + '</td>' +
          '<td>' + sourceLink(r.source_url) + '</td>' +
          '<td><button class="btn sm" data-detail="' + esc(r._uid) + '">详情</button></td>' +
          '</tr>';
      }).join('');
      var cards = pageRows.map(function (r) {
        var cls = changeClass(r.change);
        return '<article class="rec-card">' +
          '<div class="rc-top"><span class="rc-date">' + esc(r.date) + ' · 数据日期 ' + esc(r.data_date || r.date) + '</span>' + statusBadge(r.status) + '</div>' +
          '<div class="rc-title">' + esc(r.spec) + ' <span class="badge" style="background:#eef2f7;color:#334155;font-weight:500">' + esc(r.category) + '</span> ' + originBadge(r) + '</div>' +
          '<div class="rc-row"><span class="rc-price">' + fmt(avgOf(r)) + ' <span style="font-size:12px;font-weight:500;color:#475569">' + esc(r.unit || '') + '</span></span><span class="rc-chg ' + cls + '">' + fmtSigned(r.change) + '</span></div>' +
          '<div class="rc-foot"><span>' + esc(r.source) + ' · ' + esc(r.market) + '</span><button class="btn sm" data-detail="' + esc(r._uid) + '">详情</button></div>' +
          '</article>';
      }).join('');
      wrap.innerHTML = '<div class="table-wrap desktop-only"><table><thead><tr>' +
        '<th>日期</th><th>数据日期</th><th>品种</th><th>类别</th><th>市场</th><th>来源</th><th>类型</th>' +
        '<th class="num">最低</th><th class="num">最高</th><th class="num">均价</th><th class="num">涨跌</th><th>单位</th><th>状态</th><th>来源链接</th><th>操作</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
        '<div class="record-cards mobile-only">' + cards + '</div>';
    }
    renderPager($('historyPager'), state.history.page, pages, list.length, function (p) { state.history.page = p; renderHistory(); });
    attachDetailButtons(wrap, pageRows);
    window._historyFiltered = list;
  }
  function initHistoryEvents() {
    function bindFilter(id, key) {
      $(id).addEventListener('change', function () {
        state.history[key] = this.value;
        state.history.page = 1;
        renderHistory();
      });
    }
    bindFilter('hStart', 'start'); bindFilter('hEnd', 'end');
    bindFilter('hSpec', 'spec'); bindFilter('hCategory', 'category');
    bindFilter('hMarket', 'market'); bindFilter('hSource', 'source');
    bindFilter('hOrigin', 'origin'); bindFilter('hSort', 'sort');
    $('btnHistReset').onclick = function () {
      state.history.start = ''; state.history.end = ''; state.history.spec = ALL; state.history.category = ALL;
      state.history.market = ALL; state.history.source = ALL; state.history.origin = ALL; state.history.sort = 'date_desc';
      state.history.page = 1;
      $('hStart').value = ''; $('hEnd').value = '';
      renderHistory();
      toast('已重置筛选');
    };
    $('btnHistCsv').onclick = function () {
      var rows = window._historyFiltered || filteredHistory();
      AlExport.exportCsv(rows, '铝价_当前筛选_' + todayStr() + '.csv');
      toast('已导出当前筛选 CSV（' + rows.length + ' 条，UTF-8 BOM）');
    };
    $('btnHistXlsx').onclick = function () {
      var rows = window._historyFiltered || filteredHistory();
      var ok = AlExport.exportXlsx(rows, '铝价_当前筛选_' + todayStr() + '.xlsx', { asserted: false, scope: '当前筛选明细（' + rows.length + ' 条）', exported_at: nowIso() });
      if (ok) toast('已导出当前筛选 Excel（' + rows.length + ' 条）');
    };
    $('btnAllCsv').onclick = function () {
      var rows = state.all.slice().sort(recordSortRecent);
      AlExport.exportCsv(rows, '铝价_全部历史_' + todayStr() + '.csv');
      toast('已导出全部历史 CSV（' + rows.length + ' 条）');
    };
    $('btnAllXlsx').onclick = function () {
      var rows = state.all.slice().sort(recordSortRecent);
      var ok = AlExport.exportXlsx(rows, '铝价_全部历史_' + todayStr() + '.xlsx', { scope: '全部历史明细（自动抓取 + 人工补录，共 ' + rows.length + ' 条）', exported_at: nowIso() });
      if (ok) toast('已导出全部历史 Excel（' + rows.length + ' 条）');
    };
    $('btnBackup').onclick = function () {
      var backup = {
        version: 2,
        exported_at: nowIso(),
        note: '完整备份：al_price 为自动抓取全部记录，manual_prices 为人工补录全部记录（仓库底稿 + 本浏览器合并）。恢复时自动记录写入本浏览器备份层，人工记录写入本浏览器；跨设备长期保存请把对应文件提交回仓库 data/ 目录。',
        al_price: state.auto.map(function (r) { var o = Object.assign({}, r); delete o._key; delete o._uid; return o; }),
        manual_prices: state.manual.map(stripInternal)
      };
      AlExport.downloadJson(backup, '铝价完整备份_' + todayStr() + '.json');
      toast('已导出完整备份 JSON（自动 ' + backup.al_price.length + ' 条 + 人工 ' + backup.manual_prices.length + ' 条）', 4200);
    };
    $('btnRestore').onclick = function () { $('restoreFileInput').click(); };
    $('restoreFileInput').onchange = function () {
      var f = this.files && this.files[0];
      this.value = '';
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var data = JSON.parse(String(reader.result || ''));
          var autoArr = Array.isArray(data) ? [] : (data.al_price || data.auto || []);
          var manualArr = Array.isArray(data) ? data : (data.manual_prices || data.manual || []);
          if (Array.isArray(data) && data.length && data[0] && data[0].origin === 'manual') { manualArr = data; autoArr = []; }
          if (!Array.isArray(autoArr) || !Array.isArray(manualArr)) throw new Error('备份格式不正确：缺少 al_price / manual_prices 数组');
          if (!autoArr.length && !manualArr.length) throw new Error('备份文件中没有记录');
          var msg = '确认恢复备份？\n自动记录：' + autoArr.length + ' 条（存入本浏览器备份层并与仓库数据合并）\n人工记录：' + manualArr.length + ' 条（替换本浏览器人工记录）';
          if (!window.confirm(msg)) return;
          if (autoArr.length) {
            state.autoBackup = autoArr.map(normalizeAuto);
            persistAutoBackup();
          }
          // 人工记录：全部作为本浏览器本地记录恢复（与仓库底稿相同内容会自动去重）
          state.manualLocal = manualArr.filter(function (x) { return x && typeof x === 'object'; }).map(function (r) {
            var o = normalizeManual(r, true);
            o._id = 'm_' + hashStr(contentKeyOf(o) + '|' + Math.random().toString(36).slice(2, 6));
            o._local = true;
            o._deleted = false; o._overrideOf = null;
            return o;
          });
          persistLocalManual();
          recomputeDerived();
          renderAfterDataChange();
          toast('恢复完成：自动 ' + state.auto.length + ' 条，人工 ' + state.manual.length + ' 条（本浏览器）', 4500);
        } catch (err) {
          toast('恢复失败：' + err.message, 4500);
        }
      };
      reader.readAsText(f, 'utf-8');
    };
  }

  /* ---------------- 历史数据补抓（历史数据标签内的数据管理入口） ---------------- */
  var BACKFILL_KEY = 'al_backfill_state_v1';
  function addDaysLocal(base, delta) {
    var d = new Date(base + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function backfillActionsUrl() {
    var u = (state.refreshCfg && state.refreshCfg.actions_url) || '';
    return u ? u.replace(/fetch-price\.yml/g, 'backfill-history.yml') : 'https://github.com/P-AAA/al-price-tracker/actions/workflows/backfill-history.yml';
  }
  function loadBackfillState() {
    try {
      var raw = localStorage.getItem(BACKFILL_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved) return;
      state.backfill = Object.assign({}, state.backfill, saved);
    } catch (e) {}
  }
  function saveBackfillState() {
    try {
      var b = state.backfill || {};
      localStorage.setItem(BACKFILL_KEY, JSON.stringify({
        state: b.state, run_id: b.run_id || null, run_url: b.run_url || '', started_at: b.started_at || '',
        message: b.message || '', dry_run: !!b.dry_run, error: b.error || '', completed_at: b.completed_at || '',
        start_date: b.start_date || '', end_date: b.end_date || '', sources: b.sources || []
      }));
    } catch (e) {}
  }
  function selectedBackfillSources() {
    var arr = [];
    ['bfSourceShfe', 'bfSourceCcmn', 'bfSourceMetalcharts'].forEach(function (id) {
      var el = $(id);
      if (el && el.checked) arr.push(el.value);
    });
    return arr;
  }
  function setBackfillDefaults() {
    var end = state.backfill.end_date || todayStr();
    var start = state.backfill.start_date || addDaysLocal(end, -29);
    if ($('bfStart')) $('bfStart').value = start;
    if ($('bfEnd')) $('bfEnd').value = end;
    if (state.backfill.sources && state.backfill.sources.length) {
      ['bfSourceShfe', 'bfSourceCcmn', 'bfSourceMetalcharts'].forEach(function (id) {
        var el = $(id); if (el) el.checked = state.backfill.sources.indexOf(el.value) >= 0;
      });
    }
  }
  function bfStatusLabel(st) {
    return ({ success: '成功', duplicate: '重复跳过', no_data: '无数据', failed: '失败', non_trading: '非交易日', unsupported: '不支持历史补抓', limited: '受限（需 API Key）' })[st] || st || '—';
  }
  function renderBackfillReport() {
    var rep = (state.backfill && state.backfill.report) || state.backfillReport;
    var host = $('bfReport');
    if (!host) return;
    if (!rep) {
      host.innerHTML = '<div class="empty-box" style="margin-top:12px">暂无补抓报告。可先点击“预检（dry-run）”查看计划，再点击“开始补抓”。</div>';
      return;
    }
    var sum = rep.summary || {};
    var html = '<div class="bf-subhead">最近一次补抓报告' + (rep.dry_run ? '（预演 dry-run，未写入数据）' : '') + '</div>';
    html += '<div class="hint">范围：' + esc(rep.range && rep.range.start) + ' ~ ' + esc(rep.range && rep.range.end) + ' · 生成时间：' + esc(fmtDateTime(rep.generated_at)) + '</div>';
    html += '<div class="bf-stats">' +
      '<span>成功新增 <b>' + Number(sum.appended || 0) + '</b></span>' +
      '<span>成功日 <b>' + Number(sum.success_days || 0) + '</b></span>' +
      '<span>重复跳过 <b>' + Number(sum.duplicates || 0) + '</b></span>' +
      '<span>无数据日 <b>' + Number(sum.no_data_days || 0) + '</b></span>' +
      '<span>失败日 <b>' + Number(sum.failed_days || 0) + '</b></span>' +
      '<span>非交易日跳过 <b>' + Number(sum.non_trading_days || 0) + '</b></span>' +
      '<span>异常 <b>' + Number(sum.invalid || 0) + '</b></span>' +
      '<span>记录数 <b>' + Number((rep.before && rep.before.auto_count) || 0) + ' → ' + Number((rep.after && rep.after.auto_count) || 0) + '</b></span>' +
      '</div>';
    if (rep.integrity) {
      html += '<div class="hint" style="margin-top:6px">完整性：人工文件未改动 <b>' + (rep.integrity.manual_unchanged ? '是' : '否') + '</b>；已有有效记录保留 <b>' + (rep.integrity.existing_valid_preserved ? '是' : '否') + '</b>（' + Number(rep.integrity.existing_valid_preserved_count || 0) + ' 条）；覆盖有效记录 <b>' + Number(rep.integrity.overwritten_valid_count || 0) + '</b> 条' +
        (rep.backup_path ? '；已备份原数据文件' : (rep.dry_run ? '；预演未写入' : '')) + '</div>';
    }
    html += '<div class="bf-subhead">各来源结果</div>';
    html += (rep.sources || []).map(function (s) {
      if (s.capability === 'supported') {
        return '<div class="bf-day"><div class="d-head"><span>' + esc(s.name) + '</span><span class="bf-badge ' + (s.failed ? 'failed' : 'success') + '">' + (s.failed ? '部分失败' : '已完成') + '</span></div>' +
          '<div class="d-body">成功 ' + Number(s.success || 0) + ' 天 · 重复 ' + Number(s.duplicates || 0) + ' · 无数据 ' + Number(s.no_data || 0) + ' · 失败 ' + Number(s.failed || 0) + ' · 非交易日 ' + Number(s.non_trading || 0) + '</div></div>';
      }
      return '<div class="bf-day"><div class="d-head"><span>' + esc(s.name) + '</span><span class="bf-badge ' + esc(s.status || 'limited') + '">' + esc(bfStatusLabel(s.status)) + '</span></div><div class="d-body">' + esc(s.reason || '') + '</div></div>';
    }).join('');
    var results = rep.results || [];
    if (results.length) {
      html += '<div class="bf-subhead">每日抓取结果（' + results.length + ' 条' + (results.length > 60 ? '，页面仅展示前 60 条，完整结果请导出' : '') + '）</div><div class="bf-days">';
      html += results.slice(0, 60).map(function (r) {
        var body = [];
        if (r.price !== null && r.price !== undefined) body.push('价格 ' + fmt(r.price) + ' ' + (r.unit || ''));
        if (r.contract) body.push('合约 ' + r.contract);
        if (r.volume !== null && r.volume !== undefined) body.push('成交量 ' + fmt(r.volume));
        if (r.open_interest !== null && r.open_interest !== undefined) body.push('持仓量 ' + fmt(r.open_interest));
        if (r.note) body.push(r.note);
        return '<div class="bf-day"><div class="d-head"><span>' + esc(r.date || '来源说明') + '</span><span class="bf-badge ' + esc(r.status || '') + '">' + esc(bfStatusLabel(r.status)) + '</span></div>' +
          '<div class="d-body">' + esc(r.source || '') + (body.length ? '<br>' + esc(body.join(' · ')) : '') + '</div></div>';
      }).join('') + '</div>';
    }
    host.innerHTML = html;
  }
  function renderBackfillPanel() {
    var b = state.backfill || {};
    var busy = b.state === 'queued' || b.state === 'running';
    var endpoint = state.refreshCfg && state.refreshCfg.endpoint;
    var hint = $('bfConfigHint');
    if (hint) {
      if (endpoint) hint.textContent = '将调用后端代理触发 GitHub Actions 补抓工作流，与每日抓取共用并发锁。';
      else hint.innerHTML = '尚未配置刷新代理，请按 README 部署后使用；也可前往 <a href="' + esc(backfillActionsUrl()) + '" target="_blank" rel="noopener noreferrer">GitHub Actions</a> 手动运行 backfill-history.yml。';
    }
    var btnDry = $('btnBfDryRun'), btnStart = $('btnBfStart');
    if (btnDry) btnDry.disabled = busy;
    if (btnStart) btnStart.disabled = busy;
    if (btnDry) btnDry.textContent = busy && b.dry_run ? '预检中…' : '预检（dry-run）';
    if (btnStart) btnStart.textContent = busy && !b.dry_run ? '补抓中…' : '开始补抓';
    var panel = $('bfStatus');
    if (!panel) return;
    if (!b.state || b.state === 'idle') { panel.hidden = true; panel.innerHTML = ''; renderBackfillReport(); return; }
    panel.hidden = false;
    var title = '', desc = '';
    if (b.state === 'queued') { title = b.dry_run ? '补抓预检排队中…' : '补抓任务排队中…'; desc = '已提交到 GitHub Actions，等待运行器接单；切换标签不会丢失任务状态。'; }
    else if (b.state === 'running') { title = b.dry_run ? '正在执行补抓预检…' : '正在补抓历史数据…'; desc = '后台按日期逐日抓取，完成后会自动重新读取数据与补抓报告。'; }
    else if (b.state === 'success') { title = b.dry_run ? '补抓预检完成' : '历史补抓完成'; desc = (b.message || '') + (b.completed_at ? ' 完成时间：' + fmtDateTime(b.completed_at) : ''); }
    else if (b.state === 'failed') { title = '历史补抓任务失败'; desc = (b.error || b.message || '工作流运行失败') + '；原有历史数据保持不变。'; }
    else if (b.state === 'error') { title = '触发历史补抓失败'; desc = b.message || '后端代理请求失败，未启动补抓任务。'; }
    else if (b.state === 'unconfigured') { title = '历史补抓未启用'; desc = b.message || '尚未配置刷新代理后端。'; }
    var extra = '';
    if (b.run_url) extra += ' <a class="btn sm" href="' + esc(b.run_url) + '" target="_blank" rel="noopener noreferrer">查看运行</a>';
    extra += ' <button class="btn sm ghost" type="button" id="bfDismiss">收起</button>';
    panel.innerHTML = '<strong>' + esc(title) + '</strong>' + extra + '<div>' + esc(desc) + '</div>';
    var dis = $('bfDismiss');
    if (dis) dis.onclick = function () { state.backfill.state = 'idle'; saveBackfillState(); renderBackfillPanel(); };
    renderBackfillReport();
  }
  function stopBackfillPolling() {
    if (state.backfillPollTimer) { clearTimeout(state.backfillPollTimer); state.backfillPollTimer = null; }
  }
  function scheduleBackfillPoll() {
    stopBackfillPolling();
    state.backfillPollTimer = setTimeout(pollBackfill, 3000);
  }
  function setBackfillError(message) {
    stopBackfillPolling();
    state.backfill.state = 'error';
    state.backfill.message = message;
    saveBackfillState();
    renderBackfillPanel();
  }
  function triggerBackfill(dryRun) {
    var b = state.backfill || {};
    if (b.state === 'queued' || b.state === 'running') return;
    var start = $('bfStart') ? $('bfStart').value : '';
    var end = $('bfEnd') ? $('bfEnd').value : '';
    var sources = selectedBackfillSources();
    if (!start || !end) { toast('请填写开始日期与结束日期', 3600); return; }
    if (start > end) { toast('开始日期不能晚于结束日期', 3600); return; }
    if (!sources.length) { toast('请至少选择一个数据来源', 3600); return; }
    var endpoint = state.refreshCfg && state.refreshCfg.endpoint;
    state.backfill = {
      state: 'idle', run_id: null, run_url: '', started_at: nowIso(), message: '', dry_run: !!dryRun, error: '',
      start_date: start, end_date: end, sources: sources, report: state.backfill && state.backfill.report ? state.backfill.report : null
    };
    if (!endpoint) {
      state.backfill.state = 'unconfigured';
      state.backfill.message = '尚未配置刷新代理后端（config/refresh.json 的 endpoint 为空），无法从页面触发 GitHub Actions 补抓。可先在 GitHub Actions 手动运行 backfill-history.yml。';
      saveBackfillState();
      renderBackfillPanel();
      toast('尚未配置刷新代理，未启动历史补抓', 4200);
      return;
    }
    stopBackfillPolling();
    state._bfPrevReportAt = (state.backfillReport && state.backfillReport.generated_at) || '';
    state.backfill.state = 'queued';
    state.backfill.message = dryRun ? '正在提交补抓预检…' : '正在提交历史补抓任务…';
    saveBackfillState();
    renderBackfillPanel();
    fetch(endpoint + '/backfill', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_date: start, end_date: end, sources: sources.join(','), dry_run: !!dryRun })
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (data) { return { status: resp.status, data: data }; });
    }).then(function (res) {
      var data = res.data || {};
      if (res.status === 409 || res.status === 429) {
        var run = data.run || {};
        state.backfill.run_id = run.id || data.run_id || null;
        state.backfill.run_url = run.html_url || data.run_url || '';
        state.backfill.state = (run.status === 'in_progress') ? 'running' : 'queued';
        state.backfill.message = data.message || '已有任务正在运行，已接入当前任务状态。';
        saveBackfillState(); renderBackfillPanel(); scheduleBackfillPoll();
        return;
      }
      if (res.status >= 400 || data.ok === false) {
        setBackfillError(data.message || ('后端返回 HTTP ' + res.status));
        return;
      }
      var runObj = data.run || {};
      state.backfill.run_id = runObj.id || data.run_id || null;
      state.backfill.run_url = runObj.html_url || data.run_url || '';
      state.backfill.state = runObj.status === 'in_progress' ? 'running' : 'queued';
      state.backfill.message = data.message || '任务已提交，等待 GitHub Actions 接单…';
      state.backfill.started_at = data.dispatched_at || state.backfill.started_at;
      saveBackfillState(); renderBackfillPanel(); scheduleBackfillPoll();
    }).catch(function (err) {
      setBackfillError('无法连接刷新代理：' + err.message + '（请检查 config/refresh.json 的 endpoint 与网络）');
    });
  }
  function pollBackfill() {
    var b = state.backfill || {};
    if (b.state !== 'queued' && b.state !== 'running') return;
    var endpoint = state.refreshCfg && state.refreshCfg.endpoint;
    if (!endpoint) { setBackfillError('刷新代理地址缺失'); return; }
    var url = endpoint + '/status?workflow=backfill';
    if (b.run_id) url += '&run_id=' + encodeURIComponent(b.run_id);
    fetch(url, { cache: 'no-store' }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (data) { return { status: resp.status, data: data }; });
    }).then(function (res) {
      var data = res.data || {};
      if (res.status >= 400 || data.ok === false) {
        if (res.status === 404 || res.status === 403 || res.status === 401) { setBackfillError(data.message || ('查询任务状态失败 HTTP ' + res.status)); return; }
        scheduleBackfillPoll(); return;
      }
      var run = data.run || data;
      if (!run || !run.id) { scheduleBackfillPoll(); return; }
      b.run_id = run.id; b.run_url = run.html_url || b.run_url;
      if (run.status === 'in_progress') b.state = 'running';
      else if (run.status === 'queued' || run.status === 'waiting' || run.status === 'requested' || run.status === 'pending') b.state = 'queued';
      else if (run.status === 'completed') {
        var ok = (run.conclusion || '') === 'success';
        b.completed_at = run.updated_at || nowIso();
        b.state = ok ? 'success' : 'failed';
        b.error = ok ? '' : ('工作流结论：' + (run.conclusion || '失败'));
        b.message = ok ? (b.dry_run ? '预检已完成，未写入数据。' : '已重新读取补抓后的数据与报告。') : '';
        saveBackfillState(); renderBackfillPanel();
        var prev = state._bfPrevReportAt || '';
        var attempts = 0;
        function fetchFresh() {
          attempts++;
          return reloadDataOnly().then(function () {
            var rep = state.backfillReport;
            var changed = rep && rep.generated_at && rep.generated_at !== prev;
            if (ok && !changed && attempts < 8) {
              return new Promise(function (resolve) { setTimeout(resolve, 1800); }).then(fetchFresh);
            }
            b.report = rep || b.report;
            return true;
          });
        }
        fetchFresh().then(function () {
          saveBackfillState(); renderBackfillPanel(); renderAll();
          if (ok) toast(b.dry_run ? '补抓预检完成' : '历史补抓完成，数据已更新', 3800);
          else toast('历史补抓任务失败，原有数据保持不变', 4200);
        }).catch(function () {
          saveBackfillState(); renderBackfillPanel();
          toast('补抓已结束，但重新读取数据失败，请刷新页面', 4200);
        });
        return;
      }
      saveBackfillState(); renderBackfillPanel(); scheduleBackfillPoll();
    }).catch(function () { scheduleBackfillPoll(); });
  }
  function backfillReportRows(rep) {
    return (rep && rep.results ? rep.results : []).map(function (r) {
      return {
        date: r.date || '', time: '', data_date: r.date || '', spec: r.spec || '', category: r.category || '', market: r.market || '',
        source: r.source || '', origin: 'auto', source_url: r.source_url || '', contract: r.contract || null,
        price: r.price, price_low: null, price_high: null, price_avg: r.price_avg !== undefined ? r.price_avg : r.price,
        change: r.change, unit: r.unit || '', currency: r.unit === 'USD/吨' ? 'USD' : 'CNY',
        fetched_at: rep.generated_at || '', status: r.status || '', note: r.note || '',
        volume: r.volume, open_interest: r.open_interest
      };
    });
  }
  function exportBackfill(format) {
    var rep = (state.backfill && state.backfill.report) || state.backfillReport;
    if (!rep) { toast('暂无历史补抓结果可导出', 3200); return; }
    var rows = backfillReportRows(rep);
    if (!rows.length) { toast('补抓报告中暂无每日结果可导出', 3200); return; }
    var base = '历史补抓结果_' + ((rep.range && rep.range.start) || '') + '_' + ((rep.range && rep.range.end) || '') + '_' + todayStr();
    if (format === 'csv') {
      AlExport.exportCsv(rows, base + '.csv');
      toast('已导出历史补抓结果 CSV（' + rows.length + ' 条）', 3600);
    } else {
      var ok = AlExport.exportXlsx(rows, base + '.xlsx', { scope: '历史补抓结果（' + rows.length + ' 条，范围 ' + ((rep.range && rep.range.start) || '') + ' ~ ' + ((rep.range && rep.range.end) || '') + '）', exported_at: nowIso() });
      if (ok) toast('已导出历史补抓结果 Excel（' + rows.length + ' 条）', 3600);
    }
  }
  function initBackfill() {
    loadBackfillState();
    setBackfillDefaults();
    ['bfStart', 'bfEnd'].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.addEventListener('change', function () { state.backfill[id === 'bfStart' ? 'start_date' : 'end_date'] = this.value; saveBackfillState(); });
    });
    ['bfSourceShfe', 'bfSourceCcmn', 'bfSourceMetalcharts'].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.addEventListener('change', function () { state.backfill.sources = selectedBackfillSources(); saveBackfillState(); });
    });
    if ($('btnBfDryRun')) $('btnBfDryRun').onclick = function () { triggerBackfill(true); };
    if ($('btnBfStart')) $('btnBfStart').onclick = function () { triggerBackfill(false); };
    if ($('btnBfExportCsv')) $('btnBfExportCsv').onclick = function () { exportBackfill('csv'); };
    if ($('btnBfExportXlsx')) $('btnBfExportXlsx').onclick = function () { exportBackfill('xlsx'); };
    renderBackfillPanel();
    var b = state.backfill || {};
    if ((b.state === 'queued' || b.state === 'running') && state.refreshCfg && state.refreshCfg.endpoint) scheduleBackfillPoll();
  }

  /* ---------------- 导出统一入口 ---------------- */
  function exportAllCsv() {
    var rows = state.all.slice().sort(recordSortRecent);
    AlExport.exportCsv(rows, '铝价_全部历史_' + todayStr() + '.csv');
    toast('已导出全部历史 CSV（' + rows.length + ' 条）');
  }
  function exportAllXlsx() {
    var rows = state.all.slice().sort(recordSortRecent);
    var ok = AlExport.exportXlsx(rows, '铝价_全部历史_' + todayStr() + '.xlsx', { scope: '全部历史明细（自动抓取 + 人工补录，共 ' + rows.length + ' 条）', exported_at: nowIso() });
    if (ok) toast('已导出全部历史 Excel（' + rows.length + ' 条）');
  }
  function exportTrendPng() {
    var series = currentTrendSeries();
    if (!series.datasets.length) { toast('当前趋势图没有可导出的数据'); return; }
    if (AlCharts.exportTrendPng(series, '铝价趋势_' + trendScopeLabel().replace(/[：:\s\/]+/g, '_') + '_' + (series.maxDate || todayStr()) + '.png')) toast('已导出趋势图 PNG（含标题、图例、日期范围与单位）');
  }
  function exportDashboardPng() {
    var items = latestKpis();
    var series = currentTrendSeries();
    var recent = (window._recentRecords || tagRecordUids(state.all.slice().sort(recordSortRecent).slice(0, 10)));
    var latest = latestUpdateTime();
    var payload = {
      generatedAt: fmtDateTime(nowIso()),
      dateStamp: todayStr(),
      scopeText: '自动记录 ' + state.auto.length + ' 条 · 人工记录 ' + state.manual.length + ' 条，历史永久保留',
      rangeText: '数据更新：' + (latest ? fmtDateTime(latest) : '—'),
      specLabel: trendScopeLabel() + '（多来源同图）',
      trendRangeText: series.minDate && series.maxDate ? (series.minDate + ' ~ ' + series.maxDate + ' · 单位：' + ((series.units && series.units.length ? series.units.join(' / ') : series.unit) || '—')) : '暂无数据',
      trendSeries: series,
      kpis: items.map(function (k) {
        var chg = k.change;
        var dir = chg === null ? '' : chg > 0 ? 'up' : chg < 0 ? 'down' : 'flat';
        var chgText = chg === null ? '—' : (fmtSigned(chg) + (k.pct !== null && isFinite(k.pct) ? ' (' + (k.pct > 0 ? '+' : '') + k.pct.toFixed(2) + '%)' : ''));
        return {
          name: k.name, tag: k.manual ? '人工补录' : (k.rec ? (k.rec.category + ' · ' + k.rec.market) : '暂无记录'),
          manual: k.manual, value: k.value, unit: k.unit, changeText: chgText, changeDir: dir,
          footText: k.rec ? ('数据日期 ' + (k.rec.data_date || k.rec.date) + ' · ' + (STATUS_TEXT[k.status] || k.status)) : '暂无数据'
        };
      }),
      recent: recent.map(function (r) {
        var chg = r.change; var dir = changeClass(chg);
        return {
          date: r.date, spec: r.spec + ' / ' + r.category,
          source: r.source + (r.origin === 'manual' ? '（人工）' : ''),
          market: r.market, price: fmt(avgOf(r)), change: fmtSigned(chg), changeDir: dir,
          status: (STATUS_TEXT[r.status] || r.status)
        };
      })
    };
    if (AlCharts.exportDashboardPng(payload)) toast('正在生成看板图片（标准导出布局，不受当前屏幕宽度影响）', 3800);
  }
  function initExportMenus() {
    var btn = $('btnExportMenu'), menu = $('exportMenu');
    btn.onclick = function (e) {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      btn.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
    };
    menu.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-menu-act]') : null;
      if (!b) return;
      menu.hidden = true; btn.setAttribute('aria-expanded', 'false');
      var act = b.getAttribute('data-menu-act');
      if (act === 'dashPng') exportDashboardPng();
      else if (act === 'trendPng') exportTrendPng();
      else if (act === 'allCsv') exportAllCsv();
      else if (act === 'allXlsx') exportAllXlsx();
    });
    document.addEventListener('click', function (e) {
      if (!menu.hidden && !$('exportMenu').contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
        menu.hidden = true; btn.setAttribute('aria-expanded', 'false');
      }
    });
    $('btnTrendPng').onclick = exportTrendPng;
    $('btnGoHistory').onclick = function () { switchTab('history'); };
  }

  /* ---------------- 立即刷新（通过后端代理触发 workflow_dispatch） ---------------- */
  function loadRefreshState() {
    try {
      var raw = localStorage.getItem(REFRESH_KEY);
      if (raw) {
        var s = JSON.parse(raw);
        if (s && s.state) {
          state.refresh = s;
          if (s.state === 'success' || s.state === 'failed') s.dismissed = true; // 上次结果默认收起，避免占用首页
        }
      }
    } catch (e) {}
  }
  function saveRefreshState() {
    try {
      var s = state.refresh;
      localStorage.setItem(REFRESH_KEY, JSON.stringify({
        state: s.state, run_id: s.run_id || null, run_url: s.run_url || '', started_at: s.started_at || '',
        completed_at: s.completed_at || '', message: s.message || '', summary: s.summary || null,
        sources: s.sources || null, trigger: s.trigger || '', dismissed: !!s.dismissed, error: s.error || ''
      }));
    } catch (e) {}
  }
  function sourceStatusFromLastRun() {
    var list = [];
    var cfgSources = autoSources();
    var lr = state.lastRun;
    if (lr && state.refresh && state.refresh.run_id && String(lr.run_id || '') !== String(state.refresh.run_id)) {
      lr = null; // 摘要属于更早的运行，不用于本次来源状态
    }
    var map = {};
    if (lr && Array.isArray(lr.sources)) {
      lr.sources.forEach(function (s) {
        map[s.source_id || s.source] = s;
        map[s.source] = s;
      });
    }
    var used = {};
    cfgSources.forEach(function (cfg) {
      var hit = map[cfg.id] || map[cfg.name] || map[cfg.short_name] || null;
      if (hit) used[hit.source] = 1;
      list.push({ name: cfg.name || cfg.short_name, status: hit ? hit.status : null, note: hit ? hit.note : '本次未返回结果' });
    });
    if (lr && Array.isArray(lr.sources)) {
      lr.sources.forEach(function (s) {
        if (!used[s.source] && !list.some(function (x) { return x.name === s.source; })) {
          list.push({ name: s.source, status: s.status, note: s.note || '' });
        }
      });
    }
    return list;
  }
  function refreshSourceChipsHtml() {
    var st = state.refresh.state;
    var lr = state.lastRun;
    var list;
    if (st === 'queued' || st === 'running') {
      list = autoSources().map(function (cfg) { return { name: cfg.name || cfg.short_name, status: null, note: '' }; });
    } else if ((st === 'success' || st === 'failed') && lr) {
      list = sourceStatusFromLastRun();
    } else {
      list = [];
    }
    if (!list.length) return '';
    return list.map(function (s) {
      var cls = 'idle', text = '未触发';
      var note = '';
      if (s.status === 'ok') { cls = 'ok'; text = '成功'; }
      else if (s.status === 'suspect') { cls = 'suspect'; text = '成功 · 存疑'; }
      else if (s.status === 'stale') { cls = 'stale'; text = '失败 · 沿用旧值'; }
      else if (s.status === 'failed') { cls = 'failed'; text = '失败'; }
      if (s.note && (s.status === 'failed' || s.status === 'stale')) note = ' title="' + esc(s.note) + '"';
      return '<span class="src-chip ' + cls + '"' + note + '><b>' + esc(s.name) + '</b><span class="st">' + esc(text) + '</span></span>';
    }).join('');
  }
  function renderRefreshPanel() {
    var r = state.refresh || {};
    var panel = $('refreshPanel');
    if (!r.state || r.state === 'idle' || r.dismissed) { panel.hidden = true; }
    else panel.hidden = false;
    var dot = $('refreshDot');
    dot.className = 'dot ' + (r.state || '');
    var title = '', desc = '', link = $('refreshLink');
    if (r.state === 'queued') { title = '抓取任务排队中…'; desc = '已提交到 GitHub Actions，等待运行器接单。期间按钮已禁用，切换标签不会丢失任务状态。'; }
    else if (r.state === 'running') { title = '正在抓取数据…'; desc = '后台正在逐个请求启用的数据来源（SHFE 沪铝期货、CCMN 长江现货、MetalCharts 备援）；完成后会自动重新加载看板。'; }
    else if (r.state === 'success') { title = '刷新完成'; desc = '已重新加载最新数据。' + (r.completed_at ? ' 完成时间：' + fmtDateTime(r.completed_at) : ''); }
    else if (r.state === 'failed') { title = '抓取任务失败'; desc = (r.error || r.message || '工作流运行失败') + '；原有历史数据保持不变，未被覆盖。'; }
    else if (r.state === 'error') { title = '触发刷新失败'; desc = r.message || '后端代理请求失败，未启动抓取任务。'; }
    else if (r.state === 'unconfigured') { title = '立即刷新未启用'; desc = r.message || '尚未配置刷新代理后端。'; }
    else { title = '刷新状态'; desc = r.message || ''; }
    $('refreshTitle').textContent = title;
    $('refreshDesc').textContent = desc;
    if (r.run_url) { link.hidden = false; link.href = r.run_url; link.textContent = '查看运行'; }
    else if (state.refreshCfg && state.refreshCfg.actions_url && (r.state === 'unconfigured' || r.state === 'error')) {
      link.hidden = false; link.href = state.refreshCfg.actions_url; link.textContent = '打开 Actions';
    } else link.hidden = true;
    $('refreshSources').innerHTML = refreshSourceChipsHtml();
    var sumEl = $('refreshSummary');
    if ((r.state === 'success' || r.state === 'failed') && r.summary) {
      var s = r.summary;
      sumEl.innerHTML = '本次结果：新增记录 <b>' + Number(s.new_records || 0) + '</b> 条 · 重复记录（同日更新）<b>' + Number(s.duplicate_records || 0) +
        '</b> 条 · 失败来源 <b>' + Number(s.failed_sources || 0) + '</b> 个' +
        (s.stale_sources ? ' · 沿用旧值来源 <b>' + s.stale_sources + '</b> 个' : '') +
        ' · 历史总计 <b>' + Number(s.total_records || state.auto.length) + '</b> 条' +
        (r.trigger ? ' · 触发方式：' + esc(r.trigger) : '');
    } else if (r.state === 'queued' || r.state === 'running') {
      sumEl.textContent = '提示：同一时间只允许一个抓取任务运行；完成后会显示新增记录数、重复记录数与失败来源数。';
    } else if (r.state === 'unconfigured') {
      sumEl.textContent = '说明：GitHub Pages 是纯静态站点，不能直接执行后台抓取；需部署 server/ 刷新代理并配置 GITHUB_TOKEN（见 README“立即刷新”章节）。配置前可先用下方链接到 GitHub Actions 手动运行。';
    } else sumEl.textContent = '';
    var btn = $('btnRefresh');
    var busy = r.state === 'queued' || r.state === 'running';
    btn.disabled = busy;
    btn.setAttribute('aria-busy', busy ? 'true' : 'false');
    $('btnRefreshText').textContent = busy ? (r.state === 'queued' ? '排队中…' : '抓取中…') : '立即刷新';
    var oldSpin = btn.querySelector('.spin');
    if (busy && !oldSpin) {
      var sp = document.createElement('span'); sp.className = 'spin'; btn.insertBefore(sp, btn.firstChild);
      var svg = btn.querySelector('svg'); if (svg) svg.style.display = 'none';
    } else if (!busy) {
      if (oldSpin) oldSpin.remove();
      var svg2 = btn.querySelector('svg'); if (svg2) svg2.style.display = '';
    }
  }
  function stopPolling() {
    if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
  }
  function schedulePoll() {
    stopPolling();
    state.pollTimer = setTimeout(pollRefresh, 2500);
  }
  function setRefreshError(message) {
    stopPolling();
    state.refresh.state = 'error';
    state.refresh.message = message;
    saveRefreshState();
    renderRefreshPanel();
  }
  function triggerRefresh() {
    var r = state.refresh || {};
    if (r.state === 'queued' || r.state === 'running') return;
    var endpoint = state.refreshCfg && state.refreshCfg.endpoint;
    if (!endpoint) {
      state.refresh = {
        state: 'unconfigured', dismissed: false,
        message: '尚未配置刷新代理后端（config/refresh.json 的 endpoint 为空），无法真正触发抓取。请按 README 部署 server/ 刷新代理并填入代理地址。',
        summary: null, sources: null
      };
      saveRefreshState();
      renderRefreshPanel();
      toast('尚未配置刷新代理，未启动抓取任务', 4000);
      return;
    }
    stopPolling();
    var startedAt = nowIso();
    state.refresh = { state: 'queued', started_at: startedAt, message: '正在提交抓取任务…', dismissed: false, run_id: null, run_url: '', sources: null, summary: null, trigger: 'ui' };
    saveRefreshState();
    renderRefreshPanel();
    fetch(endpoint + '/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trigger: 'ui' })
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (data) { return { status: resp.status, data: data }; });
    }).then(function (res) {
      var data = res.data || {};
      if (res.status === 409 || res.status === 429) {
        var run = data.run || {};
        state.refresh.run_id = run.id || data.run_id || null;
        state.refresh.run_url = run.html_url || data.run_url || state.refreshCfg.actions_url;
        state.refresh.state = (run.status === 'in_progress') ? 'running' : 'queued';
        state.refresh.message = data.message || '已有抓取任务正在运行，已接入当前任务状态。';
        saveRefreshState(); renderRefreshPanel(); schedulePoll();
        return;
      }
      if (res.status >= 400 || data.ok === false) {
        setRefreshError(data.message || ('后端返回 HTTP ' + res.status));
        return;
      }
      var runObj = data.run || {};
      state.refresh.run_id = runObj.id || data.run_id || null;
      state.refresh.run_url = runObj.html_url || data.run_url || '';
      state.refresh.state = runObj.status === 'in_progress' ? 'running' : 'queued';
      state.refresh.message = data.message || '任务已提交，等待 GitHub Actions 接单…';
      state.refresh.started_at = data.dispatched_at || startedAt;
      saveRefreshState(); renderRefreshPanel(); schedulePoll();
    }).catch(function (err) {
      setRefreshError('无法连接刷新代理：' + err.message + '（请检查 config/refresh.json 的 endpoint 与网络）');
    });
  }
  function pollRefresh() {
    var r = state.refresh || {};
    if (r.state !== 'queued' && r.state !== 'running') return;
    var endpoint = state.refreshCfg && state.refreshCfg.endpoint;
    if (!endpoint) { setRefreshError('刷新代理地址缺失'); return; }
    var url = endpoint + '/status';
    var q = [];
    if (r.run_id) q.push('run_id=' + encodeURIComponent(r.run_id));
    if (r.started_at) q.push('since=' + encodeURIComponent(r.started_at));
    if (q.length) url += '?' + q.join('&');
    fetch(url, { cache: 'no-store' }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (data) { return { status: resp.status, data: data }; });
    }).then(function (res) {
      var data = res.data || {};
      if (res.status >= 400 || data.ok === false) {
        // 任务刚提交时可能还没出现在列表，继续轮询几次；403/404 等直接报错
        if (res.status === 404 || res.status === 403 || res.status === 401) { setRefreshError(data.message || ('查询任务状态失败 HTTP ' + res.status)); return; }
        schedulePoll(); return;
      }
      var run = data.run || data;
      if (!run || !run.id) { schedulePoll(); return; }
      state.refresh.run_id = run.id;
      state.refresh.run_url = run.html_url || state.refresh.run_url;
      if (run.status === 'in_progress') state.refresh.state = 'running';
      else if (run.status === 'queued' || run.status === 'waiting' || run.status === 'requested' || run.status === 'pending') state.refresh.state = 'queued';
      else if (run.status === 'completed') {
        var conclusion = run.conclusion || '';
        var ok = conclusion === 'success';
        state.refresh.completed_at = run.updated_at || nowIso();
        state.refresh.trigger = (data.last_run && data.last_run.trigger) || 'ui';
        saveRefreshState();
        renderRefreshPanel();
        // 完成后重新读取数据与运行摘要（Pages 部署可能有几秒延迟，最多重试 8 次）
        state.refresh.state = ok ? 'success' : 'failed';
        state.refresh.error = ok ? '' : ('工作流结论：' + (conclusion || '失败'));
        state.refresh.sources = null;
        var attempts = 0;
        function fetchFresh() {
          attempts++;
          return fetchRepoData().then(function (fresh) {
            var fr = fresh[2] || null;
            var match = ok && fr && fr.run_id && String(fr.run_id) === String(run.id);
            if (!match && ok && attempts < 8) {
              return new Promise(function (resolve) { setTimeout(resolve, 1500); }).then(fetchFresh);
            }
            var autoArr = Array.isArray(fresh[0]) ? fresh[0] : [];
            state.autoRepo = autoArr.map(normalizeAuto);
            var manualArr = Array.isArray(fresh[1]) ? fresh[1] : [];
            state.manualRepo = manualArr.map(function (x) { return normalizeManual(x, false); });
            state.lastRun = fr || state.lastRun;
            recomputeDerived();
            if (ok && fr && fr.run_id && String(fr.run_id) === String(run.id) && fr.summary) {
              state.refresh.summary = fr.summary;
              state.refresh.trigger = fr.trigger || 'ui';
            } else {
              state.refresh.summary = null;
            }
            return true;
          });
        }
        fetchFresh().then(function () {
          saveRefreshState();
          renderRefreshPanel();
          renderAll();
          if (ok) toast('抓取完成，看板已更新', 3600);
          else toast('抓取任务失败，历史数据保持不变', 4200);
        }).catch(function () {
          saveRefreshState(); renderRefreshPanel();
          toast('抓取已结束，但重新读取数据失败，请刷新页面', 4200);
        });
        return;
      }
      saveRefreshState(); renderRefreshPanel(); schedulePoll();
    }).catch(function () {
      // 网络抖动时继续重试，最多由用户切换/刷新页面停止
      schedulePoll();
    });
  }
  function initRefresh() {
    loadRefreshState();
    $('btnRefresh').onclick = triggerRefresh;
    $('refreshDismiss').onclick = function () {
      state.refresh.dismissed = true;
      saveRefreshState(); renderRefreshPanel();
    };
    renderRefreshPanel();
    var r = state.refresh || {};
    if ((r.state === 'queued' || r.state === 'running') && state.refreshCfg && state.refreshCfg.endpoint) {
      schedulePoll();
    }
    // 可选：探测后端健康状态，但不阻塞页面
    if (state.refreshCfg && state.refreshCfg.endpoint) {
      fetch(state.refreshCfg.endpoint + '/health', { cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () {});
    }
  }

  /* ---------------- 渲染总控 ---------------- */
  function renderAfterDataChange() {
    renderHeaderMeta();
    if (state.activeTab === 'dashboard') renderDashboard();
    else if (state.activeTab === 'manual') renderManual();
    else if (state.activeTab === 'history') renderHistory();
    renderHeaderMeta();
  }
  function renderAll() {
    if (!state.ready) return;
    applyManualPresetDefaults();
    renderHeaderMeta();
    renderRefreshPanel();
    renderDashboard();
    renderManual();
    renderHistory();
  }

  function boot() {
    initTabs();
    initDetailDialog();
    initTrendEvents();
    initManualEvents();
    initHistoryEvents();
    initExportMenus();
    loadAll().then(function () {
      initRefresh();
      initBackfill();
      renderAll();
    }).catch(function (e) {
      console.error(e);
      $('pageUpdated').textContent = '数据加载失败';
      $('kpiGrid').innerHTML = '<div class="empty-box" style="grid-column:1/-1">数据加载失败：' + esc(e.message) + '。请刷新页面重试。</div>';
      toast('初始化失败：' + e.message, 6000);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  // 供自动化测试与调试使用的只读/调试入口
  window.AlApp = {
    state: state,
    reload: reloadDataOnly,
    renderAll: renderAll,
    switchTab: switchTab,
    triggerRefresh: triggerRefresh,
    triggerBackfill: triggerBackfill,
    exportDashboardPng: exportDashboardPng,
    exportTrendPng: exportTrendPng,
    exportBackfill: exportBackfill
  };
})();
