# 铝价定时记录 + 静态 HTML 查看

每天自动抓取 **沪铝期货** 价格并写入 `data/al_price.json`，通过 GitHub Actions 定时提交、GitHub Pages 纯静态展示。
不接入飞书、钉钉、邮件、短信或任何推送通知；不抓取 Mysteel，不伪造价格。

- 在线页面：<https://p-aaa.github.io/al-price-tracker/>
- 仓库：<https://github.com/P-AAA/al-price-tracker>

> 系统边界：本系统抓取的是 **SHFE 沪铝期货（主力合约结算价/收盘价）** 与 **MetalCharts 铝金属基准价（备援）**，**不是 Mysteel 衢州元立钢厂采购价**。Mysteel 的衢州元立插边板 / 废铝回收价只能由人工在页面手工录入区填写，系统不会自动抓取，也不会把期货价标成钢厂采购价。

---

## 一、仓库结构

```
/
├── .github/workflows/fetch-price.yml    # 定时抓取 + 自动提交
├── scripts/fetch_price.py               # 抓取脚本（仅 Python 标准库）
├── data/al_price.json                   # 沪铝期货价格记录（最近 90 天）
├── data/manual_prices.json              # 人工录入价格（Mysteel 等）
├── index.html                           # 页面
├── app.js                               # 页面逻辑（图表、表格、手工录入）
├── .nojekyll                            # 关闭 Jekyll 处理
└── README.md
```

---

## 二、数据来源（实际 URL、字段、解析逻辑）

### 1. 主数据源：上海期货交易所（SHFE）官方日行情 JSON

| 项目 | 说明 |
|---|---|
| 请求方式 | `GET`，无需登录、无需 Token |
| URL 模板 | `https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{YYYYMMDD}.dat` |
| 示例（已验证） | `https://www.shfe.com.cn/data/tradedata/future/dailydata/kx20261230.dat` |
| 验证结果 | 2026-12-31 实测：`HTTP 200`，`Content-Type: application/json`，`o_msg: "查询成功"` |
| 请求头 | 普通浏览器 `User-Agent` + `Referer: https://www.shfe.com.cn/` |
| 是否绕过限制 | **否**。不使用 Selenium，不伪造登录，不绕过 WAF；若官方端点失效只记录失败，不做任何绕过 |

`kx{YYYYMMDD}.dat` 返回 JSON 结构（只列用到的字段）：

| 字段 | 含义 |
|---|---|
| `report_date` | 行情日期，格式 `YYYYMMDD`，即实际数据日期 |
| `update_date` | 交易所数据更新时间 |
| `o_msg` | 返回消息，成功为 `查询成功` |
| `o_curinstrument[]` | 当日全部期货合约行情数组 |
| `o_curinstrument[].PRODUCTGROUPID` | 品种代码，铝为 `al` |
| `o_curinstrument[].PRODUCTID` | 品种标识，铝为 `al_f` |
| `o_curinstrument[].DELIVERYMONTH` | 交割月份，如 `2703`；汇总行值为 `小计` |
| `o_curinstrument[].OPENINTEREST` | 持仓量（手） |
| `o_curinstrument[].VOLUME` | 成交量（手） |
| `o_curinstrument[].SETTLEMENTPRICE` | 结算价（元/吨），收盘结算后有值 |
| `o_curinstrument[].CLOSEPRICE` | 收盘价（元/吨），收盘后有值 |
| `o_curinstrument[].PRESETTLEMENTPRICE` | 昨结算价（元/吨） |

**解析逻辑（`scripts/fetch_price.py`）：**

1. 从今天（北京时间）开始往前最多找 `SHFE_LOOKBACK_DAYS=12` 天，跳过周六、周日；逐个请求 `kx{YYYYMMDD}.dat`。
2. 过滤 `PRODUCTGROUPID == "al"`、`PRODUCTID == "al_f"`、且 `DELIVERYMONTH` 为 4 位数字的合约行（排除 `小计` 行）。
3. 价格优先取 `SETTLEMENTPRICE`（结算价），为空或 0 时取 `CLOSEPRICE`（收盘价）；两者都为空（盘中快照，尚未结算）则继续往前找最近交易日。
4. 主力合约 = 持仓量 `OPENINTEREST` 最大的合约；持仓量相同则取 `VOLUME` 最大者。
5. 合约代码写为 `al` + `DELIVERYMONTH`（如 `al2703`）；数据日期取 `report_date` 转为 `YYYY-MM-DD`；记录 `price_field` 标明取的是 `SETTLEMENTPRICE` 还是 `CLOSEPRICE`；同时保存 `open_interest`、`volume`（手）。
6. 价格单位：人民币元/吨（`currency: CNY`，`unit: 元/吨`）。
7. 若当天不是交易日或当日数据尚未发布（如 2026-12-31 13:30 实测：`kx20261231.dat` 返回 200 但 `SETTLEMENTPRICE`/`CLOSEPRICE` 为空，脚本自动回退到 `kx20261230.dat`），则取最近交易日数据，并把实际交易日写入 `data_date`，同时在 `note` 中说明。

