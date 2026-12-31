/* 铝价记录 · 静态页面逻辑（无后端、无推送通知） */
(function () {
  "use strict";

  var STATUS_META = {
    ok: { label: "正常", cls: "ok" },
    suspect: { label: "存疑", cls: "suspect" },
    stale: { label: "滞后", cls: "stale" },
    failed: { label: "失败", cls: "failed" }
  };

  var MANUAL_KEY = "al_manual_prices_v1";
  var state = {
    records: [],
    manualBase: [],
    manualLocal: [],
    chart: null
  };

  // ---------------------------------------------------------------------
  // 基础工具
  // ---------------------------------------------------------------------
  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtPrice(value) {
    if (value == null || value === "" || isNaN(Number(value))) return "—";
    var n = Number(value);
    return n.toLocaleString("zh-CN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    return String(iso).replace("T", " ").replace(/\+08:00$/, "").slice(0, 19);
  }

  function sourceLabel(rec) {
    if (!rec || !rec.source || rec.source === "none") return "无";
    if (rec.source === "SHFE") {
      var field = rec.price_field === "CLOSEPRICE" ? "收盘价" : "结算价";
      return "SHFE 沪铝期货（" + field + "）";
    }
    if (rec.source === "MetalCharts") {
      return "MetalCharts 备援（" + (rec.contract || "ALI") + "，非 SHFE）";
    }
    return rec.source;
  }

  function priceTitle(rec) {
    if (rec && rec.source === "MetalCharts") return "铝金属基准价（MetalCharts 备援）";
    if (rec && rec.source === "SHFE") return "沪铝期货价（SHFE 主力合约结算价）";
    if (rec && rec.status === "failed") return "沪铝期货价（本次抓取失败）";
    return "沪铝期货价（SHFE 主力合约结算价）";
  }

  function badge(status) {
    var meta = STATUS_META[status] || { label: status || "未知", cls: "failed" };
    return '<span class="badge ' + meta.cls + '">' + esc(meta.label) + "</span>";
  }

  function toast(message) {
    var el = $("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(el._timer);
    el._timer = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }

  function fetchJson(path) {
    return fetch(path, { cache: "no-store" }).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    });
  }

  function numericPrice(rec) {
    if (!rec) return null;
    var n = Number(rec.price);
    return rec.price !== null && rec.price !== "" && !isNaN(n) && n > 0 ? n : null;
  }

  // ---------------------------------------------------------------------
  // 顶部最新价格
  // ---------------------------------------------------------------------
  function renderHero() {
    var records = state.records;
    if (!records.length) {
      $("latest-price").textContent = "—";
      $("latest-badge").innerHTML = '<span class="badge failed">暂无数据</span>';
      $("latest-note").style.display = "block";
      $("latest-note").textContent = "data/al_price.json 暂无记录，请等待 GitHub Actions 首次运行或手动触发 workflow。";
      return;
    }

    var latest = records[records.length - 1];
    var price = numericPrice(latest);

    $("price-label").textContent = priceTitle(latest) + (latest.status === "stale" ? " · 沿用上一有效值" : "");
    $("latest-price").textContent = price == null ? "—" : fmtPrice(price);
    $("latest-unit").textContent = latest.unit ? (latest.unit + (latest.currency && latest.currency !== "CNY" ? " · " + latest.currency : "")) : "元/吨";
    $("latest-badge").innerHTML = badge(latest.status);

    $("data-date").textContent = latest.data_date || "—";
    $("record-date").textContent = latest.date || "—";
    $("contract").textContent = latest.contract || "—";
    $("source").innerHTML = esc(sourceLabel(latest));

    var url = latest.source_url || "";
    if (/^https?:\/\//.test(url)) {
      $("source-url").innerHTML = '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(url) + "</a>";
    } else {
      $("source-url").textContent = url || "—";
    }

    $("fetched-at").textContent = fmtTime(latest.fetched_at);

    var noteEl = $("latest-note");
    var note = latest.note || "";
    if (latest.data_date && latest.date && latest.data_date !== latest.date && !note) {
      note = "当日无可用行情或非交易日，当前显示最近交易日（" + latest.data_date + "）的数据。";
    }
    if (note) {
      noteEl.style.display = "block";
      noteEl.textContent = "说明：" + note;
    } else {
      noteEl.style.display = "none";
    }

    // 最新记录失败时，补充提示最近一条有效价格
    if (latest.status === "failed") {
      var lastValid = null;
      for (var i = records.length - 1; i >= 0; i--) {
        if (numericPrice(records[i]) != null && records[i].status !== "failed") { lastValid = records[i]; break; }
      }
      if (lastValid) {
        noteEl.style.display = "block";
        noteEl.textContent += "（最近有效价：" + fmtPrice(lastValid.price) + " " + (lastValid.unit || "元/吨") + "，数据日期 " + (lastValid.data_date || lastValid.date) + "）";
      }
    }
  }

  // ---------------------------------------------------------------------
  // 30 天折线图
  // ---------------------------------------------------------------------
  function renderChart() {
    var points = state.records.filter(function (r) { return numericPrice(r) != null; }).slice(-30);
    var canvas = $("price-chart");
    if (typeof Chart === "undefined") {
      $("chart-hint").textContent = "Chart.js 加载失败（CDN 不可达），无法绘制折线图，历史数据见下方表格。";
      return;
    }
    if (state.chart) { state.chart.destroy(); state.chart = null; }
    if (!points.length) {
      $("chart-hint").textContent = "暂无可绘制的价格数据。";
      return;
    }

    var labels = points.map(function (r) { return String(r.date || "").slice(5); });
    var values = points.map(function (r) { return numericPrice(r); });
    var colors = points.map(function (r) {
      if (r.status === "suspect") return "#d97706";
      if (r.status === "stale") return "#9ca3af";
      return "#2563eb";
    });

    $("chart-range").textContent = points.length
      ? "（" + points[0].date + " 至 " + points[points.length - 1].date + "，共 " + points.length + " 条）"
      : "";
    var units = {};
    points.forEach(function (r) { if (r.unit) units[r.unit] = true; });
    var unitText = Object.keys(units).length === 1 ? Object.keys(units)[0] : "价格";
    $("chart-hint").textContent = "单位：" + unitText + "。蓝点=正常，橙点=存疑，灰点=滞后（沿用旧值）。悬停可查看实际数据日期、合约与来源。";

    state.chart = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels: labels,
        datasets: [{
          label: "沪铝期货价",
          data: values,
          borderColor: "#2563eb",
          backgroundColor: "rgba(37, 99, 235, 0.08)",
          borderWidth: 2,
          tension: 0.25,
          fill: true,
          pointRadius: 3,
          pointHoverRadius: 5,
          pointBackgroundColor: colors,
          pointBorderColor: colors
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: function (items) {
                var r = points[items[0].dataIndex];
                return r.date + (r.data_date && r.data_date !== r.date ? "（数据日期 " + r.data_date + "）" : "");
              },
              label: function (item) {
                var r = points[item.dataIndex];
                var meta = STATUS_META[r.status] || { label: r.status };
                return "价格：" + fmtPrice(r.price) + " " + (r.unit || "元/吨") + " · " + meta.label;
              },
              afterLabel: function (item) {
                var r = points[item.dataIndex];
                return ["来源：" + sourceLabel(r), "合约：" + (r.contract || "—")];
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10, color: "#6b7280" }
          },
          y: {
            grid: { color: "#eef0f3" },
            ticks: { color: "#6b7280" },
            title: { display: true, text: unitText, color: "#6b7280" }
          }
        }
      }
    });
  }

  // ---------------------------------------------------------------------
  // 历史记录表
  // ---------------------------------------------------------------------
  function renderHistory() {
    var body = $("history-body");
    var records = state.records;
    $("history-count").textContent = records.length ? "（共 " + records.length + " 条，最新在前）" : "";
    if (!records.length) {
      body.innerHTML = '<tr><td colspan="7" class="empty">暂无历史记录</td></tr>';
      return;
    }

    // 按日期升序计算相对上一条数值记录的涨跌
    var changeMap = {};
    var prevPrice = null;
    records.forEach(function (r) {
      var p = numericPrice(r);
      if (p == null) return;
      if (prevPrice != null) {
        changeMap[r.date] = { diff: p - prevPrice, pct: (p - prevPrice) / prevPrice * 100 };
      }
      prevPrice = p;
    });

    var rows = records.slice().reverse().map(function (r) {
      var p = numericPrice(r);
      var chg = changeMap[r.date];
      var chgHtml = '<span class="flat">—</span>';
      if (chg) {
        var cls = chg.diff > 0 ? "up" : (chg.diff < 0 ? "down" : "flat");
        var sign = chg.diff > 0 ? "+" : "";
        chgHtml = '<span class="' + cls + '">' + sign + fmtPrice(chg.diff) + "（" + sign + chg.pct.toFixed(2) + "%）</span>";
      }
      var dateHtml = esc(r.date || "—");
      if (r.data_date && r.data_date !== r.date) {
        dateHtml += '<div class="small">数据日期 ' + esc(r.data_date) + "</div>";
      }
      var srcHtml = esc(r.source || "—");
      if (/^https?:\/\//.test(r.source_url || "")) {
        srcHtml = '<a href="' + esc(r.source_url) + '" target="_blank" rel="noopener noreferrer">' + srcHtml + "</a>";
      }
      return "<tr>" +
        "<td>" + dateHtml + "</td>" +
        '<td class="num">' + (p == null ? "—" : fmtPrice(p) + ' <span class="small">' + esc(r.unit || "") + "</span>") + "</td>" +
        "<td>" + srcHtml + "</td>" +
        "<td>" + esc(r.contract || "—") + "</td>" +
        "<td>" + badge(r.status) + "</td>" +
        "<td>" + chgHtml + "</td>" +
        '<td style="white-space:normal;min-width:180px;max-width:320px" class="small">' + esc(r.note || "") + "</td>" +
        "</tr>";
    });
    body.innerHTML = rows.join("");
  }

  // ---------------------------------------------------------------------
  // 手工录入（与期货价完全分开）
  // ---------------------------------------------------------------------
  function loadLocalManual() {
    try {
      var raw = localStorage.getItem(MANUAL_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (x) { return x && typeof x === "object"; }) : [];
    } catch (err) {
      return [];
    }
  }

  function saveLocalManual() {
    try {
      localStorage.setItem(MANUAL_KEY, JSON.stringify(state.manualLocal));
    } catch (err) {
      toast("本机存储不可用，请直接复制导出的 JSON");
    }
  }

  function manualKey(entry) {
    return [entry.date, entry.category || "", entry.item || "", entry.price, entry.unit || "", entry.note || ""].join("|");
  }

  function mergedManual() {
    var seen = {};
    var out = [];
    state.manualLocal.forEach(function (e) {
      var copy = Object.assign({}, e, { _local: true });
      seen[manualKey(copy)] = true;
      out.push(copy);
    });
    state.manualBase.forEach(function (e) {
      if (seen[manualKey(e)]) return;
      out.push(Object.assign({}, e, { _local: false }));
    });
    out.sort(function (a, b) {
      if (a.date !== b.date) return String(b.date).localeCompare(String(a.date));
      return String(b.entered_at || "").localeCompare(String(a.entered_at || ""));
    });
    return out;
  }

  function renderManual() {
    var list = mergedManual();
    var body = $("manual-body");
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="8" class="empty">暂无人工录入记录。可在上方填写 Mysteel 衢州元立插边板 / 废铝回收价。</td></tr>';
      return;
    }
    body.innerHTML = list.map(function (e) {
      var action = e._local
        ? '<button type="button" class="link-btn" data-key="' + esc(manualKey(e)) + '">删除</button>'
        : '<span class="small">仓库数据</span>';
      return "<tr>" +
        "<td>" + esc(e.date || "—") + "</td>" +
        '<td><span class="type-tag">' + esc(e.category || "人工价格") + "</span></td>" +
        "<td>" + esc(e.item || "—") + "</td>" +
        '<td class="num">' + fmtPrice(e.price) + "</td>" +
        "<td>" + esc(e.unit || "元/吨") + "</td>" +
        '<td style="white-space:normal;max-width:220px" class="small">' + esc(e.note || "") + "</td>" +
        '<td class="small">' + esc(fmtTime(e.entered_at)) + "</td>" +
        "<td>" + action + "</td>" +
        "</tr>";
    }).join("");
  }

  function todayLocal() {
    var now = new Date();
    var y = now.getFullYear();
    var m = String(now.getMonth() + 1).padStart(2, "0");
    var d = String(now.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  function setupManual() {
    $("m-date").value = todayLocal();

    $("manual-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var date = $("m-date").value;
      var category = $("m-category").value;
      var item = $("m-item").value.trim() || category;
      var price = parseFloat($("m-price").value);
      var unit = $("m-unit").value;
      var note = $("m-note").value.trim();
      if (!date || isNaN(price) || price < 0) {
        toast("请填写日期和有效价格");
        return;
      }
      var now = new Date();
      var entered = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0") +
        "T" + String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0") + ":" + String(now.getSeconds()).padStart(2, "0");
      var entry = { date: date, category: category, item: item, price: price, unit: unit, note: note, entered_at: entered, source: "manual" };
      var key = manualKey(entry);
      state.manualLocal = state.manualLocal.filter(function (e) { return manualKey(e) !== key; });
      state.manualLocal.push(entry);
      saveLocalManual();
      renderManual();
      $("m-price").value = "";
      $("m-note").value = "";
      toast("已保存到本浏览器，并加入下方表格");
    });

    $("manual-body").addEventListener("click", function (ev) {
      var btn = ev.target.closest("button[data-key]");
      if (!btn) return;
      var key = btn.getAttribute("data-key");
      state.manualLocal = state.manualLocal.filter(function (e) { return manualKey(e) !== key; });
      saveLocalManual();
      renderManual();
      toast("已删除本机录入记录");
    });

    $("export-manual").addEventListener("click", function () {
      var list = mergedManual().map(function (e) {
        return {
          date: e.date,
          category: e.category || "",
          item: e.item || "",
          price: Number(e.price),
          unit: e.unit || "元/吨",
          note: e.note || "",
          entered_at: e.entered_at || "",
          source: "manual"
        };
      });
      var blob = new Blob([JSON.stringify(list, null, 2) + "\n"], { type: "application/json;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "manual_prices.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      toast("已导出 manual_prices.json，请替换仓库 data/manual_prices.json 后提交");
    });
  }

  // ---------------------------------------------------------------------
  // 启动
  // ---------------------------------------------------------------------
  function loadManualBase() {
    return fetchJson("./data/manual_prices.json")
      .then(function (data) { return Array.isArray(data) ? data : (data && data.records) || []; })
      .catch(function () { return []; });
  }

  function loadPrices() {
    return fetchJson("./data/al_price.json")
      .then(function (data) {
        var arr = Array.isArray(data) ? data : (data && data.records) || [];
        arr = arr.filter(function (r) { return r && typeof r === "object"; });
        arr.sort(function (a, b) { return String(a.date || "").localeCompare(String(b.date || "")); });
        return arr;
      });
  }

  function init() {
    state.manualLocal = loadLocalManual();
    setupManual();
    renderManual();

    Promise.all([loadPrices(), loadManualBase()])
      .then(function (results) {
        state.records = results[0];
        state.manualBase = results[1];
        renderHero();
        renderChart();
        renderHistory();
        renderManual();
      })
      .catch(function (err) {
        $("latest-badge").innerHTML = '<span class="badge failed">加载失败</span>';
        $("latest-note").style.display = "block";
        $("latest-note").textContent = "读取 data/al_price.json 失败：" + err.message + "。请检查仓库文件是否存在，或等待 Actions 运行。";
        $("history-body").innerHTML = '<tr><td colspan="7" class="empty">读取数据失败：' + esc(err.message) + "</td></tr>";
        renderManual();
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
