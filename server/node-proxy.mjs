#!/usr/bin/env node
// 本地/自托管 Node 代理（与 Cloudflare Worker 共用 core.mjs）。仅用于本地测试或自有服务器部署。
import http from 'node:http';
import { handleRequest } from './core.mjs';

const port = Number(process.env.PORT || 8787);

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const base = `http://${req.headers.host || '127.0.0.1:' + port}`;
    const request = new Request(base + req.url, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body
    });
    const response = await handleRequest(request, process.env);
    const headers = Object.fromEntries(response.headers.entries());
    delete headers['transfer-encoding'];
    const buf = Buffer.from(await response.arrayBuffer());
    headers['content-length'] = String(buf.length);
    res.writeHead(response.status, headers);
    res.end(buf);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'proxy_error', message: String(err && err.message || err) }));
  }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`[node-proxy] listening on http://127.0.0.1:${port} (configured=${!!process.env.GITHUB_TOKEN})`);
});
