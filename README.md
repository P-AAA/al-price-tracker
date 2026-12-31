# 铝价数据看板（多来源定时记录 + 人工补录 + 历史导出）

个人铝价数据看板：GitHub Actions 定时抓取公开来源并写入仓库 JSON，GitHub Pages 托管纯静态页面。**定位是简单看板，不做复杂金融分析**。

- 线上看板：https://p-aaa.github.io/al-price-tracker/
- 仓库：https://github.com/P-AAA/al-price-tracker

> **口径声明**：自动抓取的是公开期货/现货基准价（SHFE 沪铝期货、CCMN 长江现货 A00铝、MetalCharts 备援），**不是 Mysteel 钢厂采购价**。钢厂采购价、废铝回收价等只在“人工补录”标签手工记录，带“人工”标识，不冒充自动抓取。不同价格类别（期货/现货/基准价/钢厂采购价/废铝）不混合计算。

---

## 一、三个一级标签

### 1. 数据看板（默认首页）
从上到下：页面标题/更新时间/导出入口 → 最新价格指标卡片 → 核心价格趋势图 → 最近 10 条记录。

- **不出现人工补录表单、说明或管理操作**。
- 指标卡按实际已有来源动态展示：最新均价、涨跌（金额+百分比；涨红 #DC4242、跌绿 #16A36A、平灰 #9299A5，缺失显示“—”且不着色；主交互色为蓝色，不使用绿色作主装饰）、区间、数据日期、状态、合约/市场、来源链接；无有效价格显示“—”，不虚构。
- 趋势图（R3）：时间范围 7 天 / 30 天 / 90 天 / 全部历史；对比范围「全部来源 / 指定品种 / 指定类别」；来源多选支持全选、清空，默认全选当前范围内全部有效来源。取消品种下拉对来源的限制：按「来源 + 品种 + 类别 + 市场 + 单位」独立成线（SHFE 蓝、CCMN 橙、MetalCharts 紫、人工青，其余来源使用固定不重复色），不同类别不合并均价/涨跌幅，缺失日期保持 null、不补零不插值，单个数据点只显示点不连线。支持图例点击隐藏/显示、悬停与手机触摸查看日期、价格、来源、品种、类别、市场、数据日期与涨跌（仅“涨跌”数值按涨红跌绿平灰着色，提示框其余文字保持中性）；手机端图例自动折行，筛选区适配竖屏。
- 最近 10 条：桌面端表格，手机端纵向卡片（含来源/人工标识、状态、价格、涨跌）。
- 右上角「立即刷新」与「导出」菜单；桌面端和手机端都保留明显的刷新入口。

### 2. 人工补录
原手工录入整体迁移到此独立标签，支持新增、修改、删除、搜索与分页。

字段：日期、品种、类别、市场/地区、数据来源、最低价、最高价、均价（区间价留空自动取中值）、涨跌、单位、时间、来源链接、备注。

- 记录保存到浏览器 `localStorage`（key `al_manual_prices_v2`），与仓库只读底稿 `data/manual_prices.json` 叠加展示；每条带「人工」标识。
- 保存后自动进入历史数据体系，并参与对应品种/类别趋势图。
- 支持导出 `manual_prices.json`、导入 JSON、导出完整备份 JSON。
- 纯静态站点不能直接写入仓库文件：换设备/清缓存前请导出 `manual_prices.json`，提交到仓库 `data/manual_prices.json` 作为长期底稿（仓库底稿按 `date + time + spec + category + market + source + 区间/均价/涨跌/单位` 去重；本地删除仓库底稿会用墓碑 `_deleted` 记录，修改用 `_overrideOf` 覆盖层，不破坏原文件）。

### 3. 历史数据
完整展示自动抓取 + 人工补录记录。

