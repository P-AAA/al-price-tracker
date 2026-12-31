/**
 * 铝价看板「立即刷新」后端代理核心（Cloudflare Worker 兼容；也可由 node-proxy.mjs 本地运行）。
 *
 * 环境变量（均只在服务端）：
 *   GITHUB_TOKEN        必填，GitHub fine-grained PAT：Actions read/write + Contents read（或 classic repo + workflow）
 *   REPO_OWNER          默认 P-AAA
 *   REPO_NAME           默认 al-price-tracker
 *   BRANCH              默认 main
 *   WORKFLOW_FILE       默认 fetch-price.yml
 *   ALLOWED_ORIGINS     逗号分隔，默认 https://p-aaa.github.io,http://localhost:8000,http://127.0.0.1:8000
 *   COOLDOWN_SECONDS    默认 60
 *   GITHUB_API_BASE     默认 https://api.github.com（测试时可指向 mock）
 *   RAW_BASE            默认 https://raw.githubusercontent.com（测试时可指向 mock）
 *   ALLOW_LOCAL         默认 true，允许 http://localhost:* 与 http://127.0.0.1:* 调试来源
 */

const ACTIVE_STATUSES = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
// 同一 isolate 内的快速防抖（跨 isolate 仍由 GitHub 最新运行状态 + 冷却时间兜底）
const dispatchMemory = new Map();

function cfg(env) {
  return {
    token: (env.GITHUB_TOKEN || '').trim(),
    owner: env.REPO_OWNER || 'P-AAA',
    repo: env.REPO_NAME || 'al-price-tracker',
    branch: env.BRANCH || 'main',
    workflow: env.WORKFLOW_FILE || 'fetch-price.yml',
    backfillWorkflow: env.BACKFILL_WORKFLOW_FILE || 'backfill-history.yml',
    apiBase: (env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, ''),
    rawBase: (env.RAW_BASE || 'https://raw.githubusercontent.com').replace(/\/+$/, ''),
    cooldown: Math.max(0, Number(env.COOLDOWN_SECONDS || 60)),
    allowedOrigins: (env.ALLOWED_ORIGINS || 'https://p-aaa.github.io,http://localhost:8000,http://127.0.0.1:8000')
      .split(',').map((s) => s.trim()).filter(Boolean),
    allowLocal: env.ALLOW_LOCAL !== 'false'
  };
}

function corsHeaders(origin, c) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    'Cache-Control': 'no-store',
    'Vary': 'Origin'
  };
  if (!origin) return headers;
  const localOk = c.allowLocal && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (c.allowedOrigins.includes(origin) || localOk) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers || {})
  });
}

function normalizeRun(r) {
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    conclusion: r.conclusion || '',
    html_url: r.html_url || '',
    created_at: r.created_at || '',
    updated_at: r.updated_at || '',
    event: r.event || '',
    run_number: r.run_number,
    display_title: r.display_title || '',
    head_sha: r.head_sha || ''
  };
}

async function github(path, c, fetchImpl, options) {
  const opts = Object.assign({}, options || {});
  opts.headers = Object.assign({
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'al-price-tracker-refresh-proxy'
  }, opts.headers || {});
  if (c.token) opts.headers['Authorization'] = 'Bearer ' + c.token;
  return fetchImpl(c.apiBase + path, opts);
}

async function listRuns(c, fetchImpl, limit, workflowFile) {
  const wf = workflowFile || c.workflow;
  const path = `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/actions/workflows/${encodeURIComponent(wf)}/runs?per_page=${limit || 5}`;
  const resp = await github(path, c, fetchImpl, { method: 'GET' });
  if (!resp.ok) {
    let msg = 'GitHub API HTTP ' + resp.status;
    try { const body = await resp.json(); if (body && body.message) msg = body.message; } catch (e) {}
    const err = new Error(msg); err.status = resp.status; throw err;
  }
  const data = await resp.json();
  return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
}

async function getRun(c, fetchImpl, id) {
  const resp = await github(`/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/actions/runs/${encodeURIComponent(id)}`, c, fetchImpl, { method: 'GET' });
  if (!resp.ok) {
    let msg = 'GitHub API HTTP ' + resp.status;
    try { const body = await resp.json(); if (body && body.message) msg = body.message; } catch (e) {}
    const err = new Error(msg); err.status = resp.status; throw err;
  }
  return resp.json();
}

async function fetchLastRun(c, fetchImpl) {
  try {
    const url = `${c.rawBase}/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/${encodeURIComponent(c.branch)}/data/last_run.json?t=${Date.now()}`;
    const resp = await fetchImpl(url, { headers: { 'Cache-Control': 'no-cache' } });
    if (!resp.ok) return null;
    return await resp.json();
  } catch (e) { return null; }
}

