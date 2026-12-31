#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""铝价历史数据补抓（SHFE 官方日行情逐日补抓；CCMN/MetalCharts 如实报告能力边界）。

特点：
- 按日期范围逐日抓取，周末及交易所无数据日期记为 non_trading / no_data，不算失败；
- 复用 adapters.shfe 的主力合约选择与结算价优先、收盘价回退规则；
- 不覆盖已有有效记录（同 date+spec+category+market+source 且已有有效价格时跳过）；
- 写入前自动备份 data/al_price.json 到 data/backups/；
- 生成报告（dry-run 与正式运行均可输出）；
- 只修改自动抓取文件 data/al_price.json，绝不修改 data/manual_prices.json。
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from adapters.common import BEIJING_TZ, AdapterError, iso_now, num  # noqa: E402
from adapters import shfe as shfe_adapter  # noqa: E402
from scripts.fetch_price import (  # noqa: E402
    CONFIG_FILE,
    DATA_FILE,
    build_record,
    load_json,
    normalize_legacy,
    price_of,
    record_key,
    sort_records,
)

MANUAL_FILE = ROOT / "data" / "manual_prices.json"
SHA = lambda p: hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else ""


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


def curl_get(url: str, headers: dict, timeout: int = 25) -> tuple[int, bytes]:
    """使用 curl 请求 SHFE（交易所对部分 TLS 客户端指纹会返回 503）。"""
    cmd = ["curl", "-sS", "--max-time", str(timeout), "-w", "\n__AL_HTTP__%{http_code}"]
    for k, v in headers.items():
        cmd += ["-H", f"{k}: {v}"]
    cmd.append(url)
    proc = subprocess.run(cmd, capture_output=True, timeout=timeout + 5)
    raw = proc.stdout or b""
    marker = b"__AL_HTTP__"
    idx = raw.rfind(marker)
    if idx < 0:
        raise AdapterError(f"curl 请求失败（exit {proc.returncode}）：{proc.stderr.decode('utf-8', 'replace')[:120]}")
    code_text = raw[idx + len(marker):].strip().decode("ascii", "replace")
    body = raw[:idx]
    if body.endswith(b"\n"):
        body = body[:-1]
    try:
        code = int(code_text)
    except ValueError as exc:
        raise AdapterError(f"curl 返回状态无法解析：{code_text[:30]}") from exc
    return code, body