- 筛选：起始/结束日期、品种、类别、市场、来源、数据类型（自动/人工），关键字搜索；筛选条件变化自动回到第 1 页。
- 排序：日期新旧、均价高低、涨跌高低；分页 20 条/页。
- 查看详情弹窗：全部字段，含来源链接、状态、备注、抓取/录入时间。
- 桌面端宽表格；手机端纵向卡片列表，详情/编辑/删除按钮点击区 ≥44×44px。
- 导出入口：导出当前筛选 CSV / Excel、导出全部历史 CSV / Excel、导出完整备份 JSON、恢复备份。
- **历史数据补抓（R2 新增，位于本标签底部）**：选择开始/结束日期与来源，支持预检（dry-run）与开始补抓；显示任务进度、每日抓取结果、成功/失败/无数据/非交易日统计与完整性报告；补抓结果可导出 CSV / Excel。前端通过刷新代理 `POST /backfill` 触发，未部署代理时如实提示“历史补抓未启用”，可到 GitHub Actions 手动运行 `backfill-history.yml`。

---

## 二、导出功能

| 入口 | 内容 |
|---|---|
| 数据看板 → 导出趋势图 PNG | 独立离屏画布（1400×760，2 倍清晰度），含图表标题、统计区间、单位、图例、来源说明 |
| 数据看板 → 导出看板图片 | **独立标准导出布局**（1600 宽、2 倍清晰度、动态高度），含标题、更新时间、全部价格指标卡、趋势图、最近 10 条、统计日期范围与数据来源说明；不截取手机当前屏幕，不改变页面布局，不含按钮/弹窗 |
| 数据看板/历史数据 → 导出当前筛选 CSV / Excel | 当前筛选条件下的明细 |
| 数据看板/历史数据 → 导出全部历史 CSV / Excel | 全部自动抓取 + 人工记录（不受筛选限制） |
| 数据看板 → 导出完整备份 JSON | 自动抓取记录 + 人工记录（含本浏览器人工） |
| 人工补录 → 导出 manual_prices.json / 导入 JSON | 人工记录长期保存与跨设备迁移 |

- CSV：UTF-8 BOM，中文表头，Excel/WPS 直接打开不乱码。
- 明细统一列：日期、时间、数据日期、品种、类别、市场、来源、数据类型、来源链接、合约、价格、最低价、最高价、均价、涨跌、单位、币种、抓取时间、录入时间、状态、备注。
- Excel：`明细`、`汇总`、`导出说明` 三个 sheet（SheetJS CDN）。
- 趋势图 PNG、看板 PNG 均由离屏 Canvas 直接生成，不依赖截图工具。

---

## 三、数据长期保存机制

- **`data/al_price.json` 永久保留**：`config/sources.json` 中 `retention_days=0`，脚本不做 90 天清理，不删除历史记录。
- **`data/manual_prices.json` 保留**：仓库人工底稿只读叠加；界面重构不覆盖、不清空。
- **自动抓取累积规则**：读取已有完整数组 → 按 `date + spec + category + market + source` upsert → 写回完整数组；同一天重复抓取只更新对应记录，不产生重复；保留 `date`（记录日期）、`data_date`（实际数据日期）、`time`（行情时间）、`fetched_at`（抓取时间）、`source_url`（来源链接）、`status`、`note`。
- **备份**：历史数据页「导出完整备份 JSON」；本浏览器自动抓取数据备份层 `localStorage.al_auto_backup_v1`；人工记录自动保存在 `localStorage.al_manual_prices_v2`。
- **恢复**：历史数据页「恢复备份」→ 选择备份 JSON → 恢复自动抓取备份层与人工记录（自动数据仓库底稿不被前端覆盖，恢复层用于补回本浏览器缺失记录）；跨设备恢复请把导出的 `al_price.json` / `manual_prices.json` 提交回仓库对应路径，或导入人工 JSON。
- **边界如实说明**：GitHub Pages 是纯静态站点，浏览器不能直接写入仓库文件，也不能跨设备自动同步人工记录或本地备份。跨设备持久化通过“导出 JSON → 提交到仓库 → 重新打开站点”完成，不假装已实现云端保存。
- **防误导**：抓取失败不会删除或覆盖已有有效数据；备用来源只在符合原备援规则时触发；手动刷新不覆盖人工补录数据。

---

## 四、数据来源（原有逻辑未改）

