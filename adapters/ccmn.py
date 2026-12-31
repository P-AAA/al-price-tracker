"""CCMN（长江有色金属网 / 长江铝业网）长江现货 A00铝 适配器。

接口调研结论（2026-12-31 实测）：
1. 长江有色金属网历史价格页 https://www.ccmn.cn/historyprice/ 的内联 AJAX 接口：
   - POST /shop/historyData/getProductSort  （公开，可返回品种列表，A00铝 productSortVmid=40288092327157530132716d2960000c）
   - POST /shop/historyData/getPriceListAndDateTime / getPriceListStartAndEndTime /
          getPriceSumListStartAndEndTime  （均返回 {"success":false,"msg":"您好!请登录账号"}，需要登录，故不使用）
2. 长江铝业网公开页面 https://alu.ccmn.cn/ 由服务端直接渲染各市场 A00铝 当日区间价（公开、无需登录、无 token），
   本适配器以普通 HTTP GET 读取该公开页面，解析“长江现货 A00铝”价格块：
   最低价 / 最高价 / 今日均价 / 涨跌 / 日期（页面只显示 MM-DD，年份按运行日期推断）。
不绕过任何登录、WAF 或验证码。
"""
from __future__ import annotations

import datetime as _dt
import re
from html.parser import HTMLParser

from .common import AdapterError, http_get, num


class _BlockParser(HTMLParser):
    """收集所有 class 含 content1-text-div 的 div 的纯文本。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks: list[str] = []
        self._depth = 0
        self._buf: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag != "div":
            return
        if self._depth > 0:
            self._depth += 1
            return
        cls = dict(attrs).get("class") or ""
        if "content1-text-div" in cls.split():
            self._depth = 1
            self._buf = []

    def handle_endtag(self, tag):
        if tag != "div" or self._depth == 0:
            return
        self._depth -= 1
        if self._depth == 0:
            text = re.sub(r"\s+", " ", " ".join(self._buf)).strip()
            if text:
                self.blocks.append(text)

    def handle_data(self, data):
        if self._depth > 0:
            self._buf.append(data)


def _resolve_date(mm: int, dd: int, today: _dt.date) -> str:
    try:
        d = _dt.date(today.year, mm, dd)
        if (d - today).days > 7:  # 跨年：页面只显示月日
            d = _dt.date(today.year - 1, mm, dd)
        return d.isoformat()
    except ValueError as exc:
        raise AdapterError(f"页面日期不合法：{mm}-{dd}") from exc


def parse_homepage(html: str, cfg: dict, today: _dt.date, page_url: str):
    opts = cfg.get("options") or {}
    market_kw = opts.get("market_keyword", "长江现货")
    spec_kw = opts.get("spec_keyword", "A00铝")

    parser = _BlockParser()
    parser.feed(html)
    target = None
    for block in parser.blocks:
        if market_kw in block and spec_kw in block and "最低价" in block:
            target = block
            break
    if not target:
        raise AdapterError(f"公开页面中未找到“{market_kw} {spec_kw}”价格块（页面可能改版）")

    m = re.search(r"(\d{2})-(\d{2})", target)
    low = re.search(r"最低价[：:]\s*([\d,\.]+)", target)
    high = re.search(r"最高价[：:]\s*([\d,\.]+)", target)
    avg_chg = re.search(r"（元/吨）\s*([\d,\.]+)\s*([+\-]?[\d,\.]+)", target)
    if not (m and low and high and avg_chg):
        raise AdapterError(f"价格块解析失败：{target[:120]}")

    date_iso = _resolve_date(int(m.group(1)), int(m.group(2)), today)
    price_low = num(low.group(1))
    price_high = num(high.group(1))
    price_avg = num(avg_chg.group(1))
    change = num(avg_chg.group(2))
    if not price_avg or price_avg <= 0:
        raise AdapterError("均价无效")

    return {
        "price": None,
        "price_low": price_low,
        "price_high": price_high,
        "price_avg": price_avg,
        "change": change,
        "data_date": date_iso,
        "time": None,
        "contract": None,
        "source_url": page_url,
        "price_field": "今日均价",
        "note": f"{market_kw} {spec_kw} 公开页面挂牌区间价（页面只显示日期 {m.group(1)}-{m.group(2)}，未提供具体时分）",
    }


def fetch(cfg: dict, ctx: dict) -> list[dict]:
    opts = cfg.get("options") or {}
    page_url = opts.get("page_url", "https://alu.ccmn.cn/")
    timeout = ctx.get("timeout", 25)
    headers = {
        "User-Agent": ctx.get("user_agent", "Mozilla/5.0"),
        "Referer": opts.get("referer", "https://alu.ccmn.cn/"),
        "Accept": "text/html,application/xhtml+xml,*/*",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    status, raw, final_url = http_get(page_url, headers=headers, timeout=timeout)
    html = raw.decode("utf-8", errors="replace")
    rec = parse_homepage(html, cfg, ctx["today"], page_url)
    rec["unit"] = cfg.get("unit", "元/吨")
    rec["currency"] = cfg.get("currency", "CNY")
    return [rec]