**可配置项（环境变量，均可不设）：**

| 变量 | 默认值 | 作用 |
|---|---|---|
| `SHFE_KX_BASE_URL` | `https://www.shfe.com.cn/data/tradedata/future/dailydata` | 替换 SHFE 行情端点（例如镜像/自建转发）；返回相同 JSON 结构即可 |
| `SHFE_LOOKBACK_DAYS` | `12` | 向前回溯的最大自然日天数 |

### 2. 备援数据源：MetalCharts 免费 API（symbol=ALI）

| 项目 | 说明 |
|---|---|
| 请求方式 | `GET`，需要 API Key（2026-12-31 实测：不带 Key 返回 `HTTP 401`） |
| URL | `https://api.metalcharts.org/v1/prices?symbols=ALI` |
| 认证 | 请求头 `Authorization: Bearer <METALCHARTS_API_KEY>` |
| Key 配置 | GitHub 仓库 → Settings → Secrets and variables → Actions → New repository secret，名称 **`METALCHARTS_API_KEY`**；**不硬编码** |
| 解析字段 | `data.ALI.price`（价格）、`data.ALI.timestamp`（时间）、`data.ALI.unit` / 顶层 `currency`（币种与单位，默认 USD、mt）；`success` 为 `false` 或缺少 `ALI` 视为失败 |

- 仅在 **主源 SHFE 失败** 且配置了 `METALCHARTS_API_KEY` 时调用；未配置 Key 时直接跳过，不会伪造价格。
- 记录 `source: "MetalCharts"`、`contract: "ALI"`、`source_url: "https://api.metalcharts.org/v1/prices?symbols=ALI"`。
- MetalCharts 是美元计价的金属基准价，与 SHFE 人民币元/吨不是同一口径。脚本在检测到币种/单位与上一有效值不同时会跳过 ±15% 偏离检查，并在 `note` 中注明；页面也会明确标注“MetalCharts 备援（非 SHFE）”。

### 3. 可选手工数据源：页面手工录入（Mysteel 衢州元立插边板 / 废铝回收价）

- 系统 **不自动抓取 Mysteel**，不请求任何 Mysteel 页面。
- 页面底部“手工录入”区可填写：日期、类别（衢州元立插边板 / 废铝回收价 / 其他人工价格）、品名规格、价格、单位、备注。
- 数据先保存到浏览器本地 `localStorage`（键 `al_manual_prices_v1`），并与仓库的 `data/manual_prices.json` 合并后在 **独立表格** 展示，与沪铝期货价完全分开。
- GitHub Pages 是纯静态托管，网页本身无法直接改写仓库文件。页面的 **“导出 manual_prices.json”** 按钮会把合并后的数据下载为 `manual_prices.json`；把它替换仓库里的 `data/manual_prices.json` 并提交（网页端 GitHub 上传或本地 git 提交均可），所有访客即可看到。提交后 GitHub Pages 会自动重新发布。

`data/manual_prices.json` 字段：

| 字段 | 含义 |
|---|---|
| `date` | 价格对应日期 `YYYY-MM-DD` |
| `category` | 类别：`衢州元立插边板` / `废铝回收价` / `其他人工价格` |
| `item` | 品名 / 规格（人工填写） |
| `price` | 价格（数字） |
| `unit` | 单位：`元/吨` / `元/公斤` / `元/斤` |
| `note` | 备注（如到厂价、含税与否、地区） |
| `entered_at` | 录入时间（北京时间） |
| `source` | 固定 `manual`，表示人工录入 |

---

## 三、抓取规则与 JSON 字段

### 运行规则（`scripts/fetch_price.py`）