async function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

export async function handleRequest(request, env, fetchImpl) {
  const c = cfg(env || {});
  const f = fetchImpl || fetch;
  const origin = request.headers.get('Origin') || '';
  const cors = corsHeaders(origin, c);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  // 来源校验：浏览器请求必须来自允许的来源
  if (origin) {
    if (!cors['Access-Control-Allow-Origin']) {
      return json({ ok: false, error: 'forbidden_origin', message: '该来源未被允许访问刷新代理' }, 403, cors);
    }
  }

  if (path === '/health' || path === '/') {
    return json({ ok: true, configured: !!c.token, repo: `${c.owner}/${c.repo}`, workflow: c.workflow, backfill_workflow: c.backfillWorkflow, branch: c.branch }, 200, cors);
  }

  if (!c.token) {
    return json({ ok: false, error: 'not_configured', message: '刷新代理未配置 GITHUB_TOKEN 环境变量' }, 503, cors);
  }

  try {
    if (path === '/status' && request.method === 'GET') {
      const runId = url.searchParams.get('run_id');
      const since = url.searchParams.get('since');
      const kind = url.searchParams.get('workflow') === 'backfill' ? 'backfill' : 'fetch';
      const wf = kind === 'backfill' ? c.backfillWorkflow : c.workflow;
      let run = null;
      if (runId) {
        run = normalizeRun(await getRun(c, f, runId));
      } else {
        const runs = await listRuns(c, f, 5, wf);
        if (since) {
          const sinceMs = Date.parse(since);
          const minMs = isNaN(sinceMs) ? 0 : sinceMs - 15000;
          const hit = runs.find((r) => Date.parse(r.created_at || 0) >= minMs && r.event === 'workflow_dispatch');
          run = normalizeRun(hit || null);
        } else {
          run = normalizeRun(runs[0] || null);
        }
      }
      const lastRun = await fetchLastRun(c, f);
      return json({ ok: true, run, last_run: lastRun }, 200, cors);
    }

    if (path === '/refresh' && request.method === 'POST') {
      const key = `${c.owner}/${c.repo}`;
      const now = Date.now();
      const recent = await listRuns(c, f, 3);
      const active = recent.find((r) => ACTIVE_STATUSES.includes(r.status));
      if (active) {
        return json({ ok: false, error: 'already_running', run: normalizeRun(active), message: '已有抓取任务正在运行，已接入其状态，不会重复启动' }, 409, cors);
      }
      const mem = dispatchMemory.get(key) || 0;
      if (c.cooldown > 0 && now - mem < c.cooldown * 1000) {
        return json({ ok: false, error: 'already_running', message: '已有抓取任务正在提交或运行，不会重复启动' }, 409, cors);
      }
      if (c.cooldown > 0 && recent[0] && recent[0].created_at) {
        const age = now - Date.parse(recent[0].created_at);
        if (!isNaN(age) && age >= 0 && age < c.cooldown * 1000) {
          const retry = Math.ceil((c.cooldown * 1000 - age) / 1000);
          return json({ ok: false, error: 'cooldown', retry_after: retry, run: normalizeRun(recent[0]), message: `距上次触发不足 ${c.cooldown} 秒，请 ${retry} 秒后再试` }, 429, cors);
        }
      }
      // 占住防抖窗口，避免并发请求在 run 出现前重复触发
      dispatchMemory.set(key, now);
      const dispatchStart = Date.now();
      const prevIds = new Set(recent.map((r) => r.id));
      const resp = await github(
        `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/actions/workflows/${encodeURIComponent(c.workflow)}/dispatches`,
        c, f,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: c.branch, inputs: { trigger: 'ui' } }) }
      );
      if (!resp.ok) {
        let msg = 'GitHub API HTTP ' + resp.status;
        try { const body = await resp.json(); if (body && body.message) msg = body.message; } catch (e) {}
        return json({ ok: false, error: 'dispatch_failed', message: '触发 GitHub Actions 失败：' + msg }, 502, cors);
      }
      let run = null;
      for (let i = 0; i < 6; i++) {
        await sleep(500);
        const runs = await listRuns(c, f, 5).catch(() => []);
        const fresh = runs.find((r) => !prevIds.has(r.id) && Date.parse(r.created_at || 0) >= dispatchStart - 5000);
        if (fresh) { run = normalizeRun(fresh); break; }
      }
      return json({
        ok: true, run, run_id: run ? run.id : null, run_url: run ? run.html_url : '',
        dispatched_at: new Date(dispatchStart).toISOString(),
        message: run ? '抓取任务已提交，正在排队/运行' : '抓取任务已提交，等待 GitHub Actions 接单'
      }, 200, cors);
    }

    if (path === '/backfill' && request.method === 'POST') {
      let body = {};
      try { body = await request.json(); } catch (e) { body = {}; }
      const start = String(body.start_date || '').trim();
      const end = String(body.end_date || '').trim();
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRe.test(start) || !dateRe.test(end)) {
        return json({ ok: false, error: 'invalid_dates', message: '日期格式必须为 YYYY-MM-DD' }, 400, cors);
      }
      const startMs = Date.parse(start + 'T00:00:00Z');
      const endMs = Date.parse(end + 'T00:00:00Z');
      if (isNaN(startMs) || isNaN(endMs) || startMs > endMs) {
        return json({ ok: false, error: 'invalid_dates', message: '开始日期不能晚于结束日期' }, 400, cors);
      }
      if (endMs - startMs > 366 * 86400000) {
        return json({ ok: false, error: 'range_too_large', message: '单次补抓范围最多 366 天' }, 400, cors);
      }
      const sources = String(body.sources || 'shfe_al').split(',').map((s) => s.trim()).filter((s) => /^[a-z0-9_]+$/i.test(s)).join(',') || 'shfe_al';
      const dryRun = body.dry_run === true || body.dry_run === 'true';
      const key = `${c.owner}/${c.repo}/backfill`;
      const now = Date.now();
      const [bfRuns, fetchRuns] = await Promise.all([
        listRuns(c, f, 3, c.backfillWorkflow),
        listRuns(c, f, 3, c.workflow).catch(() => [])
      ]);
      const active = bfRuns.concat(fetchRuns).find((r) => ACTIVE_STATUSES.includes(r.status));
      if (active) {
        return json({ ok: false, error: 'already_running', run: normalizeRun(active), message: '已有抓取或补抓任务正在运行，不会重复启动' }, 409, cors);
      }
      const mem = dispatchMemory.get(key) || 0;
      if (c.cooldown > 0 && now - mem < c.cooldown * 1000) {
        return json({ ok: false, error: 'already_running', message: '已有补抓任务正在提交或运行，不会重复启动' }, 409, cors);
      }
      if (c.cooldown > 0 && bfRuns[0] && bfRuns[0].created_at) {
        const age = now - Date.parse(bfRuns[0].created_at);
        if (!isNaN(age) && age >= 0 && age < c.cooldown * 1000) {
          const retry = Math.ceil((c.cooldown * 1000 - age) / 1000);
          return json({ ok: false, error: 'cooldown', retry_after: retry, run: normalizeRun(bfRuns[0]), message: `距上次补抓不足 ${c.cooldown} 秒，请 ${retry} 秒后再试` }, 429, cors);
        }
      }
      dispatchMemory.set(key, now);
      const dispatchStart = Date.now();
      const prevIds = new Set(bfRuns.map((r) => r.id));
      const resp = await github(
        `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/actions/workflows/${encodeURIComponent(c.backfillWorkflow)}/dispatches`,
        c, f,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: c.branch, inputs: { start_date: start, end_date: end, sources, dry_run: dryRun ? 'true' : 'false' } }) }
      );
      if (!resp.ok) {
        let msg = 'GitHub API HTTP ' + resp.status;
        try { const b = await resp.json(); if (b && b.message) msg = b.message; } catch (e) {}
        return json({ ok: false, error: 'dispatch_failed', message: '触发历史补抓工作流失败：' + msg }, 502, cors);
      }
      let run = null;
      for (let i = 0; i < 6; i++) {
        await sleep(500);
        const runs = await listRuns(c, f, 5, c.backfillWorkflow).catch(() => []);
        const fresh = runs.find((r) => !prevIds.has(r.id) && Date.parse(r.created_at || 0) >= dispatchStart - 5000);
        if (fresh) { run = normalizeRun(fresh); break; }
      }
      return json({
        ok: true, run, run_id: run ? run.id : null, run_url: run ? run.html_url : '',
        dispatched_at: new Date(dispatchStart).toISOString(),
        dry_run: dryRun,
        message: run ? '历史补抓任务已提交，正在排队/运行' : '历史补抓任务已提交，等待 GitHub Actions 接单'
      }, 200, cors);
    }

    return json({ ok: false, error: 'not_found', message: '未知接口，可用：GET /health、GET /status、POST /refresh、POST /backfill' }, 404, cors);
  } catch (err) {
    const status = err && (err.status === 404 || err.status === 403) ? 502 : 502;
    const msg = err && err.message ? err.message : '内部错误';
    return json({ ok: false, error: 'github_error', message: '访问 GitHub API 失败：' + msg }, status, cors);
  }
}

export default { fetch: (request, env) => handleRequest(request, env) };