| 来源 | 类别 / 市场 / 品种 | 请求方式 | 说明 |
|---|---|---|---|
| **SHFE 沪铝期货**（主源） | 期货 / 上海期货交易所 / 沪铝主力 | `GET https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{YYYYMMDD}.dat` | 过滤 `PRODUCTGROUPID==al`、`PRODUCTID==al_f`，主力取 `OPENINTEREST` 最大；优先 `SETTLEMENTPRICE` 后 `CLOSEPRICE`；数据日期取实际交易日，盘中有当日空数据时回退最近有数据交易日 |
| **CCMN 长江现货 A00铝** | 现货 / 长江 / A00铝 | `GET https://alu.ccmn.cn/` | 解析 `content1-text-div` 中含“长江现货”+“A00铝”的块：最低/最高/均价/涨跌；页面只显示 MM-DD，年份按运行日推断，跨年回退一年 |
| **MetalCharts 备援** | 基准价 / 全球 / 铝 | `GET https://api.metalcharts.org/v1/prices?symbols=ALI` | 需 `METALCHARTS_API_KEY`（只从环境变量 / GitHub Secrets 读取）；无 key 记 `failed`、`price=null`，不伪造 |
| **人工补录** | 钢厂采购价 / 废铝 / 现货等 | 无网络请求 | 页面人工填写，带「人工」标识 |

- CCMN 历史价格 AJAX 接口需登录（返回“您好!请登录账号”），本系统不使用需登录接口，也未绕过登录。
- `status`：`ok` 正常；`suspect` 偏离阈值超 ±15% 或跨来源差异超 10%；`stale` 失败但沿用上次有效数据并标实际数据日期；`failed` 失败且无历史有效数据（价格为空）。
- 原有字段、来源链接和追溯能力全部保留。

---

## 五、每日定时抓取

`.github/workflows/fetch-price.yml`：

- 定时：北京时间 17:00（UTC `0 9 * * 1-5`）与兜底 21:00（UTC `0 13 * * 1-5`），周一至周五。
- 手动/推送触发：`workflow_dispatch`（`inputs.trigger` 默认 `manual`）；push 修改抓取脚本/适配器/来源配置/workflow 时也会运行。
- 并发控制：`concurrency: fetch-aluminum-price`，`cancel-in-progress: false`，定时与手动任务不会同时写数据。
- 每次运行后写 `data/last_run.json`：`date, trigger, run_id, run_url, started_at, finished_at, status, summary{auto_sources,new_records,duplicate_records,failed_sources,stale_sources,suspect_sources,ok_sources,total_records}, sources[{source,source_id,status,note,records}]`。
- 提交 `data/al_price.json` 与 `data/last_run.json`，并在日志打印 diff 与 `last_run.json` 便于核对。

## 六、立即刷新与历史补抓（真实触发 workflow_dispatch）

### 架构
1. 页面点击「立即刷新」→ 调用刷新代理 `POST /refresh`。
2. 代理用**服务端环境变量里的 GitHub Token** 调用 GitHub Actions `workflow_dispatch`（`inputs.trigger=ui`）。
3. 页面轮询代理 `/status` 显示排队中/抓取中；期间按钮禁用，刷新状态持久化到 `localStorage.al_refresh_state_v1`，切标签或重载页面后仍恢复运行状态。
4. 工作流完成后显示各来源成功/失败/未触发状态、新增记录数、重复记录数、失败来源数；自动重新读取 `data/al_price.json` 与 `data/last_run.json` 更新指标卡、趋势图和历史记录。
5. 若已有任务在运行，代理返回 409 接入当前任务，不重复启动；冷却期内返回 429。

**Token 安全**：GitHub Token 只存在于代理服务端环境变量，前端 `index.html / app.js / config/refresh.json` 中没有任何 Token；`/health` 与 `/refresh` 响应不返回 Token；前端只在 `localhost/127.0.0.1` 打开时允许用 `?api=http://127.0.0.1:8787` 调试覆盖代理地址。