1. 每次运行按 **北京时间当天日期** 写入一条记录；**同一天重复运行会覆盖当天记录，不产生重复日期**。
2. 文件按 `date` 升序保存；仅保留 **最近 90 天**（`date >= 今天 - 89 天`），更早记录自动裁剪。
3. 防呆逻辑：
   - 新价格相对 **前一日有效价格（status=ok）** 偏离超过 **±15%** → 记录本次取到的价格，但 `status` 标为 `suspect`，并在 `note` 写明偏离幅度；`suspect` 记录不作为后续“有效价格”基准（不覆盖上一次有效值）。
   - 主源与备援都失败，但存在历史有效记录 → 沿用最近一次有效记录的 `price` / `source` / `source_url` / `contract` / `data_date`，`status` 标为 `stale`，`note` 写明失败原因。
   - 主源与备援都失败，且没有任何历史有效记录 → `price: null`、`source: "none"`，`status` 标为 `failed`。
4. 脚本入口始终返回 0（除非文件读写异常），保证 `failed` / `stale` 状态也会被提交留痕，不会因非零退出导致 Actions 中断而不提交。

### `data/al_price.json` 每条记录字段

| 字段 | 类型 | 含义 |
|---|---|---|
| `date` | string | 记录日期（北京时间运行当天），`YYYY-MM-DD`，唯一键 |
| `data_date` | string \| null | **实际数据日期**（SHFE 交易日 `report_date`；备援时为报价时间换算的北京日期；`failed` 时为 `null`） |
| `price` | number \| null | 价格；`failed` 时为 `null` |
| `currency` | string | 币种，SHFE 为 `CNY`，MetalCharts 默认 `USD` |
| `unit` | string | 单位，SHFE 为 `元/吨`，MetalCharts 为 `mt` 等 |
| `source` | string | 来源：`SHFE` / `MetalCharts` / `none`（`stale` 时保留原有效记录的来源） |
| `source_url` | string | 实际请求的接口地址，可追溯 |
| `contract` | string | 合约代码：`al2703` 等；备援为 `ALI` |
| `price_field` | string \| null | 取价字段：`SETTLEMENTPRICE` / `CLOSEPRICE` / `price` |
| `open_interest` | number \| null | 持仓量（手，仅 SHFE） |
| `volume` | number \| null | 成交量（手，仅 SHFE） |
| `fetched_at` | string | 抓取时间（北京时间 ISO 8601，如 `2026-12-31T13:30:51+08:00`） |
| `status` | string | `ok` 正常 / `suspect` 存疑 / `stale` 滞后 / `failed` 失败 |
| `note` | string | 备注：回溯交易日、偏离告警、失败原因等 |
| `fallback_errors` | array（可选） | 备援切换时的错误摘要（最多 6 条） |

示例（2026-12-31 首次运行：当日 13:30 尚未结算，自动取 2026-12-30 数据）：

```json
[
  {
    "date": "2026-12-31",
    "data_date": "2026-12-30",
    "price": 17830.0,
    "currency": "CNY",
    "unit": "元/吨",
    "source": "SHFE",
    "source_url": "https://www.shfe.com.cn/data/tradedata/future/dailydata/kx20261230.dat",
    "contract": "al2703",
    "price_field": "SETTLEMENTPRICE",
    "open_interest": 292784.0,
    "volume": 189850.0,
    "fetched_at": "2026-12-31T13:30:51+08:00",
    "status": "ok",
    "note": "当日无可用行情，取最近交易日数据（数据日期 2026-12-30）"
  }
]
```

---

## 四、定时调度（GitHub Actions）

`.github/workflows/fetch-price.yml`：

| 触发器 | 说明 |
|---|---|
| `schedule: 0 9 * * 1-5` | 每个工作日 **北京时间 17:00**（UTC 09:00）运行 |
| `schedule: 0 13 * * 1-5` | 兜底运行，每个工作日 **北京时间 21:00**（UTC 13:00）运行 |
| `workflow_dispatch` | 支持在 GitHub Actions 页面手动触发 |
| `push`（`scripts/fetch_price.py` 或本 workflow 变更时） | 代码更新后自动跑一次验证 |

流程：checkout → Python 3.12 → 运行 `scripts/fetch_price.py`（注入 `METALCHARTS_API_KEY`）→ 若 `data/al_price.json` 有变化则 commit 并 push 到 `main`。

所需权限已写在 workflow 中：`contents: write`（提交数据）。页面采用 GitHub Pages 的 **分支部署（main / root）**，Actions 提交到 `main` 后 Pages 会自动重新发布，无需额外部署 workflow。

> 注意：GitHub Actions 的 `schedule` 在仓库 60 天无提交活动时可能被自动暂停；如遇暂停，在 Actions 页面重新启用或手动触发一次即可。

### 如何手动触发 workflow

1. 打开仓库 → **Actions** 标签页。
2. 左侧选择 **Fetch Aluminum Price** → 点击右上角 **Run workflow** → 选择 `main` 分支 → **Run workflow**。
3. 等待任务变绿，仓库 `data/al_price.json` 会出现一次新提交，页面数据随之更新。

