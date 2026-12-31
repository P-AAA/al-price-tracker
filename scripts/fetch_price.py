#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""抓取沪铝期货价格并追加到 data/al_price.json。

主源：上海期货交易所（SHFE）官方行情数据 .dat JSON 接口（沪铝 al，取主力合约结算价）。
备援：MetalCharts 免费 API（symbol=ALI，需 GitHub Secrets 中的 METALCHARTS_API_KEY）。
仅使用 Python 标准库，不依赖第三方包，不绕过任何 WAF / 登录 / 反爬限制。
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

# ---------------------------------------------------------------------------
# 配置
# ---------------------------------------------------------------------------
ROOT = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT / "data" / "al_price.json"

# SHFE 官方日行情 JSON 端点（已验证可用，返回 application/json）。
# 可通过环境变量 SHFE_KX_BASE_URL 覆盖为镜像/自建代理地址（同样返回同结构 JSON）。
SHFE_KX_BASE_URL = os.environ.get(
    "SHFE_KX_BASE_URL", "https://www.shfe.com.cn/data/tradedata/future/dailydata"
).rstrip("/")
SHFE_MAX_LOOKBACK_DAYS = int(os.environ.get("SHFE_LOOKBACK_DAYS", "12"))

# MetalCharts 免费 API：铝 symbol=ALI。未配置 key 时跳过备援。
METALCHARTS_URL = os.environ.get(
    "METALCHARTS_URL", "https://api.metalcharts.org/v1/prices?symbols=ALI"
)
METALCHARTS_SYMBOL = "ALI"

DEVIATION_THRESHOLD = 0.15  # 相对前一日有效价格偏离超过 ±15% 标记 suspect
RETENTION_DAYS = 90  # 保留最近 90 天
HTTP_TIMEOUT = 25

BJ_TZ = timezone(timedelta(hours=8))

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Referer": "https://www.shfe.com.cn/",
    "Accept": "application/json,text/plain,*/*",
}


# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------
def to_float(value) -> float | None:
    """把 SHFE 返回的字符串/数字安全转为 float，空串或非法值返回 None。"""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(",", "")
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def http_get_json(url: str, headers: dict | None = None, timeout: int = HTTP_TIMEOUT):
    """GET 一个 JSON 端点，返回 (parsed_json | None, error_message | None)。"""
    req = urllib.request.Request(url, headers=headers or HEADERS, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(8 * 1024 * 1024)
            charset = resp.headers.get_content_charset() or "utf-8"
            text = raw.decode(charset, errors="replace")
    except urllib.error.HTTPError as exc:
        return None, f"HTTP {exc.code}"
    except urllib.error.URLError as exc:
        return None, f"URLError: {exc.reason}"
    except TimeoutError:
        return None, "Timeout"
    except Exception as exc:  # noqa: BLE001 - 网络层兜底，记录失败原因
        return None, f"{type(exc).__name__}: {exc}"

    try:
        return json.loads(text), None
    except json.JSONDecodeError:
        preview = text.strip()[:80].replace("\n", " ")
        return None, f"Not JSON: {preview}"


# ---------------------------------------------------------------------------
# 数据源 1：SHFE 官方行情
# ---------------------------------------------------------------------------
def parse_shfe_payload(payload: dict, url: str, requested_date: str):
    """从 SHFE kx .dat JSON 中提取沪铝主力合约的结算价/收盘价。

    SHFE 字段（o_curinstrument 数组内每条合约）：
      PRODUCTGROUPID  品种代码，铝为 "al"
      PRODUCTID       品种标识，铝为 "al_f"
      DELIVERYMONTH   交割月份，如 "2703"；"小计" 行为汇总行需排除
      OPENINTEREST    持仓量
      VOLUME          成交量
      SETTLEMENTPRICE 结算价（元/吨），收盘后才有值
      CLOSEPRICE      收盘价（元/吨），收盘后才有值
      PRESETTLEMENTPRICE 昨结算价
      report_date     行情日期 YYYYMMDD
    """
    if not isinstance(payload, dict):
        return None, "payload is not a JSON object"

    rows = payload.get("o_curinstrument")
    if not isinstance(rows, list):
        return None, "missing o_curinstrument"

    candidates = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        if str(row.get("PRODUCTGROUPID", "")).lower() != "al":
            continue
        if str(row.get("PRODUCTID", "")).lower() != "al_f":
            continue
        month = str(row.get("DELIVERYMONTH", "")).strip()
        if not month.isdigit() or len(month) != 4:  # 排除“小计”等汇总行
            continue

        settlement = to_float(row.get("SETTLEMENTPRICE"))
        close = to_float(row.get("CLOSEPRICE"))
        if settlement and settlement > 0:
            price, price_field = settlement, "SETTLEMENTPRICE"
        elif close and close > 0:
            price, price_field = close, "CLOSEPRICE"
        else:
            continue  # 盘中快照：尚未产生结算价/收盘价

        candidates.append(
            {
                "contract": f"al{month}",
                "price": price,
                "price_field": price_field,
                "open_interest": to_float(row.get("OPENINTEREST")) or 0.0,
                "volume": to_float(row.get("VOLUME")) or 0.0,
            }
        )

    if not candidates:
        return None, "al contracts have no settlement/close price yet"

    # 主力合约：持仓量最大；持仓量相同则取成交量最大
    main = max(candidates, key=lambda c: (c["open_interest"], c["volume"], c["contract"]))

    raw_date = str(payload.get("report_date") or requested_date).strip()
    try:
        data_date = datetime.strptime(raw_date[:8], "%Y%m%d").date().isoformat()
    except ValueError:
        data_date = requested_date

    return (
        {
            "price": round(main["price"], 2),
            "source": "SHFE",
            "source_url": url,
            "contract": main["contract"],
            "data_date": data_date,
            "price_field": main["price_field"],
            "open_interest": main["open_interest"],
            "volume": main["volume"],
            "currency": "CNY",
            "unit": "元/吨",
            "data_update_time": str(payload.get("update_date") or ""),
        },
        None,
    )


def fetch_shfe(today: date):
    """从今天往前找最近一个有结算价/收盘价的 SHFE 交易日。"""
    errors = []
    for offset in range(0, SHFE_MAX_LOOKBACK_DAYS + 1):
        day = today - timedelta(days=offset)
        if day.weekday() >= 5:  # 周六、周日不请求
            continue
        ymd = day.strftime("%Y%m%d")
        url = f"{SHFE_KX_BASE_URL}/kx{ymd}.dat"
        payload, err = http_get_json(url)
        if err:
            errors.append(f"{ymd}: {err}")
            continue
        result, perr = parse_shfe_payload(payload, url, day.isoformat())
        if perr:
            errors.append(f"{ymd}: {perr}")
            continue
        return result, errors
    return None, errors


# ---------------------------------------------------------------------------
# 数据源 2：MetalCharts（备援，需要 API Key）
# ---------------------------------------------------------------------------
def fetch_metalcharts():
    """调用 MetalCharts /v1/prices?symbols=ALI，返回标准候选字典或 (None, 原因)。"""
    api_key = (os.environ.get("METALCHARTS_API_KEY") or "").strip()
    if not api_key:
        return None, "METALCHARTS_API_KEY not configured"

    headers = dict(HEADERS)
    headers["Authorization"] = f"Bearer {api_key}"
    headers["Referer"] = "https://metalcharts.org/"
    payload, err = http_get_json(METALCHARTS_URL, headers=headers)
    if err:
        return None, err
    if not isinstance(payload, dict):
        return None, "payload is not a JSON object"
    if payload.get("success") is False:
        return None, f"success=false: {str(payload.get('error') or payload.get('message') or '')[:120]}"

    data = payload.get("data")
    if not isinstance(data, dict):
        return None, "missing data object"
    row = data.get(METALCHARTS_SYMBOL)
    if not isinstance(row, dict):
        return None, f"symbol {METALCHARTS_SYMBOL} not present"

    price = to_float(row.get("price"))
    if price is None or price <= 0:
        return None, "invalid ALI price"

    ts = str(row.get("timestamp") or payload.get("timestamp") or "")
    data_date = None
    if ts:
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            data_date = dt.astimezone(BJ_TZ).date().isoformat()
        except ValueError:
            data_date = ts[:10] if len(ts) >= 10 else None

    return (
        {
            "price": round(price, 2),
            "source": "MetalCharts",
            "source_url": METALCHARTS_URL,
            "contract": METALCHARTS_SYMBOL,
            "data_date": data_date,
            "price_field": "price",
            "open_interest": None,
            "volume": None,
            "currency": str(payload.get("currency") or row.get("currency") or "USD"),
            "unit": str(row.get("unit") or payload.get("unit") or "mt"),
            "data_update_time": ts,
        },
        None,
    )


# ---------------------------------------------------------------------------
# 记录合并 / 防呆
# ---------------------------------------------------------------------------
def load_records(path: Path) -> list[dict]:
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        return []
    data = json.loads(text)
    if isinstance(data, dict):  # 兼容 {"records": [...]} 结构
        data = data.get("records", [])
    if not isinstance(data, list):
        raise ValueError("al_price.json must be a JSON array")
    return [r for r in data if isinstance(r, dict)]


def is_valid_record(rec: dict) -> bool:
    return rec.get("status") == "ok" and to_float(rec.get("price")) not in (None, 0)


def currency_unit(rec: dict) -> tuple[str, str]:
    return str(rec.get("currency") or "CNY"), str(rec.get("unit") or "元/吨")


def check_deviation(candidate: dict, last_valid: dict | None):
    """返回 (是否 suspect, 偏离比例或 None, 说明或 None)。"""
    if not last_valid:
        return False, None, None
    prev_price = to_float(last_valid.get("price"))
    if not prev_price or prev_price <= 0:
        return False, None, None
    if currency_unit(candidate) != currency_unit(last_valid):
        return (
            False,
            None,
            f"币种/单位与上一有效值不同（{currency_unit(last_valid)} → {currency_unit(candidate)}），跳过 ±15% 偏离检查",
        )
    ratio = (candidate["price"] - prev_price) / prev_price
    if abs(ratio) > DEVIATION_THRESHOLD:
        return (
            True,
            ratio,
            f"价格 {candidate['price']} 相对上一有效价 {prev_price} 偏离 {ratio * 100:+.2f}%，超过 ±15% 阈值，标记 suspect",
        )
    return False, ratio, None


def build_record(candidate: dict, today_iso: str, fetched_at: str, last_valid: dict | None, errors: list[str]):
    status = "ok"
    note_parts = []

    if candidate["data_date"] and candidate["data_date"] != today_iso:
        note_parts.append(f"当日无可用行情，取最近交易日数据（数据日期 {candidate['data_date']}）")

    suspect, ratio, dev_note = check_deviation(candidate, last_valid)
    if suspect:
        status = "suspect"
        note_parts.append(dev_note)
    elif dev_note:
        note_parts.append(dev_note)

    record = {
        "date": today_iso,
        "data_date": candidate.get("data_date"),
        "price": candidate["price"],
        "currency": candidate.get("currency", "CNY"),
        "unit": candidate.get("unit", "元/吨"),
        "source": candidate["source"],
        "source_url": candidate["source_url"],
        "contract": candidate["contract"],
        "price_field": candidate.get("price_field"),
        "open_interest": candidate.get("open_interest"),
        "volume": candidate.get("volume"),
        "fetched_at": fetched_at,
        "status": status,
        "note": "；".join(p for p in note_parts if p),
    }
    if errors:
        record["fallback_errors"] = errors[:6]
    return record


def build_carry_forward(last_valid: dict | None, today_iso: str, fetched_at: str, errors: list[str]) -> dict:
    reason = "；".join(errors[-4:]) if errors else "no data source available"
    if last_valid:
        cur, unit = currency_unit(last_valid)
        return {
            "date": today_iso,
            "data_date": last_valid.get("data_date"),
            "price": last_valid.get("price"),
            "currency": cur,
            "unit": unit,
            "source": last_valid.get("source"),
            "source_url": last_valid.get("source_url"),
            "contract": last_valid.get("contract"),
            "price_field": last_valid.get("price_field"),
            "open_interest": None,
            "volume": None,
            "fetched_at": fetched_at,
            "status": "stale",
            "note": f"主源与备援均失败，沿用上一次有效数据（{last_valid.get('data_date')}）；原因：{reason}"[:600],
        }
    return {
        "date": today_iso,
        "data_date": None,
        "price": None,
        "currency": "CNY",
        "unit": "元/吨",
        "source": "none",
        "source_url": "",
        "contract": "",
        "price_field": None,
        "open_interest": None,
        "volume": None,
        "fetched_at": fetched_at,
        "status": "failed",
        "note": f"主源与备援均失败，且没有可沿用的历史有效数据；原因：{reason}"[:600],
    }


def prune_records(records: list[dict], today: date) -> list[dict]:
    cutoff = (today - timedelta(days=RETENTION_DAYS - 1)).isoformat()
    kept = [r for r in records if str(r.get("date", "")) >= cutoff]
    kept.sort(key=lambda r: str(r.get("date", "")))
    return kept


def write_json_atomic(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.remove(tmp_name)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main() -> int:
    now_bj = datetime.now(BJ_TZ)
    today = now_bj.date()
    today_iso = today.isoformat()
    fetched_at = now_bj.isoformat(timespec="seconds")

    try:
        records = load_records(DATA_FILE)
    except Exception as exc:  # noqa: BLE001
        print(f"[ERROR] 无法读取 {DATA_FILE}: {exc}", file=sys.stderr)
        return 1

    # 上一次有效值：按 date 排序的最近一条 status=ok 记录
    valid_history = sorted(
        (r for r in records if is_valid_record(r)),
        key=lambda r: str(r.get("date", "")),
    )
    # 偏离检查基准：严格早于今天的最近一条有效记录（“前一日有效价格”）
    prev_valid = next(
        (r for r in reversed(valid_history) if str(r.get("date", "")) < today_iso), None
    )
    # 失败兜底沿用值：允许沿用今天稍早运行写入的有效记录
    last_valid = next(
        (r for r in reversed(valid_history) if str(r.get("date", "")) <= today_iso), None
    )

    attempts: list[str] = []
    candidate = None

    shfe_candidate, shfe_errors = fetch_shfe(today)
    if shfe_candidate:
        candidate = shfe_candidate
    else:
        attempts.extend(f"SHFE {e}" for e in shfe_errors[-4:])
        mc_candidate, mc_err = fetch_metalcharts()
        if mc_candidate:
            candidate = mc_candidate
            attempts.append("SHFE failed -> MetalCharts used")
        else:
            attempts.append(f"MetalCharts {mc_err}")

    if candidate:
        record = build_record(candidate, today_iso, fetched_at, prev_valid, attempts)
    else:
        record = build_carry_forward(last_valid, today_iso, fetched_at, attempts)

    # 同一天重复运行：覆盖当天记录，不产生重复日期
    records = [r for r in records if str(r.get("date")) != today_iso]
    records.append(record)
    records = prune_records(records, today)
    write_json_atomic(DATA_FILE, records)

    print(
        json.dumps(
            {
                "date": record["date"],
                "data_date": record["data_date"],
                "price": record["price"],
                "source": record["source"],
                "contract": record["contract"],
                "status": record["status"],
                "note": record.get("note", ""),
                "records_total": len(records),
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