### 当前线上状态（如实说明）
`config/refresh.json` 的 `endpoint` 当前为空：**代理代码已实现并通过本地端到端触发测试，但尚未部署到公网**。未配置时点击「立即刷新」会显示“立即刷新未启用”，不会伪造成功、不会只重读 JSON 冒充抓取；「历史补抓」卡片同样如实提示未启用，并给出 GitHub Actions 入口。

### 历史数据补抓（R2）
- 脚本：`python3 scripts/backfill_history.py --start YYYY-MM-DD --end YYYY-MM-DD --sources shfe_al,ccmn_a00,metalcharts_ali [--dry-run]`。
- SHFE：调用交易所公开日行情 `https://www.shfe.com.cn/data/tradedata/future/dailydata/kxYYYYMMDD.dat`，逐日抓取；周末直接跳过，404/无行情按非交易日跳过；优先结算价，缺失回退收盘价；只处理沪铝相关数据，按持仓量最大选择主力合约；保留 `data_date`（实际数据日期）、`date`（抓取日期）、合约、成交量、持仓量、来源链接。
- CCMN：公开首页只有当前挂牌价，历史接口 `/shop/historyData/*` 需登录，**不支持历史补抓**；保留当前每日自动抓取，不绕过登录/验证码。
- MetalCharts：文档提供 `/v1/history/{symbol}`（支持 range 或 start/end），当前无 `METALCHARTS_API_KEY`，标记“受限（需 API Key）”，不写入数据、不生成虚假数据。
- 保护：补抓前先自动备份 `data/backups/al_price_before_backfill_*.json`；默认先 dry-run；同一日期/品种/类别/市场/来源沿用原去重规则，不覆盖已有有效记录，不修改 `data/manual_prices.json`；补抓记录带实际数据日期与抓取日期；与每日抓取、手动刷新共用 `concurrency: fetch-aluminum-price`，避免并发写入。
- 报告：`docs/backfill_report.json`（正式）、`docs/backfill_dry_run.json`（预检）、`data/history_backfill.json`（页面读取的最新摘要）。

### 部署代理（只需一次）
1. 创建 GitHub fine-grained PAT：仅选 `P-AAA/al-price-tracker`，权限 `Actions: Read and write`（`Contents: Read-only` 可选），不要发到聊天、不要提交仓库。
2. Cloudflare Workers（推荐）：
   ```bash
   cd server
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler deploy
   ```
3. 把生成的 `https://al-price-refresh-proxy.<子域>.workers.dev` 填入 `config/refresh.json` 的 `endpoint`，提交并等待 Pages 更新。
4. 自定义 Node 服务器：`cd server && GITHUB_TOKEN=... PORT=8787 node node-proxy.mjs`（需 HTTPS 反向代理）。
详情见 `server/README.md`。

---

## 七、文件结构

```
/
├── index.html                     # 三标签页面、桌面/手机样式、导出与刷新面板、弹窗
├── app.js                         # 数据加载、指标、人工补录、历史筛选分页、备份恢复、刷新状态机
├── charts.js                      # 单核心趋势图、触摸/悬停提示、趋势图 PNG、看板 PNG
├── export.js                      # CSV（UTF-8 BOM）、Excel（明细/汇总/导出说明）、JSON 下载
├── config/sources.json            # 来源配置（enabled/priority/口径/人工预设；retention_days=0）
├── config/refresh.json            # 刷新代理 endpoint（默认空）、冷却时间、Actions 链接
├── data/al_price.json             # 自动抓取记录（永久保留）
├── data/manual_prices.json        # 人工底稿
├── data/last_run.json             # 最近一次抓取摘要（来源状态/计数）
├── scripts/fetch_price.py         # 多来源抓取脚本（写 last_run.json）
├── scripts/backfill_history.py    # 历史补抓脚本（SHFE 逐日、CCMN/MetalCharts 能力核验、备份与报告）
├── data/history_backfill.json     # 最近一次历史补抓摘要（页面读取）
├── data/backups/                  # 补抓前数据备份
├── adapters/                      # SHFE / CCMN / MetalCharts / manual 适配器
├── server/core.mjs                # 刷新代理核心（Cloudflare Worker 兼容）
├── server/node-proxy.mjs          # 本地/自有服务器 Node 代理
├── server/wrangler.toml           # Workers 配置
├── server/README.md               # 代理部署与接口说明
├── .github/workflows/fetch-price.yml
├── .github/workflows/backfill-history.yml # 历史补抓手动触发工作流（与 fetch-price 共用并发组）
├── docs/                          # 修改清单、测试报告、数据完整性核对、补抓/差异报告、R2 视口截图
└── README.md
```