---

## 五、如何开启 GitHub Pages

仓库已包含静态页面 `index.html + app.js` 与 `data/` 数据文件，采用 **Deploy from a branch（分支部署）**，无需额外的 Pages 部署 workflow：

1. 打开仓库 → **Settings** → **Pages**（<https://github.com/P-AAA/al-price-tracker/settings/pages>）。
2. **Build and deployment → Source** 选择 **Deploy from a branch**。
3. **Branch** 选择 `main`，目录选择 `/ (root)`，点击 **Save**。
4. 等待约 1 分钟，访问：<https://p-aaa.github.io/al-price-tracker/>。

> 说明：GitHub 的 `GITHUB_TOKEN` 无法通过 API 自动创建用户仓库的 Pages 站点（会报 `Resource not accessible by integration`），因此首次开启需要在网页上点一次 Save；之后 `fetch-price.yml` 每次提交 `data/al_price.json`，Pages 会自动重新发布，无需再手动操作。

页面为纯静态 `index.html + app.js`，通过 `fetch('./data/al_price.json')` 读取数据，无后端、无任何推送通知。

---

## 六、页面功能说明

- **顶部**：最新铝价（大字）、数据日期（实际交易日）、记录日期、合约代码、数据来源（可点击追溯 `source_url`）、状态徽标（正常/存疑/滞后/失败）、抓取时间、备注。
- **中部**：Chart.js（CDN：`https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js`）绘制最近 30 天价格折线图；蓝点正常、橙点存疑、灰点滞后。
- **底部**：历史记录表格（日期、价格、来源、合约、状态、涨跌、备注），按日期倒序，涨跌相对上一条数值记录计算。
- **手工录入区**：独立表格展示 Mysteel 衢州元立插边板 / 废铝回收价，与沪铝期货价分开；可保存到浏览器本地并导出 `manual_prices.json`。
- **数据来源说明**：页面明确写出“主源为 SHFE 沪铝期货，备援为 MetalCharts，手工录入不自动抓取 Mysteel”。

---

## 七、系统边界与异常处理

- 本系统抓的是 **沪铝期货结算价/收盘价** 与 **MetalCharts 铝金属基准价**，**不是 Mysteel 衢州元立钢厂采购价**；页面不会把期货价标成钢厂采购价，两类价格分表展示、来源字段独立。
- 页面不包含任何推送/通知逻辑（无邮件、飞书、钉钉、Webhook、Server 酱等）。
- 所有价格记录均带 `source` 与 `source_url`，可追溯到具体接口 URL；`stale` 记录沿用原有效记录的 `source_url`，`failed` 记录 `source_url` 为空并在 `note` 说明失败原因。
- **如果 SHFE 端点未来不可用**：
  - 不要使用 Selenium、验证码识别、代理池等绕过手段。
  - 脚本本身会按顺序降级：SHFE 失败 → MetalCharts（若配置了 Key）→ 沿用上次有效值（stale）→ 无历史则 failed。
  - 可通过 GitHub Secrets/Variables 设置 `SHFE_KX_BASE_URL` 指向返回相同 JSON 结构的镜像或自建转发；若也没有可用端点，则只能人工在页面手工录入价格并提交 `data/manual_prices.json`，或在 `data/al_price.json` 中人工补录（需保留 `source` / `source_url` 并注明“人工”）。
  - 也可由人工下载 SHFE 官方日行情文件后放到可访问的静态地址，再把 `SHFE_KX_BASE_URL` 配置为该地址所在目录（文件名仍为 `kxYYYYMMDD.dat`）。

---

## 八、本地运行与验证

```bash
# 仅依赖 Python 3.9+ 标准库
python3 scripts/fetch_price.py
cat data/al_price.json
```

可选环境变量：

```bash
export METALCHARTS_API_KEY="mc_live_xxx"      # 配置后才启用备援
export SHFE_KX_BASE_URL="https://your-mirror.example.com/dailydata"
```

已完成的本地验证（2026-12-31）：

- SHFE `kx20261231.dat` 返回 200 但盘中无结算价/收盘价 → 自动回退 `kx20261230.dat`，主力 `al2703`，结算价 17830 元/吨，`data_date=2026-12-30`，`status=ok`。
- 偏离 >15% → `suspect`；双源失败 → `stale`（沿用上次有效值）；无历史且双源失败 → `failed`；同日重复运行 → 覆盖当天记录不重复；超过 90 天记录 → 自动裁剪；MetalCharts 未配置 Key → 跳过备援不伪造价格。
