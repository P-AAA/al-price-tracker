"""人工录入来源：不自动抓取 Mysteel / 小程序，只提供数据结构规范化与校验。

人工记录保存在 data/manual_prices.json（网页端也可先存浏览器 localStorage，
由用户下载 manual_prices.json 后手工提交到仓库）。
"""
from __future__ import annotations

import datetime as _dt
import re

from .common import AdapterError, num

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def normalize_record(raw: dict, cfg: dict | None = None) -> dict:
    """把一条人工录入记录规范化为与自动记录一致的核心字段。"""
    if not isinstance(raw, dict):
        raise AdapterError("人工记录必须是对象")
    date = str(raw.get("date") or "").strip()
    if not DATE_RE.match(date):
        raise AdapterError("人工记录 date 必须是 YYYY-MM-DD")
    try:
        _dt.date.fromisoformat(date)
    except ValueError as exc:
        raise AdapterError("人工记录 date 不合法") from exc

    price_low = num(raw.get("price_low"))
    price_high = num(raw.get("price_high"))
    price = num(raw.get("price"))
    price_avg = num(raw.get("price_avg"))
    if price_avg is None and price_low is not None and price_high is not None:
        price_avg = round((price_low + price_high) / 2, 2)
    if price_avg is None and price is not None:
        price_avg = price
    if price is None and price_avg is not None:
        price = price_avg
    if price_avg is None or price_avg <= 0:
        raise AdapterError("人工记录缺少有效价格（price / price_low+price_high）")

    return {
        "date": date,
        "time": str(raw.get("time") or "").strip() or None,
        "data_date": str(raw.get("data_date") or date),
        "spec": str(raw.get("spec") or "人工录入").strip(),
        "category": str(raw.get("category") or "其他").strip(),
        "market": str(raw.get("market") or "人工").strip(),
        "source": str(raw.get("source") or "人工录入").strip(),
        "source_url": str(raw.get("source_url") or "").strip(),
        "contract": None,
        "price": price,
        "price_low": price_low,
        "price_high": price_high,
        "price_avg": price_avg,
        "change": num(raw.get("change")),
        "unit": str(raw.get("unit") or "元/吨").strip(),
        "currency": str(raw.get("currency") or "CNY").strip(),
        "fetched_at": str(raw.get("entered_at") or raw.get("fetched_at") or "").strip() or None,
        "status": "ok",
        "origin": "manual",
        "note": str(raw.get("note") or "").strip(),
    }
