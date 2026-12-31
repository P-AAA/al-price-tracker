# 立即刷新后端代理（Cloudflare Worker / Node）

GitHub Pages 是纯静态托管，浏览器端不能安全保存 GitHub Token，也不能直接调用 `workflow_dispatch`。本目录提供一个无依赖的刷新代理：

- `GET /health`：健康检查（不返回任何密钥）。
- `GET /status?run_id=...` 或 `?since=...`：读取 GitHub Actions 运行状态与 `data/last_run.json`。
- `POST /refresh`：先检查是否已有排队/运行中的任务（有则 409 返回当前任务，不重复触发），再检查冷却时间（默认 60 秒，429），最后调用 GitHub `workflow_dispatch`（`inputs.trigger=ui`）；轮询等待新 run 出现后把 run id 返回给前端。

Token 只存在于服务端环境变量 `GITHUB_TOKEN`，前端 `index.html / app.js / config/refresh.json` 中没有任何 Token。同时 workflow 自身有 `concurrency: fetch-aluminum-price`（`cancel-in-progress: false`），即使定时任务和手动任务撞车也只会排队，不会并发写数据。

## 1. 创建 GitHub 细粒度 Token（用户操作）

GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token：

- Repository access：Only select repositories → `P-AAA/al-price-tracker`
- Repository permissions：**Actions: Read and write**、**Contents: Read-only**（其余 No access）
- 过期时间按需设置（建议 90 天，到期后重新生成）

生成后只粘贴到代理平台的环境变量，**不要**发到聊天、不要提交到仓库。

## 2. 部署到 Cloudflare Workers（推荐，免费额度足够）

```bash
cd server
npx wrangler login
npx wrangler secret put GITHUB_TOKEN   # 粘贴上一步的 fine-grained PAT
npx wrangler deploy
```

部署完成后得到类似 `https://al-price-refresh-proxy.<你的子域>.workers.dev` 的地址，将它填入仓库根目录 `config/refresh.json` 的 `endpoint` 字段（例如 `"endpoint": "https://al-price-refresh-proxy.xxx.workers.dev"`），提交并等待 Pages 重建即可。

`wrangler.toml` 里已设置 `ALLOWED_ORIGINS = "https://p-aaa.github.io"`、`ALLOW_LOCAL = "false"`。若使用自定义域名，把来源域名加入 `ALLOWED_ORIGINS`（逗号分隔）。

## 3. 本地/自有服务器运行（可选）

```bash
cd server
GITHUB_TOKEN=... PORT=8787 node node-proxy.mjs
```

本地页面调试时可在网址后加 `?api=http://127.0.0.1:8787`（仅当页面在 localhost/127.0.0.1 打开时生效，不会在生产域名生效）。生产环境请使用 HTTPS 部署，并在 `config/refresh.json` 填写 endpoint。

## 4. 接口约定

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | `{ok, configured, repo, workflow, branch}` |
| GET | `/status?run_id=123` | 返回 `{ok, run:{id,status,conclusion,html_url,...}, last_run}`；`run_id` 为空时取最新 run；带 `since` 时查找该时间之后创建的 workflow_dispatch run |
| POST | `/refresh` | 触发 `workflow_dispatch`，返回 `{ok, run, run_id, run_url, dispatched_at, message}`；已有运行中任务返回 409；冷却期内返回 429 |

## 5. 本地 mock 测试

仓库不包含测试脚本的运行时依赖；本地验证可使用任意 mock GitHub API 服务：设置 `GITHUB_API_BASE=http://127.0.0.1:9900`、`RAW_BASE=http://127.0.0.1:9900/raw`、`ALLOW_LOCAL=true` 后启动 `node server/node-proxy.mjs`，看板加 `?api=http://127.0.0.1:8787` 即可完整测试“点击立即刷新 → 触发 dispatch → 轮询运行中 → 完成 → 自动重新读取数据”。