def fetch_shfe_day(cfg: dict, day: _dt.date, ctx: dict):
    opts = cfg.get("options") or {}
    url = opts.get("dat_url_template", "https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{yyyymmdd}.dat").format(
        yyyymmdd=day.strftime("%Y%m%d")
    )
    headers = {
        "User-Agent": ctx.get("user_agent", "Mozilla/5.0"),
        "Referer": opts.get("referer", "https://www.shfe.com.cn/"),
        "Accept": "application/json,text/plain,*/*",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    code, raw, last_err = 0, b"", ""
    for attempt in range(3):
        try:
            code, raw = curl_get(url, headers, timeout=ctx.get("timeout", 25))
            if code < 500 and code != 403:
                break
            last_err = f"HTTP {code}"
        except Exception as exc:  # noqa: BLE001
            code, raw, last_err = 0, b"", f"{type(exc).__name__}: {exc}"
        if attempt < 2:
            import time as _time
            _time.sleep(1.5 * (attempt + 1))
    if code == 0:
        return "failed", None, url, f"请求失败（已重试 3 次）：{last_err}"
    if code == 404:
        return "no_data", None, url, "接口返回 404（非交易日或当日无行情文件），跳过且不记为失败"
    if code >= 500 or code == 403:
        return "failed", None, url, f"HTTP {code}"
    if code != 200:
        return "no_data", None, url, f"HTTP {code}（无可用行情）"
    try:
        payload = json.loads(raw.decode("utf-8-sig", errors="replace"))
    except Exception:  # noqa: BLE001
        return "no_data", None, url, "返回非 JSON（非交易日或暂无行情）"
    try:
        rec = shfe_adapter._parse_payload(payload, url, day)  # noqa: SLF001
    except AdapterError as exc:
        msg = str(exc)
        if "尚无结算价/收盘价" in msg or "缺少 o_curinstrument" in msg:
            return "no_data", None, url, msg
        return "failed", None, url, msg
    # 防止把其他交易日的数据记到错误日期
    if rec.get("data_date") and rec["data_date"] != day.isoformat():
        return "no_data", None, url, f"返回数据日期 {rec.get('data_date')} 与请求日期不一致，已跳过"
    return "success", rec, url, ""


def valid_existing(rec: dict) -> bool:
    return (str(rec.get("status") or "").lower() in ("ok", "suspect") and price_of(rec) is not None and price_of(rec) > 0)


def main():
    parser = argparse.ArgumentParser(description="铝价历史数据补抓（dry-run 优先）")
    parser.add_argument("--start", required=True, help="开始日期 YYYY-MM-DD")
    parser.add_argument("--end", required=True, help="结束日期 YYYY-MM-DD")
    parser.add_argument("--sources", default="shfe_al", help="逗号分隔来源 id：shfe_al,ccmn_a00,metalcharts_ali")
    parser.add_argument("--dry-run", action="store_true", help="只预演并输出报告，不写入 data/al_price.json")
    parser.add_argument("--data-file", default=str(DATA_FILE))
    parser.add_argument("--report", default="", help="报告 JSON 输出路径")
    parser.add_argument("--summary", default="", help="看板读取的最新补抓摘要输出路径")
    parser.add_argument("--backup-dir", default=str(ROOT / "data" / "backups"))
    parser.add_argument("--timeout", type=int, default=25)
    args = parser.parse_args()

    try:
        start = _dt.date.fromisoformat(args.start)
        end = _dt.date.fromisoformat(args.end)
    except ValueError as exc:
        raise SystemExit(f"日期格式错误：{exc}")
    if start > end:
        raise SystemExit("开始日期不能晚于结束日期")
    if (end - start).days > 366:
        raise SystemExit("单次补抓范围最多 366 天")

    requested = [s.strip() for s in args.sources.split(",") if s.strip()]
    cfg_all = load_json(CONFIG_FILE, {})
    settings = cfg_all.get("settings") or {}
    sources = [s for s in (cfg_all.get("sources") or []) if isinstance(s, dict)]
    by_id = {s.get("id"): s for s in sources}
    timeout = args.timeout or int(settings.get("request_timeout_sec", 25))
    user_agent = settings.get("user_agent", "Mozilla/5.0")

    data_file = Path(args.data_file)
    manual_file = MANUAL_FILE
    before_manual_sha = SHA(manual_file)
    before_data_sha = SHA(data_file)
    existing_raw = load_json(data_file, [])
    if not isinstance(existing_raw, list):
        raise SystemExit(f"{data_file} 不是 JSON 数组，拒绝覆盖")
    records = [normalize_legacy(r, sources) for r in existing_raw]
    before_count = len(records)

    now = _dt.datetime.now(BEIJING_TZ)
    fetched_at = iso_now(now)
    results = []
    source_reports = []
    actions = {"appended": 0, "updated": 0, "duplicates": 0, "invalid": 0}
    touched_auto = False

    for sid in requested:
        cfg = by_id.get(sid)
        if not cfg:
            source_reports.append({"id": sid, "name": sid, "capability": "unknown", "status": "failed", "reason": "未知来源 id"})
            continue
        name = cfg.get("name") or sid
        if sid == "ccmn_a00":
            source_reports.append({
                "id": sid, "name": name, "capability": "unsupported", "status": "unsupported",
                "reason": "CCMN 公开首页仅提供当前挂牌数据；历史价格接口 /shop/historyData/* 实测返回“您好!请登录账号”，需登录，未绕过登录或验证码，因此不支持历史补抓，保留当前每日自动抓取。",
                "tested_at": fetched_at,
            })
            results.append({"date": "", "source": name, "source_id": sid, "status": "unsupported", "note": source_reports[-1]["reason"]})
            continue
        if sid == "metalcharts_ali":
            key_present = bool((os.environ.get("METALCHARTS_API_KEY") or "").strip())
            if not key_present:
                source_reports.append({
                    "id": sid, "name": name, "capability": "limited", "status": "limited",
                    "reason": "MetalCharts 文档提供 /v1/history/{symbol} 历史接口（支持 range 或 start/end；免费 key 仅近 30 天日线，更长需 Starter 及以上），但当前未配置 METALCHARTS_API_KEY，无法调用，未补抓、不生成虚假数据。",
                    "tested_at": fetched_at,
                })
                results.append({"date": "", "source": name, "source_id": sid, "status": "limited", "note": source_reports[-1]["reason"]})
            else:
                source_reports.append({
                    "id": sid, "name": name, "capability": "limited", "status": "limited",
                    "reason": "检测到 METALCHARTS_API_KEY，但本次补抓脚本未启用付费历史接口解析（需按 key 套餐验证返回格式），未写入任何数据。",
                    "tested_at": fetched_at,
                })
                results.append({"date": "", "source": name, "source_id": sid, "status": "limited", "note": source_reports[-1]["reason"]})
            continue

        if sid != "shfe_al":
            source_reports.append({"id": sid, "name": name, "capability": "unsupported", "status": "unsupported", "reason": "该来源未提供已验证的公开历史补抓实现"})
            results.append({"date": "", "source": name, "source_id": sid, "status": "unsupported", "note": "该来源未提供已验证的公开历史补抓实现"})
            continue

        # SHFE 逐日补抓
        rep = {
            "id": sid, "name": name, "capability": "supported", "status": "completed",
            "requested": True, "total_calendar_days": 0, "trading_days_tested": 0,
            "success": 0, "no_data": 0, "failed": 0, "non_trading": 0,
            "appended": 0, "updated": 0, "duplicates": 0, "invalid": 0,
            "first_date": start.isoformat(), "last_date": end.isoformat(),
        }
        day = start
        while day <= end:
            rep["total_calendar_days"] += 1
            ds = day.isoformat()
            if day.weekday() >= 5:
                rep["non_trading"] += 1
                results.append({"date": ds, "source": name, "source_id": sid, "status": "non_trading", "note": "周末，自动跳过（非交易日）"})
                day += _dt.timedelta(days=1)
                continue
            rep["trading_days_tested"] += 1
            ctx = {"today": day, "now": now, "timeout": timeout, "user_agent": user_agent, "config": cfg_all}
            status, cand, url, err = fetch_shfe_day(cfg, day, ctx)
            time.sleep(0.4)
            if status in ("no_data", "failed"):
                rep[status] += 1
                results.append({
                    "date": ds, "source": name, "source_id": sid, "status": status,
                    "spec": cfg.get("spec"), "category": cfg.get("category"), "market": cfg.get("market"),
                    "unit": cfg.get("unit"), "source_url": url, "note": err,
                })
                day += _dt.timedelta(days=1)
                continue
            rec = build_record(cfg, cand, ds, fetched_at, status="ok", note_suffix="历史补抓（SHFE 官方日行情）")
            rec["date"] = ds
            rec["data_date"] = cand.get("data_date") or ds
            rec["status"] = "ok"
            key = record_key(rec)
            old_idx = next((i for i, old in enumerate(records) if record_key(old) == key), None)
            if old_idx is not None and valid_existing(records[old_idx]):
                rep["duplicates"] += 1
                actions["duplicates"] += 1
                results.append({
                    "date": ds, "source": name, "source_id": sid, "status": "duplicate",
                    "spec": rec["spec"], "category": rec["category"], "market": rec["market"], "unit": rec["unit"],
                    "price": rec["price"], "price_avg": rec["price_avg"], "change": rec["change"],
                    "contract": rec["contract"], "volume": rec.get("volume"), "open_interest": rec.get("open_interest"),
                    "source_url": rec["source_url"], "note": "同日同来源已有有效记录，按去重规则保留原记录、不覆盖",
                })
                day += _dt.timedelta(days=1)
                continue
            if old_idx is not None:
                records[old_idx] = rec
                rep["updated"] += 1
                actions["updated"] += 1
                touched_auto = True
                act = "updated"
            else:
                records.append(rec)
                rep["appended"] += 1
                actions["appended"] += 1
                touched_auto = True
                act = "appended"
            rep["success"] += 1
            results.append({
                "date": ds, "source": name, "source_id": sid, "status": "success", "action": act,
                "spec": rec["spec"], "category": rec["category"], "market": rec["market"], "unit": rec["unit"],
                "price": rec["price"], "price_avg": rec["price_avg"], "change": rec["change"],
                "contract": rec["contract"], "volume": rec.get("volume"), "open_interest": rec.get("open_interest"),
                "source_url": rec["source_url"], "note": rec["note"],
            })
            day += _dt.timedelta(days=1)
        source_reports.append(rep)

    sort_records(records, sources)
    after_count = len(records)

    # 完整性检查
    old_keys = {record_key(r): r for r in [normalize_legacy(x, sources) for x in existing_raw]}
    preserved = 0
    overwritten_valid = 0
    for k, old in old_keys.items():
        new = next((r for r in records if record_key(r) == k), None)
        if new is None:
            continue
        if valid_existing(old):
            if price_of(new) == price_of(old) and str(new.get("data_date")) == str(old.get("data_date")):
                preserved += 1
            else:
                overwritten_valid += 1
    after_manual_sha = SHA(manual_file)
    report = {
        "version": 1,
        "generated_at": fetched_at,
        "dry_run": bool(args.dry_run),
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "requested_sources": requested,
        "sources": source_reports,
        "summary": {
            "appended": actions["appended"],
            "updated": actions["updated"],
            "duplicates": actions["duplicates"],
            "invalid": overwritten_valid,
            "success_days": sum(1 for r in results if r.get("status") == "success"),
            "no_data_days": sum(1 for r in results if r.get("status") == "no_data"),
            "failed_days": sum(1 for r in results if r.get("status") == "failed"),
            "non_trading_days": sum(1 for r in results if r.get("status") == "non_trading"),
            "unsupported_sources": sum(1 for s in source_reports if s.get("status") in ("unsupported", "limited")),
        },
        "before": {"auto_count": before_count, "manual_count": len(load_json(manual_file, [])), "al_price_sha256": before_data_sha, "manual_sha256": before_manual_sha},
        "after": {"auto_count": after_count, "manual_count": len(load_json(manual_file, []))},
        "integrity": {
            "manual_unchanged": before_manual_sha == after_manual_sha,
            "existing_valid_preserved": overwritten_valid == 0 and preserved == len([1 for r in existing_raw if valid_existing(normalize_legacy(r, sources))]),
            "existing_valid_preserved_count": preserved,
            "overwritten_valid_count": overwritten_valid,
            "al_price_sha256_after": before_data_sha,
            "manual_sha256_after": after_manual_sha,
        },
        "results": results,
    }

    backup_path = ""
    if not args.dry_run:
        if touched_auto:
            backup_dir = Path(args.backup_dir)
            backup_dir.mkdir(parents=True, exist_ok=True)
            ts = now.strftime("%Y%m%d_%H%M%S")
            backup_path = str(backup_dir / f"al_price_before_backfill_{ts}.json")
            if data_file.exists():
                shutil.copy2(data_file, backup_path)
            atomic_write_json(data_file, records)
        report["after"]["al_price_sha256"] = SHA(data_file)
        report["integrity"]["al_price_sha256_after"] = SHA(data_file)
        report["backup_path"] = backup_path
    else:
        report["after"]["al_price_sha256"] = before_data_sha
        report["integrity"]["al_price_sha256_after"] = before_data_sha
        report["backup_path"] = ""

    # 报告文件（dry-run 也写出报告，不写数据）
    report_path = Path(args.report) if args.report else (Path(args.summary) if args.summary else None)
    if report_path:
        atomic_write_json(report_path, report)
    if args.summary:
        summary = {
            "generated_at": fetched_at,
            "dry_run": bool(args.dry_run),
            "range": report["range"],
            "requested_sources": requested,
            "sources": source_reports,
            "summary": report["summary"],
            "before": report["before"],
            "after": report["after"],
            "integrity": report["integrity"],
            "backup_path": backup_path,
            "results": results,
        }
        atomic_write_json(Path(args.summary), summary)

    print(f"[{'DRY-RUN' if args.dry_run else 'BACKFILL'}] {start} ~ {end} sources={','.join(requested)}")
    for s in source_reports:
        if s.get("capability") == "supported":
            print(f"  {s['name']}: 成功 {s.get('success')} 天，新增 {s.get('appended')}，重复跳过 {s.get('duplicates')}，无数据 {s.get('no_data')}，失败 {s.get('failed')}，非交易日 {s.get('non_trading')}")
        else:
            print(f"  {s['name']}: {s.get('status')} — {s.get('reason','')[:100]}")
    print(f"  记录数 {before_count} -> {after_count}；manual_unchanged={report['integrity']['manual_unchanged']}；existing_valid_preserved={report['integrity']['existing_valid_preserved']}；backup={backup_path or '（dry-run 未写入）'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
