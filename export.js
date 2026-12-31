/* export.js — CSV（UTF-8 BOM）/ Excel（SheetJS 多 sheet）/ JSON 下载（全局对象 AlExport） */
(function () {
  'use strict';

  function num(v) { var n = Number(v); return (v === null || v === undefined || v === '' || isNaN(n)) ? null : n; }
  function avgOf(r) { var a = num(r.price_avg); return a !== null ? a : num(r.price); }
  function nv(v) { return (v === null || v === undefined) ? '' : v; }

  function downloadBlob(filename, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function buildCsv(columns, rows) {
    var lines = [columns.map(function (c) { return csvCell(c.label); }).join(',')];
    rows.forEach(function (r) {
      lines.push(columns.map(function (c) { return csvCell(typeof c.get === 'function' ? c.get(r) : r[c.key]); }).join(','));
    });
    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }

  var AUTO_CSV_COLUMNS = [
    { key: 'date', label: 'date' }, { key: 'time', label: 'time' }, { key: 'data_date', label: 'data_date' },
    { key: 'spec', label: 'spec' }, { key: 'category', label: 'category' }, { key: 'market', label: 'market' },
    { key: 'source', label: 'source' }, { key: 'source_url', label: 'source_url' }, { key: 'contract', label: 'contract' },
    { key: 'price', label: 'price' }, { key: 'price_low', label: 'price_low' }, { key: 'price_high', label: 'price_high' },
    { key: 'price_avg', label: 'price_avg' }, { key: 'change', label: 'change' }, { key: 'unit', label: 'unit' },
    { key: 'currency', label: 'currency' }, { key: 'fetched_at', label: 'fetched_at' }, { key: 'status', label: 'status' },
    { key: 'note', label: 'note' }
  ];

  var MANUAL_CSV_COLUMNS = [
    { key: 'date', label: 'date' }, { key: 'time', label: 'time' }, { key: 'spec', label: 'spec' },
    { key: 'category', label: 'category' }, { key: 'market', label: 'market' }, { key: 'source', label: 'source' },
    { key: 'price_low', label: 'price_low' }, { key: 'price_high', label: 'price_high' }, { key: 'price_avg', label: 'price_avg' },
    { key: 'change', label: 'change' }, { key: 'unit', label: 'unit' }, { key: 'source_url', label: 'source_url' },
    { key: 'note', label: 'note' }, { key: 'entered_at', label: 'entered_at' }
  ];

  function autoRow(r) {
    return {
      date: nv(r.date), time: nv(r.time), data_date: nv(r.data_date), spec: nv(r.spec), category: nv(r.category),
      market: nv(r.market), source: nv(r.source), source_url: nv(r.source_url), contract: nv(r.contract),
      price: nv(r.price), price_low: nv(r.price_low), price_high: nv(r.price_high), price_avg: nv(r.price_avg),
      change: nv(r.change), unit: nv(r.unit), currency: nv(r.currency), fetched_at: nv(r.fetched_at),
      status: nv(r.status), note: nv(r.note)
    };
  }

  function exportAutoCsv(records, filename) {
    var csv = buildCsv(AUTO_CSV_COLUMNS, records.map(autoRow));
    downloadBlob(filename || 'al_price.csv', new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  }

  function exportManualCsv(records, filename) {
    var csv = buildCsv(MANUAL_CSV_COLUMNS, records);
    downloadBlob(filename || 'manual_prices.csv', new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  }

  function computeBasisSeries(records) {
    var valid = records.filter(function (r) { return r.status !== 'failed' && avgOf(r) !== null; });
    var spot = valid.filter(function (r) { return r.category === '现货' && r.spec === 'A00铝' && /长江/.test(r.market || ''); });
    if (!spot.length) spot = valid.filter(function (r) { return r.category === '现货' && /长江/.test(r.market || ''); });
    if (!spot.length) spot = valid.filter(function (r) { return r.category === '现货'; });
    var fut = valid.filter(function (r) { return r.category === '期货'; });
    var sBy = {}, fBy = {};
    spot.forEach(function (r) { if (!sBy[r.date]) sBy[r.date] = r; });
    fut.forEach(function (r) { if (!fBy[r.date]) fBy[r.date] = r; });
    var dates = Object.keys(sBy).filter(function (d) { return fBy[d]; }).sort();
    return dates.map(function (d) {
      return {
        date: d,
        spot_source: sBy[d].source, spot_market: sBy[d].market, spot_avg: avgOf(sBy[d]), spot_data_date: sBy[d].data_date || d,
        future_source: fBy[d].source, future_contract: fBy[d].contract || '', future_avg: avgOf(fBy[d]), future_data_date: fBy[d].data_date || d,
        basis: avgOf(sBy[d]) - avgOf(fBy[d])
      };
    });
  }

  function buildSummary(records) {
    var valid = records.filter(function (r) { return avgOf(r) !== null; });
    var groups = {};
    valid.forEach(function (r) {
      var k = r.source + '\u0001' + r.category + '\u0001' + r.market;
      if (!groups[k]) groups[k] = { source: r.source, category: r.category, market: r.market, rows: [] };
      groups[k].rows.push(r);
    });
    var list = Object.keys(groups).map(function (k) {
      var g = groups[k];
      g.rows.sort(function (a, b) { return String(a.date + '|' + (a.fetched_at || '')).localeCompare(String(b.date + '|' + (b.fetched_at || ''))); });
      var latest = g.rows[g.rows.length - 1];
      var sum = 0, cnt = 0, bad = 0;
      g.rows.forEach(function (r) { var a = avgOf(r); if (a !== null) { sum += a; cnt++; } if (r.status !== 'ok') bad++; });
      g.latest = latest;
      g.mean = cnt ? sum / cnt : null;
      g.bad = bad;
      g.count = g.rows.length;
      return g;
    });
    var catLatest = {};
    list.forEach(function (g) {
      var a = avgOf(g.latest);
      if (a === null) return;
      if (!catLatest[g.category]) catLatest[g.category] = [];
      catLatest[g.category].push(a);
    });
    var catMean = {};
    Object.keys(catLatest).forEach(function (c) {
      var arr = catLatest[c];
      catMean[c] = arr.reduce(function (x, y) { return x + y; }, 0) / arr.length;
    });
    var basis = computeBasisSeries(records);
    var latestBasis = basis.length ? basis[basis.length - 1].basis : null;
    list.sort(function (a, b) { return (a.category + '|' + a.source + '|' + a.market).localeCompare(b.category + '|' + b.source + '|' + b.market); });
    return list.map(function (g) {
      var lastAvg = avgOf(g.latest);
      return {
        '来源': g.source, '类别': g.category, '市场': g.market,
        '最新日期': g.latest.date, '最新数据日期': g.latest.data_date || g.latest.date,
        '最新价': lastAvg, '记录区间均价': g.mean === null ? null : Math.round(g.mean * 100) / 100,
        '最新涨跌': num(g.latest.change), '记录数': g.count, '异常记录数': g.bad,
        '同类最新均价比差': (lastAvg !== null && catMean[g.category] !== undefined) ? Math.round((lastAvg - catMean[g.category]) * 100) / 100 : null,
        '基差(长江A00铝现货−SHFE沪铝)': g.category === '现货' ? latestBasis : null,
        '最新状态': g.latest.status, '最新来源链接': g.latest.source_url || ''
      };
    });
  }

  var DETAIL_HEADERS = [
    ['日期', 'date'], ['时间', 'time'], ['数据日期', 'data_date'], ['品种', 'spec'], ['类别', 'category'],
    ['市场', 'market'], ['来源', 'source'], ['来源链接', 'source_url'], ['合约', 'contract'],
    ['价格', 'price'], ['最低价', 'price_low'], ['最高价', 'price_high'], ['均价', 'price_avg'], ['涨跌', 'change'],
    ['单位', 'unit'], ['币种', 'currency'], ['抓取时间', 'fetched_at'], ['状态', 'status'], ['备注', 'note']
  ];

  function exportAutoXlsx(records, filename) {
    if (typeof XLSX === 'undefined') { alert('SheetJS 未加载成功，无法导出 Excel，请检查网络后重试'); return false; }
    var detail = records.map(function (r) {
      var o = {};
      DETAIL_HEADERS.forEach(function (h) { o[h[0]] = nv(r[h[1]]); });
      return o;
    });
    var summary = buildSummary(records);
    var basis = computeBasisSeries(records).map(function (b) {
      return {
        '日期': b.date,
        '现货来源': b.spot_source, '现货市场': b.spot_market, '现货均价': b.spot_avg, '现货数据日期': b.spot_data_date,
        '期货来源': b.future_source, '期货合约': b.future_contract, '期货价格': b.future_avg, '期货数据日期': b.future_data_date,
        '基差(现货−期货)': b.basis
      };
    });
    var wb = XLSX.utils.book_new();
    var ws1 = XLSX.utils.json_to_sheet(detail, { header: DETAIL_HEADERS.map(function (h) { return h[0]; }) });
    ws1['!cols'] = [{ wch: 11 }, { wch: 8 }, { wch: 11 }, { wch: 10 }, { wch: 11 }, { wch: 12 }, { wch: 24 }, { wch: 44 }, { wch: 8 },
      { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 8 }, { wch: 8 }, { wch: 6 }, { wch: 24 }, { wch: 9 }, { wch: 40 }];
    XLSX.utils.book_append_sheet(wb, ws1, '明细');
    var sumHeaders = summary.length ? Object.keys(summary[0]) : ['来源', '类别', '市场', '最新日期', '最新价', '记录数', '异常记录数'];
    var ws2 = XLSX.utils.json_to_sheet(summary, { header: sumHeaders });
    ws2['!cols'] = sumHeaders.map(function (h) { return { wch: Math.max(10, Math.min(44, h.length * 2 + 4)) }; });
    XLSX.utils.book_append_sheet(wb, ws2, '汇总');
    var basisHeaders = basis.length ? Object.keys(basis[0]) : ['日期', '现货均价', '期货价格', '基差(现货−期货)'];
    var ws3 = XLSX.utils.json_to_sheet(basis, { header: basisHeaders });
    ws3['!cols'] = basisHeaders.map(function (h) { return { wch: Math.max(10, Math.min(30, h.length * 2 + 4)) }; });
    XLSX.utils.book_append_sheet(wb, ws3, '基差序列');
    XLSX.writeFile(wb, filename || 'al_price.xlsx');
    return true;
  }

  function downloadJson(data, filename) {
    var text = JSON.stringify(data, null, 2) + '\n';
    downloadBlob(filename || 'manual_prices.json', new Blob([text], { type: 'application/json;charset=utf-8' }));
  }

  window.AlExport = {
    exportAutoCsv: exportAutoCsv, exportAutoXlsx: exportAutoXlsx, exportManualCsv: exportManualCsv,
    downloadJson: downloadJson, buildSummary: buildSummary, computeBasisSeries: computeBasisSeries
  };
})();
