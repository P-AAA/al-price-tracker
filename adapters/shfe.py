"""SHFE（上海期货交易所）沪铝期货适配器。

数据端点（公开、无需 token、非登录页）：
  https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{YYYYMMDD}.dat
返回 JSON 顶层：report_date / update_date / o_curinstrument[]。
在 o_curinstrument 中筛选 PRODUCTGROUPID=al、PRODUCTID=al_f、DELIVERYMONTH 为 4 位数字的合约，
主力合约 = 持仓量（OPENINTEREST）最大，其次成交量（VOLUME）最大。
优先取 SETTLEMENTPRICE（结算价），为空时退回 CLOSEPRICE（收盘价）。
"""
from __future__ import annotations

import datetime as _dt
import json

from .common import AdapterError, http_get, num


def _parse_payload(payload: dict, url: str, requested_day: _dt.date):
    if not isinstance(payload, dict):
        raise AdapterError("SHFE 返回不是 JSON 对象")
    rows = payload.get("o_curinstrument")
    if not isinstance(rows, list):
        raise AdapterError("SHFE 返回缺少 o_curinstrument 字段")

    candidates = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        if str(row.get("PRODUCTGROUPID", "")).lower() != "al":
            continue
        if str(row.get("PRODUCTID", "")).lower() != "al_f":
            continue
        month = str(row.get("DELIVERYMONTH", "")).strip()
        if not (month.isdigit() and len(month) == 4):
            continue
        settlement = num(row.get("SETTLEMENTPRICE"))
        close = num(row.get("CLOSEPRICE"))
        if settlement and settlement > 0:
            price, price_field, change = settlement, "SETTLEMENTPRICE", num(row.get("ZD2_CHG"))
        elif close and close > 0:
            price, price_field, change = close, "CLOSEPRICE", num(row.get("ZD1_CHG"))
        else:
            continue  # 盘中快照：尚未产生结算价/收盘价
        candidates.append(
            {
                "contract": f"al{month}",
                "price": price,
                "price_field": price_field,
                "change": change,
                "open_interest": num(row.get("OPENINTEREST")) or 0.0,
                "volume": num(row.get("VOLUME")) or 0.0,
            }
        )
    if not candidates:
        raise AdapterError("SHFE 铝合约尚无结算价/收盘价（可能尚未收盘或无当日行情）")

    main = max(candidates, key=lambda c: (c["open_interest"], c["volume"], c["contract"]))
    raw_date = str(payload.get("report_date") or requested_day.strftime("%Y%m%d")).strip()[:8]
    try:
        data_date = _dt.datetime.strptime(raw_date, "%Y%m%d").date().isoformat()
    except ValueError:
        data_date = requested_day.isoformat()

    update_raw = str(payload.get("update_date") or "").strip()
    quote_time = None
    parts = update_raw.replace("-", "").split()
    if len(parts) >= 2 and len(parts[1]) >= 8:
        quote_time = parts[1][:8]

    return {
        "price": round(main["price"], 2),
        "price_low": None,
        "price_high": None,
        "price_avg": round(main["price"], 2),
        "change": main["change"],
        "data_date": data_date,
        "time": quote_time,
        "contract": main["contract"],
        "source_url": url,
        "price_field": main["price_field"],
        "open_interest": main["open_interest"],
        "volume": main["volume"],
        "note": f"沪铝主力合约 {main['contract']} {'结算价' if main['price_field'] == 'SETTLEMENTPRICE' else '收盘价'}"
                + ("" if data_date == requested_day.isoformat() else f"（当日无可用行情，取最近交易日 {data_date}）"),
    }


def fetch(cfg: dict, ctx: dict) -> list[dict]:
    opts = cfg.get("options") or {}
    today: _dt.date = ctx["today"]
    timeout = ctx.get("timeout", 25)
    lookback = int(opts.get("lookback_days", 15))
    prefix = opts.get("contract_prefix", "al")
    url_tpl = opts.get("dat_url_template",
                       "https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{yyyymmdd}.dat")
    headers = {
        "User-Agent": ctx.get("user_agent", "Mozilla/5.0"),
        "Referer": opts.get("referer", "https://www.shfe.com.cn/"),
        "Accept": "application/json,text/plain,*/*",
    }
    if prefix != "al":
        raise AdapterError(f"SHFE 适配器当前仅实现沪铝 al，收到 {prefix}")

    errors = []
    for offset in range(0, lookback + 1):
        day = today - _dt.timedelta(days=offset)
        if day.weekday() >= 5:
            continue
        url = url_tpl.format(yyyymmdd=day.strftime("%Y%m%d"))
        try:
            status, raw, _ = http_get(url, headers=headers, timeout=timeout)
            payload = json.loads(raw.decode("utf-8-sig", errors="replace"))
            rec = _parse_payload(payload, url, day)
            rec["unit"] = cfg.get("unit", "元/吨")
            rec["currency"] = cfg.get("currency", "CNY")
            return [rec]
        except AdapterError as exc:
            errors.append(f"{day.strftime('%Y%m%d')}: {exc}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{day.strftime('%Y%m%d')}: {type(exc).__name__}: {exc}")
    raise AdapterError("SHFE 最近 %d 天均无可用行情（%s）" % (lookback, "；".join(errors[-3:])))