## 八、本地运行与测试

```bash
python3 -m http.server 8000        # 在项目根目录运行，打开 http://127.0.0.1:8000/
```

- 直接打开本地站点读取真实 `data/al_price.json`（25 条：SHFE 23 条含 22 条真实历史补抓、CCMN 1 条、MetalCharts 1 条失败记录、人工 0 条）；完整历史/刷新流程用本地 mock GitHub API 验证。
- 本地刷新联调：
  1. 启动 mock GitHub API（`GITHUB_API_BASE` 指向它）；
  2. `GITHUB_TOKEN=test GITHUB_API_BASE=http://127.0.0.1:9900 RAW_BASE=http://127.0.0.1:9900/raw ALLOWED_ORIGINS=http://127.0.0.1:8124 COOLDOWN_SECONDS=5 PORT=8787 node server/node-proxy.mjs`；
  3. 打开 `http://127.0.0.1:8124/?api=http://127.0.0.1:8787`。
- 测试报告、4 个视口（1920×1080、1366×768、390×844、360×800）截图见 `docs/`。

## 九、验收与测试摘要

- 桌面端全流程自动化 50/50 项通过（看板、人工增删改查、趋势、历史筛选/排序/分页/详情、当前与全部 CSV/Excel、趋势图 PNG、看板 PNG、备份恢复、无 JS 错误）。
- 立即刷新端到端 29/29 项通过（真实 POST 触发 dispatch、服务端 Token、运行中禁用/409 不重复、重载恢复、完成自动更新、失败保留旧数据、Token 不泄露）。
- 四个视口 × 三标签：无横向溢出、无元素重叠、可见按钮/链接点击区全部 ≥44px、手机端卡片布局、触摸提示正常。
- R2：桌面 1366/1920 与手机 390/360 四视口实测无 JS 错误、无横向溢出；三趋势模式、来源勾选、图例隐藏、悬停/触摸提示、7/30/90/全部、CSV/Excel/PNG 导出、补抓报告与 CSV/Excel 导出均通过；具体见 `docs/测试报告.md`。
- R2 数据保护：补抓前备份已生成；人工文件 `data/manual_prices.json` 的 SHA256 前后一致；已有 2 条有效记录保留，覆盖 0 条。
- R1 真实数据哈希与改造前备份一致，未被本轮修改。

## 十、系统边界

- 不接入推送通知；不自动抓取 Mysteel 或小程序；不伪造价格。
- 纯静态站点不能直接写仓库或跨设备同步；跨设备保存按“导出 JSON → 提交仓库”执行。
- 未部署公网代理前，「立即刷新」保持“未启用”提示；GitHub Actions 仍可按定时/手动方式正常抓取。
- 若来源页面改版，适配器如实记 `failed/stale`，不编造价格；可在“人工补录”手工记录。


---

## 十一、R2 更新摘要（2026-12-31）

- 视觉：浅灰白背景，深蓝黑标题与价格，较深灰正文；主交互蓝色；涨红跌蓝；加深卡片、表格、输入框边界；移除绿色主装饰；图表曲线蓝/橙/紫区分。
- 趋势图：新增「沪铝期货 / 长江 A00 铝 / 铝价综合对比」三模式；综合对比同图展示多来源真实价格；图例显示「来源 · 类别」；支持单独勾选/图例点击隐藏；缺失日期不插值。
- 历史补抓：新增 `scripts/backfill_history.py`、`.github/workflows/backfill-history.yml`、代理 `/backfill` 与 `/status?workflow=backfill`、历史数据标签底部补抓卡片。
- 真实补抓结果：2026-12-01 ~ 2026-12-30，SHFE 成功 22 天、非交易日跳过 8 天、失败 0、无数据 0；自动记录 3 → 25 条；CCMN 不支持历史补抓；MetalCharts 受限（缺 API Key）。
- 交付报告：`docs/历史补抓报告_R2.md`、`docs/数据差异报告_R2.md`、`docs/backfill_report.json`、`docs/backfill_dry_run.json`、`docs/R2_SHA256.txt`，截图位于 `docs/screenshots/`。
- 线上限制：公网刷新/补抓代理尚未部署，页面“立即刷新/开始补抓”如实提示未启用；真实历史补抓能力已通过本地脚本与 Actions 工作流实现。


