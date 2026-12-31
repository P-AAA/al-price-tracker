#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""铝价多来源定时抓取脚本（读取 config/sources.json，按 enabled + priority 依次调用适配器）。

设计要点：
- 数据来源全部配置化：config/sources.json 管理来源，adapters/ 下每个来源一个适配器。
- 单一来源失败不影响其他来源；每个来源都会写入一条当天记录（ok / suspect / stale / failed）。
- 防呆：
  1) 新价相对同来源上一条有效价（status=ok）偏离超过 ±15% → suspect，且不覆盖上一条有效值；
  2) 某来源抓取失败但存在历史有效记录 → 沿用上一条有效数据并标 stale；从未成功过 → failed（价格为 null，不伪造）；
  3) 同一天、同 spec、同 category 的不同来源现货均价差异超过阈值 → suspect，提醒人工核对。
- 持久化：
  * 读取已有 data/al_price.json → 按 date+spec+category+market+source 判断更新或追加 → 写回完整数组；
  * 默认永久保留历史记录，不自动删除任何旧记录（config.settings.retention_days=0）；
  * 同一天重复运行只更新当天对应记录，不产生重复；历史日期记录原样保留。
- 仅使用 Python 标准库，不使用 Selenium，不绕过 WAF / 登录 / 验证码。
"""
from __future__ import annotations

import argparse
import datetime as _dt
import importlib
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from adapters.common import AdapterError, BEIJING_TZ, beijing_today, iso_now, num  # noqa: E402

CONFIG_FILE = ROOT / "config" / "sources.json"
DATA_FILE = ROOT / "data" / "al_price.json"

CATEGORY_ORDER = {"期货": 1, "现货": 2, "基准价": 3, "废铝": 4, "钢厂采购价": 5, "其他": 9}
PRICE_FIELDS = ("price", "price_low", "price_high", "price_avg", "change")


def load_json(path: Path, default):
    if not path.exists():
        return default
    text = path.read_text(encoding="utf-8-sig").strip()
    if not text:
        return default
    return json.loads(text)


def atomic_write_json(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def record_key(rec: dict) -> tuple:
    """唯一键：date + spec + category + market + source（与补充要求一致）。"""
    return (
        str(rec.get("date") or ""),
        str(rec.get("spec") or ""),
        str(rec.get("category") or ""),
        str(rec.get("market") or ""),
        str(rec.get("source") or ""),
    )


def source_priority(source: str, sources: list[dict]) -> int:
    for s in sources:
        if source in (s.get("name"), s.get("short_name"), s.get("id")):
            return int(s.get("priority", 50))
    return 50


def normalize_legacy(rec: dict, sources: list[dict]) -> dict:
    """兼容旧版单源记录：补齐 spec/category/market/source_id 等字段（已有字段不覆盖）。"""
    if not isinstance(rec, dict):
        return rec
    out = dict(rec)
    source = str(out.get("source") or "")
    matched = None
    for s in sources:
        if source in (s.get("name"), s.get("short_name"), s.get("id")):
            matched = s
            break
    if matched:
        out["source_id"] = matched.get("id")
        if matched.get("type") == "auto":
            out["source"] = matched.get("name")  # 旧版 "SHFE" 等别名统一为配置中的来源名
            out.setdefault("spec", matched.get("spec"))
            out.setdefault("category", matched.get("category"))
            out.setdefault("market", matched.get("market"))
            out.setdefault("unit", matched.get("unit"))
            out.setdefault("currency", matched.get("currency"))
            out.setdefault("change", None)
    out.setdefault("time", None)
    out.setdefault("data_date", out.get("date"))
    out.setdefault("price_low", None)
    out.setdefault("price_high", None)
    out.setdefault("price_avg", out.get("price"))
    out.setdefault("change", None)
    out.setdefault("contract", None)
    out.setdefault("source_url", "")
    out.setdefault("note", "")
    out.setdefault("status", "ok")
    return out


def last_valid(records: list[dict], cfg: dict, today_str: str):
    """同来源同口径的最近一条有效记录（status=ok，日期不晚于今天）。"""
    key_except_date = (cfg["spec"], cfg["category"], cfg["market"], cfg["name"])
    best = None
    for r in records:
        if (r.get("spec"), r.get("category"), r.get("market"), r.get("source")) != key_except_date:
            continue
        if r.get("status") != "ok":
            continue
        if num(r.get("price_avg")) is None and num(r.get("price")) is None:
            continue
        if str(r.get("date") or "") > today_str:
            continue
        if best is None or str(r.get("date") or "") >= str(best.get("date") or ""):
            best = r
    return best


def price_of(rec: dict):
    v = num(rec.get("price_avg"))
    return v if v is not None else num(rec.get("price"))


def build_record(cfg: dict, candidate: dict, today_str: str, fetched_at: str, status=None, note_suffix=""):
    avg = num(candidate.get("price_avg"))
    price = num(candidate.get("price"))
    if avg is None and price is not None:
        avg = price
    if price is None and avg is not None:
        price = avg
    note = str(candidate.get("note") or "").strip()
    if note_suffix:
        note = (note + "；" if note else "") + note_suffix
    rec = {
        "date": today_str,
        "time": candidate.get("time"),
        "data_date": candidate.get("data_date") or today_str,
        "spec": cfg["spec"],
        "category": cfg["category"],
        "market": cfg["market"],
        "source": cfg["name"],
        "source_id": cfg["id"],
        "source_url": candidate.get("source_url") or cfg.get("homepage") or "",
        "contract": candidate.get("contract"),
        "price": price,
        "price_low": candidate.get("price_low"),
        "price_high": candidate.get("price_high"),
        "price_avg": avg,
        "change": num(candidate.get("change")),
        "unit": candidate.get("unit") or cfg.get("unit"),
        "currency": candidate.get("currency") or cfg.get("currency"),
        "fetched_at": fetched_at,
        "status": status or "ok",
        "note": note,
    }
    for opt in ("price_field", "open_interest", "volume"):
        if opt in candidate:
            rec[opt] = candidate[opt]
    return rec


def carry_record(cfg: dict, last_ok: dict, today_str: str, fetched_at: str, reason: str, status: str):
    """沿用上一条有效数据（stale）。source_url / 合约等都保留上一条有效记录里的可追溯信息。"""
    return {
        "date": today_str,
        "time": last_ok.get("time"),
        "data_date": last_ok.get("data_date") or last_ok.get("date"),
        "spec": cfg["spec"],
        "category": cfg["category"],
        "market": cfg["market"],
        "source": cfg["name"],
        "source_id": cfg["id"],
        "source_url": last_ok.get("source_url") or cfg.get("homepage") or "",
        "contract": last_ok.get("contract"),
        "price": last_ok.get("price"),
        "price_low": last_ok.get("price_low"),
        "price_high": last_ok.get("price_high"),
        "price_avg": last_ok.get("price_avg", last_ok.get("price")),
        "change": last_ok.get("change"),
        "unit": last_ok.get("unit") or cfg.get("unit"),
        "currency": last_ok.get("currency") or cfg.get("currency"),
        "fetched_at": fetched_at,
        "status": status,
        "note": f"抓取失败，沿用上次有效数据（{last_ok.get('data_date') or last_ok.get('date')}）；原因：{reason}",
    }


def failed_record(cfg: dict, today_str: str, fetched_at: str, reason: str):
    return {
        "date": today_str,
        "time": None,
        "data_date": None,
        "spec": cfg["spec"],
        "category": cfg["category"],
        "market": cfg["market"],
        "source": cfg["name"],
        "source_id": cfg["id"],
        "source_url": cfg.get("homepage") or "",
        "contract": None,
        "price": None,
        "price_low": None,
        "price_high": None,
        "price_avg": None,
        "change": None,
        "unit": cfg.get("unit"),
        "currency": cfg.get("currency"),
        "fetched_at": fetched_at,
        "status": "failed",
        "note": f"抓取失败且无历史有效数据，不伪造价格；原因：{reason}",
    }


def upsert(records: list[dict], rec: dict):
    key = record_key(rec)
    for i, old in enumerate(records):
        if record_key(old) == key:
            records[i] = rec
            return "updated"
    records.append(rec)
    return "appended"


def sort_records(records: list[dict], sources: list[dict]):
    def key(r):
        return (
            str(r.get("date") or ""),
            source_priority(str(r.get("source") or ""), sources),
            str(r.get("source") or ""),
            str(r.get("market") or ""),
            str(r.get("spec") or ""),
            str(r.get("category") or ""),
        )
    records.sort(key=key)


def cross_source_check(records: list[dict], today_str: str, threshold: float, sources: list[dict]):
    """同一天、同 spec、同 category 的不同来源现货均价差异超阈值 → suspect。"""
    groups: dict[tuple, list[dict]] = {}
    for r in records:
        if r.get("date") != today_str or r.get("origin") == "manual":
            continue
        groups.setdefault((r.get("spec"), r.get("category")), []).append(r)

    for (spec, category), items in groups.items():
        valid = [r for r in items if r.get("status") in ("ok", "suspect") and price_of(r)]
        distinct_sources = {r.get("source") for r in valid}
        if len(distinct_sources) < 2:
            continue
        vals = [(price_of(r), r) for r in valid]
        lo = min(vals, key=lambda x: x[0])
        hi = max(vals, key=lambda x: x[0])
        if lo[0] <= 0:
            continue
        spread = (hi[0] - lo[0]) / lo[0]
        if spread > threshold:
            detail = (f"同日同类别多来源价差 {spread * 100:.1f}% 超过阈值 {threshold * 100:.0f}%"
                      f"（{lo[1].get('source')} {lo[0]:g} vs {hi[1].get('source')} {hi[0]:g}），请人工核对")
            print(f"[WARN] {today_str} {spec}/{category}: {detail}")
            for _, r in vals:
                if r.get("status") == "ok":
                    r["status"] = "suspect"
                r["note"] = (r.get("note") + "；" if r.get("note") else "") + detail


def build_last_run(today_str: str, fetched_at: str, trigger: str, auto_sources: list[dict],
                   today_results: list[dict], actions: dict, total_records: int):
    """生成本次运行摘要 data/last_run.json（供看板展示刷新结果与各来源状态）。"""
    now = _dt.datetime.now(BEIJING_TZ)
    sources = []
    for r in today_results:
        sources.append({
            "source_id": r.get("source_id") or "",
            "source": r.get("source") or "",
            "spec": r.get("spec") or "",
            "category": r.get("category") or "",
            "market": r.get("market") or "",
            "status": r.get("status") or "failed",
            "price_avg": r.get("price_avg"),
            "price_low": r.get("price_low"),
            "price_high": r.get("price_high"),
            "change": r.get("change"),
            "data_date": r.get("data_date"),
            "unit": r.get("unit"),
            "source_url": r.get("source_url") or "",
            "note": r.get("note") or "",
        })
    counts = {"ok": 0, "suspect": 0, "stale": 0, "failed": 0}
    for r in today_results:
        st = r.get("status") or "failed"
        counts[st] = counts.get(st, 0) + 1
    if counts["failed"] == 0 and counts["stale"] == 0:
        run_status = "success"
    elif counts["failed"] == len(today_results) and len(today_results) > 0:
        run_status = "failed"
    else:
        run_status = "partial"
    run_id = os.environ.get("GITHUB_RUN_ID", "")
    server = os.environ.get("GITHUB_SERVER_URL", "https://github.com")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    run_url = f"{server}/{repo}/actions/runs/{run_id}" if (run_id and repo) else ""
    return {
        "date": today_str,
        "trigger": trigger,
        "run_id": run_id,
        "run_url": run_url,
        "started_at": fetched_at,
        "finished_at": iso_now(now),
        "status": run_status,
        "summary": {
            "auto_sources": len(auto_sources),
            "new_records": actions.get("appended", 0),
            "duplicate_records": actions.get("updated", 0),
            "failed_sources": counts.get("failed", 0),
            "stale_sources": counts.get("stale", 0),
            "suspect_sources": counts.get("suspect", 0),
            "ok_sources": counts.get("ok", 0),
            "total_records": total_records,
        },
        "sources": sources,
    }


def run(today: _dt.date, data_file: Path, dry_run: bool = False, last_run_file: Path | None = None):
    now = _dt.datetime.now(BEIJING_TZ)
    fetched_at = iso_now(now)
    today_str = today.isoformat()
    cfg_all = load_json(CONFIG_FILE, {})
    settings = cfg_all.get("settings") or {}
    sources = [s for s in (cfg_all.get("sources") or []) if isinstance(s, dict)]
    timeout = int(settings.get("request_timeout_sec", 25))
    user_agent = settings.get("user_agent", "Mozilla/5.0")
    dev_threshold = float(settings.get("deviation_threshold", 0.15))
    cross_threshold = float(settings.get("cross_source_threshold", 0.10))

    existing = load_json(data_file, [])
    if not isinstance(existing, list):
        raise SystemExit(f"{data_file} 不是 JSON 数组，拒绝覆盖，请先人工检查")
    records = [normalize_legacy(r, sources) for r in existing]
    before_count = len(records)

    auto_sources = [s for s in sources if s.get("type", "auto") == "auto" and s.get("enabled", True)]
    auto_sources.sort(key=lambda s: int(s.get("priority", 50)))

    today_results = []
    for cfg in auto_sources:
        adapter_name = cfg.get("adapter") or ""
        candidates = []
        err = None
        try:
            if not adapter_name:
                raise AdapterError("未配置 adapter")
            adapter = importlib.import_module(adapter_name)
            ctx = {"today": today, "now": now, "timeout": timeout, "user_agent": user_agent, "config": cfg_all}
            candidates = adapter.fetch(cfg, ctx) or []
            if not candidates:
                raise AdapterError("适配器未返回任何数据")
        except Exception as exc:  # noqa: BLE001
            err = f"{type(exc).__name__}: {exc}" if not isinstance(exc, AdapterError) else str(exc)
            candidates = []

        if err:
            print(f"[FAIL] {cfg.get('name')}: {err}")
            prev = last_valid(records, cfg, today_str)
            if prev:
                rec = carry_record(cfg, prev, today_str, fetched_at, err, "stale")
            else:
                rec = failed_record(cfg, today_str, fetched_at, err)
            today_results.append(rec)
            continue

        for cand in candidates:
            prev = last_valid(records, cfg, today_str)
            status = "ok"
            suffix = ""
            new_price = num(cand.get("price_avg"))
            if new_price is None:
                new_price = num(cand.get("price"))
            old_price = price_of(prev) if prev else None
            if new_price and old_price and old_price > 0:
                deviation = abs(new_price - old_price) / old_price
                if deviation > dev_threshold:
                    status = "suspect"
                    suffix = (f"相对上次有效价 {old_price:g} 偏离 {deviation * 100:.1f}% 超过 ±{dev_threshold * 100:.0f}%，"
                              f"标记存疑且不作为后续有效基准")
            rec = build_record(cfg, cand, today_str, fetched_at, status=status, note_suffix=suffix)
            print(f"[{status.upper()}] {cfg.get('name')}: {rec['price_avg']} {rec['unit']} 数据日期 {rec['data_date']}")
            today_results.append(rec)

    actions = {"appended": 0, "updated": 0}
    for rec in today_results:
        act = upsert(records, rec)
        actions[act] += 1

    # 同 spec + 同 category 多来源价差检查（只针对当天记录）
    cross_source_check(records, today_str, cross_threshold, sources)

    sort_records(records, sources)

    statuses = {}
    for r in today_results:
        statuses[r.get("status")] = statuses.get(r.get("status"), 0) + 1
    trigger = os.environ.get("FETCH_TRIGGER", "schedule")
    last_run = build_last_run(today_str, fetched_at, trigger, auto_sources, today_results, actions, len(records))
    print(f"[SUMMARY] {today_str} 自动来源 {len(auto_sources)} 个；写入 {len(today_results)} 条"
          f"（新增 {actions['appended']}，重复更新 {actions['updated']}）；状态分布 {statuses}；"
          f"失败来源 {last_run['summary']['failed_sources']} 个；历史记录 {before_count} → {len(records)} 条（永久保留，不自动删除）")

    if dry_run:
        print("[DRY-RUN] 未写入文件")
        return 0
    atomic_write_json(data_file, records)
    if last_run_file is not None:
        atomic_write_json(last_run_file, last_run)
    return 0


def main():
    parser = argparse.ArgumentParser(description="铝价多来源抓取脚本")
    parser.add_argument("--dry-run", action="store_true", help="只抓取与打印结果，不写入 data/al_price.json")
    parser.add_argument("--data-file", default=str(DATA_FILE), help="数据文件路径（默认 data/al_price.json）")
    parser.add_argument("--date", default="", help="覆盖运行日期 YYYY-MM-DD（仅调试用）")
    parser.add_argument("--last-run-file", default=str(ROOT / "data" / "last_run.json"), help="运行摘要文件路径")
    args = parser.parse_args()
    if args.date:
        today = _dt.date.fromisoformat(args.date)
    else:
        today = beijing_today()
    return run(today, Path(args.data_file), dry_run=args.dry_run, last_run_file=Path(args.last_run_file))


if __name__ == "__main__":
    raise SystemExit(main())
