"""适配器公共工具：只负责 HTTP 请求、数值/日期解析和统一错误类型。"""
from __future__ import annotations

import datetime as _dt
import json
import urllib.error
import urllib.request

BEIJING_TZ = _dt.timezone(_dt.timedelta(hours=8), name="Asia/Shanghai")


class AdapterError(RuntimeError):
    """适配器失败（网络、解析、缺少密钥等），由主脚本统一转成 failed / stale 记录。"""


def http_get(url: str, headers: dict | None = None, timeout: int = 25) -> tuple[int, bytes, str]:
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(), resp.geturl()
    except urllib.error.HTTPError as exc:
        body = b""
        try:
            body = exc.read()
        except Exception:
            pass
        raise AdapterError(f"HTTP {exc.code}：{url}") from exc
    except urllib.error.URLError as exc:
        raise AdapterError(f"网络错误：{exc.reason}（{url}）") from exc
    except TimeoutError as exc:
        raise AdapterError(f"请求超时：{url}") from exc


def parse_json_bytes(raw: bytes, url: str):
    text = raw.decode("utf-8-sig", errors="replace").strip()
    if not text:
        raise AdapterError(f"返回内容为空：{url}")
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise AdapterError(f"返回内容不是合法 JSON：{url}（{exc}）") from exc


def num(value):
    """把数字或带千分位的字符串转成 float，失败返回 None。"""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    s = str(value).strip().replace(",", "").replace("，", "").replace("+", "")
    if s in ("", "-", "--", "—", "null", "None"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def iso_now(now: _dt.datetime) -> str:
    return now.astimezone(BEIJING_TZ).replace(microsecond=0).isoformat()


def beijing_today(now: _dt.datetime | None = None) -> _dt.date:
    now = now or _dt.datetime.now(BEIJING_TZ)
    return now.astimezone(BEIJING_TZ).date()