---

## 十二、R3 更新摘要（2026-12-31）

- **筛选重构**：移除「品种模式」下拉（`#trendMode`），改为「对比范围」`#trendScope`（全部来源 / 指定品种 / 指定类别）+ 动态值 `#trendScopeValue` + 来源多选 `#sourceMs`（全选 / 清空）。默认进入趋势图：全部来源 + 全部具有有效价格的来源全部勾选。
- **图表重构（charts.js）**：`buildSeries` 删除按 `mode=shfe/ccmn` 对 `spec/category` 的预过滤；先在全量有效记录上建立固定颜色注册表，再按对比范围与来源勾选过滤。每条曲线按 `source|spec|category|market|unit` 独立分组；同曲线同日期重复保留更新时间较新记录；缺失日期为 `null`，`spanGaps:false`，`showLine = 数据点数 > 1`；单点使用实心圆点独立显示。
- **图例与提示**：图例显示「来源 · 品种 · 类别」，同名曲线追加市场；提示框显示日期、价格、来源、品种、类别、市场、数据日期、状态、单位、涨跌、合约；手机端行首只显示来源避免长文本裁切，并在提示框内完整列出品种/类别/市场。
- **R3 验收**：真实仓库数据（SHFE 23 条 + CCMN 1 条有效，MetalCharts 失败记录不参与）默认 30 天同图显示 SHFE 蓝色连续曲线 21 个点 + CCMN 橙色独立点 1 个；全部历史上限 SHFE 22 个真实日期点 + CCMN 1 个点。人工补录场景使用仅写入本浏览器 localStorage 的明确标注测试记录（非真实行情，不提交仓库）验证三来源同图。详见 `docs/R3_验收报告.md` 与 `docs/R3_code.diff`。
- **数据未改动**：`data/al_price.json`、`data/manual_prices.json`、`data/history_backfill.json` 与 R3 改造前备份 SHA256 一致。

---

## 十三、R3 颜色规范更新（2026-12-31）

- **全站涨跌颜色统一**：上涨红色 `#DC4242`、下跌绿色 `#16A36A`、持平灰色 `#9299A5`；使用 `:root` 公共 CSS 变量 `--change-up / --change-down / --change-flat`，`.up / .down / .flat` 公共类统一引用；首页指标卡、最近 10 条、历史数据表格/卡片、历史详情弹窗、趋势图桌面/手机提示框、人工补录列表及导出看板一致使用。
- **缺失与持平区分**：`changeClass(null)` 返回空类，缺失涨跌显示“—”且不着色；只有 `0` 判为持平（灰色）；正数为上涨、负数为下跌。价格正文仍用深色，不随涨跌改色。
- **趋势图提示框**：改为外部 HTML 提示框（关闭 Chart.js 内置单色 Canvas 提示框），仅“涨跌”数值着色，其余行保持中性浅色；提示框按视口边界定位，来源过多时可滚动查看；趋势折线来源颜色（SHFE 蓝/CCMN 橙等）保持不变。
- **未改动范围**：`data/al_price.json`、`data/manual_prices.json`、`data/history_backfill.json`、`export.js` 及价格/涨跌/抓取计算逻辑均未修改。
- **验收资料**：详见 `docs/R3_颜色规范调整报告.md`、`docs/R3_color_test_results.json`、`docs/R3_color_charts.js.diff`、`docs/R3_color_code.diff`、`docs/R3_color_SHA256.txt` 与 `docs/screenshots/color/`。
