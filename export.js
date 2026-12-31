/* export.js — 统一历史记录导出：CSV（UTF-8 BOM）/ Excel（SheetJS）/ JSON 备份（全局对象 AlExport） */
(function () {
  'use strict';

  var STATUS_TEXT = { ok: '正常', suspect: '存疑', stale: '滞后', failed: '失败', success: '成功', duplicate: '重复跳过', no_data: '无数据', non_trading: '非交易日', unsupported: '不支持', limited: '受限' };
  var ORIGIN_TEXT = { auto: '自动抓取', manual: '人工补录' };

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

  var COLUMNS = [
    ['日期', 'date'], ['时间', 'time'], ['数据日期', 'data_date'], ['品种', 'spec'], ['类别', 'category'],
    ['市场', 'market'], ['来源', 'source'], ['数据类型', 'origin_text'], ['来源链接', 'source_url'], ['合约', 'contract'],
    ['价格字段', 'price_field'], ['成交量', 'volume'], ['持仓量', 'open_interest'],
    ['价格', 'price'], ['最低价', 'price_low'], ['最高价', 'price_high'], ['均价', 'price_avg'], ['涨跌', 'change'],
    ['单位', 'unit'], ['币种', 'currency'], ['抓取时间', 'fetched_at'], ['录入时间', 'entered_at'], ['状态', 'status_text'], ['备注', 'note']
  ];

  function unifiedRow(r) {
    var st = String(r.status || 'ok').toLowerCase();
    return {
      date: nv(r.date), time: nv(r.time), data_date: nv(r.data_date || r.date), spec: nv(r.spec),
      category: nv(r.category), market: nv(r.market), source: nv(r.source),
      origin_text: ORIGIN_TEXT[r.origin] || nv(r.origin),
      source_url: nv(r.source_url), contract: nv(r.contract),
      price_field: nv(r.price_field), volume: nv(r.volume), open_interest: nv(r.open_interest),
      price: nv(r.price), price_low: nv(r.price_low), price_high: nv(r.price_high),
      price_avg: nv(avgOf(r)), change: nv(r.change), unit: nv(r.unit), currency: nv(r.currency),
      fetched_at: nv(r.fetched_at), entered_at: nv(r.entered_at || (r.origin === 'manual' ? r.fetched_at : '')),
      status: st, status_text: (STATUS_TEXT[st] || st) + (st ? '(' + st + ')' : ''),
      note: nv(r.note)
    };
  }

  function exportCsv(records, filename) {
    var rows = records.map(unifiedRow);
    var lines = [COLUMNS.map(function (c) { return csvCell(c[0]); }).join(',')];
    rows.forEach(function (r) {
      lines.push(COLUMNS.map(function (c) { return csvCell(r[c[1]]); }).join(','));
    });
    var csv = '\ufeff' + lines.join('\r\n') + '\r\n';
    downloadBlob(filename || '铝价历史明细.csv', new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    return rows.length;
  }

  function buildSummary(records) {
    var groups = {};
    records.forEach(function (r) {
      var k = [r.source, r.category, r.market].join('\u0001');
      if (!groups[k]) groups[k] = { source: r.source, category: r.category, market: r.market, rows: [] };
      groups[k].rows.push(r);
    });
    var list = Object.keys(groups).map(function (k) {
      var g = groups[k];
      g.rows.sort(function (a, b) {
        return String(a.date + '|' + (a.fetched_at || a.entered_at || '')).localeCompare(String(b.date + '|' + (b.fetched_at || b.entered_at || '')));
      });
      var latest = g.rows[g.rows.length - 1];
      var valid = g.rows.filter(function (r) { return avgOf(r) !== null; });
      var sum = 0;
      valid.forEach(function (r) { sum += avgOf(r); });
      var bad = g.rows.filter(function (r) { return String(r.status || '').toLowerCase() !== 'ok'; }).length;
      return {
        '来源': g.source, '类别': g.category, '市场': g.market,
        '数据类型': ORIGIN_TEXT[latest.origin] || latest.origin,
        '最新日期': latest.date, '最新数据日期': latest.data_date || latest.date,
        '最新均价': avgOf(latest), '最新涨跌': num(latest.change),
        '记录数': g.rows.length, '异常记录数': bad,
        '区间均价': valid.length ? Math.round((sum / valid.length) * 100) / 100 : null,
        '最新状态': (STATUS_TEXT[latest.status] || latest.status) + '(' + latest.status + ')',
        '最新来源链接': latest.source_url || ''
      };
    });
    list.sort(function (a, b) {
      return String(a['类别'] + '|' + a['来源'] + '|' + a['市场']).localeCompare(String(b['类别'] + '|' + b['来源'] + '|' + b['市场']));
    });
    return list;
  }

  function exportXlsx(records, filename, meta) {
    if (typeof XLSX === 'undefined') {
      if (window.alert) window.alert('Excel 组件（SheetJS）未加载成功，请检查网络后重试，或改用 CSV 导出。');
      return false;
    }
    var rows = records.map(unifiedRow).map(function (r) {
      var o = {};
      COLUMNS.forEach(function (c) { o[c[0]] = r[c[1]]; });
      return o;
    });
    var wb = XLSX.utils.book_new();
    var headers = COLUMNS.map(function (c) { return c[0]; });
    var ws1 = XLSX.utils.json_to_sheet(rows, { header: headers });
    ws1['!cols'] = headers.map(function (h) {
      if (h === '来源链接' || h === '备注') return { wch: 36 };
      if (h === '价格字段' || h === '成交量' || h === '持仓量') return { wch: 16 };
      if (h === '来源' || h === '抓取时间' || h === '录入时间') return { wch: 22 };
      return { wch: Math.max(9, Math.min(16, h.length * 2 + 2)) };
    });
    XLSX.utils.book_append_sheet(wb, ws1, '明细');

    var summary = buildSummary(records);
    var sumHeaders = summary.length ? Object.keys(summary[0]) : ['来源', '类别', '市场', '数据类型', '最新日期', '最新均价', '记录数', '异常记录数'];
    var ws2 = XLSX.utils.json_to_sheet(summary, { header: sumHeaders });
    ws2['!cols'] = sumHeaders.map(function (h) { return { wch: Math.max(10, Math.min(38, h.length * 2 + 4)) }; });
    XLSX.utils.book_append_sheet(wb, ws2, '汇总');

    var info = [
      { '项目': '导出时间', '内容': meta && meta.exported_at ? meta.exported_at : new Date().toISOString() },
      { '项目': '记录条数', '内容': records.length },
      { '项目': '说明', '内容': meta && meta.scope ? meta.scope : '完整历史明细（自动抓取 + 人工补录）' },
      { '项目': '数据来源', '内容': 'SHFE 沪铝期货（主源）、CCMN 长江现货 A00铝、MetalCharts 备援；人工补录不自动抓取 Mysteel' },
      { '项目': '口径边界', '内容': '沪铝期货价、长江现货价、MetalCharts 基准价、人工钢厂/废铝价按类别区分，不混合计算；不是 Mysteel 衢州元立钢厂采购价' },
      { '项目': '字段说明', '内容': '日期=记录日期；数据日期=行情实际日期；均价=区间价中值或单一价；状态 ok 正常 / suspect 存疑 / stale 滞后 / failed 失败；数据类型区分自动抓取与人工补录' }
    ];
    var ws3 = XLSX.utils.json_to_sheet(info, { header: ['项目', '内容'] });
    ws3['!cols'] = [{ wch: 14 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, ws3, '导出说明');

    XLSX.writeFile(wb, filename || '铝价历史明细.xlsx');
    return true;
  }

  function downloadJson(data, filename) {
    var text = JSON.stringify(data, null, 2) + '\n';
    downloadBlob(filename || 'manual_prices.json', new Blob([text], { type: 'application/json;charset=utf-8' }));
  }

  window.AlExport = {
    exportCsv: exportCsv,
    exportXlsx: exportXlsx,
    downloadJson: downloadJson,
    buildSummary: buildSummary,
    unifiedRow: unifiedRow,
    downloadBlob: downloadBlob
  };
})();
