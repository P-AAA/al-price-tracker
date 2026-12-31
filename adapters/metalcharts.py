"""MetalCharts 免费 API 适配器（铝 symbol=ALI，备援来源）。

接口：GET https://api.metalcharts.org/v1/prices?symbols=ALI
鉴权：Authorization: Bearer <METALCHARTS_API_KEY>（从环境变量 / GitHub Secrets 读取，绝不硬编码）
文档：https://metalcharts.org/metals-api/docs
未配置 key 时抛出 AdapterError，由主脚本写入 failed 记录，不伪造价格。
"""
from __future__ import annotations

import datetime as _dt
import os
import urllib.parse

from .common import AdapterError, BEIJING_TZ, http_get, num, parse_json_bytes


def fetch(cfg: dict, ctx: dict) -> list[dict]:
    opts = cfg.get("options") or {}
    api_url = opts.get("api_url", "https://api.metalcharts.org/v1/prices")
    symbol = opts.get("symbol", "ALI")
    env_name = opts.get("api_key_env", "METALCHARTS_API_KEY")
    scheme = opts.get("auth_scheme", "Bearer")
    timeout = ctx.get("timeout", 25)

    api_key = (os.environ.get(env_name) or "").strip()
    if not api_key:
        raise AdapterError(f"{env_name} 未配置（GitHub Secrets 未设置），跳过备援")

    url = api_url + "?" + urllib.parse.urlencode({"symbols": symbol})
    headers = {
        "User-Agent": ctx.get("user_agent", "Mozilla/5.0"),
        "Referer": "https://metalcharts.org/",
        "Accept": "application/json",
        "Authorization": f"{scheme} {api_key}".strip(),
    }
    status, raw, _ = http_get(url, headers=headers, timeout=timeout)
    payload = parse_json_bytes(raw, url)
    if not isinstance(payload, dict):
        raise AdapterError("MetalCharts 返回不是 JSON 对象")
    if payload.get("success") is False:
        raise AdapterError("MetalCharts 返回失败：" + str(payload.get("error") or payload.get("message") or "")[:120])

    data = payload.get("data")
    if not isinstance(data, dict):
        raise AdapterError("MetalCharts 返回缺少 data 字段")
    row = data.get(symbol)
    if not isinstance(row, dict):
        raise AdapterError(f"MetalCharts 返回中不含 {symbol}")
    price = num(row.get("price"))
    if price is None or price <= 0:
        raise AdapterError("MetalCharts 返回的 ALI 价格无效")

    ts = str(row.get("timestamp") or payload.get("timestamp") or "")
    data_date = None
    quote_time = None
    if ts:
        try:
            dt = _dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=BEIJING_TZ)
            bj = dt.astimezone(BEIJING_TZ)
            data_date = bj.date().isoformat()
            quote_time = bj.strftime("%H:%M:%S")
        except ValueError:
            data_date = ts[:10] if len(ts) >= 10 else None

    return [
        {
            "price": round(price, 2),
            "price_low": None,
            "price_high": None,
            "price_avg": round(price, 2),
            "change": num(row.get("change24h")),
            "data_date": data_date,
            "time": quote_time,
            "contract": symbol,
            "source_url": url,
            "price_field": "price",
            "note": "MetalCharts 免费 API 备援（symbol=ALI）",
            "unit": str(row.get("unit") or cfg.get("unit") or "USD/吨"),
            "currency": str(row.get("currency") or cfg.get("currency") or "USD"),
        }
    ]
