# 铝价多来源定时记录 + 静态 HTML 数据看板 + 表格导出

纯静态铝价系统：GitHub Actions 定时抓取多个公开来源，写入仓库 JSON；GitHub Pages 托管静态页面（`index.html + app.js + charts.js + export.js`），查看最新价、趋势、多来源对比、基差、状态分布、历史表，并导出 CSV / Excel / 图表 PNG。**不接入任何推送通知**。

- 线上看板：https://p-aaa.github.io/al-price-tracker/
- 仓库：https://github.com/P-AAA/al-price-tracker

> **口径声明**：自动抓取的是**公开期货 / 现货基准价**（SHFE 沪铝期货、CCMN 长江现货 A00铝、MetalCharts 备援），**不是 Mysteel 衢州元立钢厂采购价**。Mysteel 衢州元立插边板、废铝回收价、云金属/小程序展示价等只在页面“手工录入”区人工记录，系统**不自动抓取 Mysteel 或任何小程序**。

## 一、仓库结构

```
/
├── .github/workflows/fetch-price.yml   # 定时抓取 + 自动提交 data/al_price.json
├── scripts/fetch_price.py              # 多来源抓取主脚本（读取配置 → 调适配器 → 防呆 → 写回完整数组）
├── config/sources.json                 # 所有来源配置（enabled / priority / 口径 / 手工预设）
├── adapters/{__init__,common,shfe,ccmn,metalcharts,manual}.py   # 每源一个适配器
├── data/al_price.json                  # 自动抓取记录（永久保留历史）
├── data/manual_prices.json             # 人工录入记录
├── index.html / app.js / charts.js / export.js
├── README.md
└── .nojekyll
```

## 二、数据源明细（真实 URL、请求方式、字段、是否需 token、可用性）

| 来源 | 类别 / 市场 / 品种 | 请求 URL 与方式 | 字段与解析 | token | 2026-12-31 实测 |
|---|---|---|---|---|---|
| **SHFE 沪铝期货**（主源，priority=1） | 期货 / 上海期货交易所 / 沪铝主力（`al`） | `GET https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{YYYYMMDD}.dat`，普通 UA + `Referer: https://www.shfe.com.cn/`，从运行日往前最多 15 天（跳过周末） | 顶层 `report_date`、`update_date`、`o_curinstrument[]`；过滤 `PRODUCTGROUPID==al`、`PRODUCTID==al_f`、`DELIVERYMONTH` 为 4 位数字（排除“小计”）；主力 = `OPENINTEREST` 最大（并列取 `VOLUME` 最大），合约 `al`+`DELIVERYMONTH`；优先 `SETTLEMENTPRICE`，空则 `CLOSEPRICE`；涨跌取 `ZD2_CHG`（结算价口径）或 `ZD1_CHG`（收盘价口径）；`update_date` 取时间 | 否 | 可用。12-31 盘中 `kx20261231.dat` 返回 200 但结算价/收盘价为空，自动回退 `kx20261230.dat`：主力 `al2703`，结算价 **17,830 元/吨**，数据日期 2026-12-30 |
| **CCMN 长江现货 A00铝**（priority=2） | 现货 / 长江 / A00铝 | 见下方 CCMN 调研结论。实际：`GET https://alu.ccmn.cn/`（公开页面，服务端直出，无需登录） | 解析 `class="content1-text-div"` 且含“长江现货”+“A00铝”的块：`最低价：17,830`、`最高价：17,870`、`今日均价/涨跌：17,850 / -350`、日期 `12-31`（页面只显示 MM-DD，年份按运行日推断，跨年回退一年）；写入 `price_low / price_high / price_avg / change` | 否 | 可用。长江现货 A00铝：最低 **17,830**、最高 **17,870**、均价 **17,850**、涨跌 **-350**（与云金属展示一致） |
| **MetalCharts 备援**（priority=3） | 基准价 / 全球 / 铝 | `GET https://api.metalcharts.org/v1/prices?symbols=ALI`，头 `Authorization: Bearer $METALCHARTS_API_KEY` | 按官方文档解析 `data.ALI.price`、`data.ALI.timestamp`（转北京时间取日期/时间）、`currency`、`unit`；`change24h` → `change` | **是**，key 只从环境变量 / GitHub Secrets `METALCHARTS_API_KEY` 读取，**绝不硬编码**；文档 https://metalcharts.org/metals-api/docs（免费层约 200 次/月） | 无 key 返回 401，写入 `status=failed`、`price=null`（**不伪造**）；配 key 后可用（本地无 key 未实测返回体） |
| **人工录入**（type=manual） | 钢厂采购价 / 废铝 / 现货等 | 不发送任何网络请求 | 页面表单：日期、类型预设、品名/规格、类别、市场、来源标签、最低/最高/均价、涨跌、单位、来源链接、备注 | 否 | 可用。先存 localStorage，可下载 `manual_prices.json`、导出手工记录 CSV；长期保存由人工提交到 `data/manual_prices.json` |

### CCMN 接口调研结论（如实说明）

1. 历史价格页 `https://www.ccmn.cn/historyprice/` 内联 AJAX（POST JSON）：
   - `/shop/historyData/getProductSort`（参数 `marketVmid`）**公开可用**：`marketVmid=40288092327140f601327141c0560001`（长江现货）可列出品种，`A00铝` 的 `productSortVmid=40288092327157530132716d2960000c`，元/吨、含税。
   - `/shop/historyData/getPriceListAndDateTime`（`marketVmid`、`publishDate`）、`/shop/historyData/getPriceListStartAndEndTime` 与 `/shop/historyData/getPriceSumListStartAndEndTime`（`marketVmid`、`productSortVmid`、`startTime`、`endTime`）：**无登录实测均返回 `{"success":false,"errorCode":"-1","msg":"您好!请登录账号"}`，需要登录。** 本系统不使用需登录接口，也未绕过登录。
2. 实际使用公开页面 `https://alu.ccmn.cn/` 的服务端直出价格块作为 CCMN 来源入口（公开、无 token）。若页面改版或受限，适配器如实失败（`stale`/`failed`），不编造价格；此时可用“手工录入”记录长江 A00铝价格。
3. 页面只显示 `MM-DD`、无时分，因此 CCMN 记录 `time=null`，`note` 已说明。

### 如果 SHFE 端点不可用

- 不用 Selenium、破解 WAF、伪造 Cookie；该来源写 `stale`（沿用上次有效数据并标实际数据日期）或 `failed`（无历史数据，`price=null`）。
- 可把 `config/sources.json` 中 SHFE 的 `options.dat_url_template` 改为**人工提供的同结构 JSON 镜像地址**；结构不同则新增/修改 `adapters/` 适配器。
- 仍无法自动获取时在“手工录入”区人工录入（来源标签写清如“SHFE 人工抄录”）或提交到 `data/manual_prices.json`。**不伪造价格。**

## 三、配置驱动与新增来源

`config/sources.json`：`settings`（`retention_days=0` 永久保留、`deviation_threshold=0.15`、`cross_source_threshold=0.10`、超时、UA）；`sources[]`（`id/name/short_name/type(auto|manual)/adapter/enabled/priority/spec/category/market/unit/currency/homepage/options`）；`manual_presets[]`（手工预设）。

**新增自动来源（前端不用改）**：
1. 在 `adapters/` 新建模块（如 `adapters/newsrc.py`），暴露 `fetch(cfg, ctx) -> list[dict]`，`ctx={today, now, timeout, user_agent, config}`；返回字段至少 `price, price_low, price_high, price_avg, change, data_date, time, contract, source_url, note`（可选 `unit/currency`）；失败 `raise adapters.common.AdapterError("原因")`。
2. 在 `config/sources.json` 的 `sources` 追加一项（`adapter: "adapters.newsrc"`、`enabled: true`、`priority`、`spec/category/market/unit/currency`）。`enabled=false` 可临时停用。

主脚本按 `enabled` 与 `priority` 依次调用，单源失败不影响其他源；每天每个启用源都落一条记录（`ok/suspect/stale/failed`）。前端筛选器、图例、导出列由记录字段动态生成，不写死来源名，新增来源写入 JSON 后自动出现。

**新增手工来源**：在 `manual_presets` 追加预设（`label/category/spec/source_tag/market`），表单下拉框自动出现。

## 四、JSON 字段、状态与防呆

### data/al_price.json（数组，按日期升序，新记录追加在末尾）

**持久化规则**：默认**永久保留**，保留期 90 天限制已取消（`retention_days=0`）；脚本每次严格“**读取已有 JSON → 按 `date + spec + category + market + source` 判断更新或追加 → 写回完整数组**”，同一天重复运行只更新当天对应记录、不产生重复，历史记录原样保留，**禁止覆盖成只含当天数据的新文件**。

字段：`date`（记录日期/运行日 北京时间）、`time`（行情时间，CCMN 公开页无时分则 null）、`data_date`（**实际数据日期**，非交易日/未发布时保留最近交易日）、`spec`（沪铝主力/A00铝/铝）、`category`（期货/现货/基准价）、`market`（上海期货交易所/长江/全球）、`source`（来源显示名）、`source_id`、`source_url`（实际来源链接，可追溯）、`contract`（期货合约如 al2703）、`price`（单一价）、`price_low`、`price_high`（区间价）、`price_avg`（均价/主对比值）、`change`（涨跌）、`unit`、`currency`、`fetched_at`（ISO8601 +08:00）、`status`、`note`；SHFE 附带 `price_field`、`open_interest`、`volume`。

人工录入记录（`data/manual_prices.json`）：`date, time, data_date, spec, category(钢厂采购价/废铝/现货/基准价/期货/其他), market, source(来源标签), source_url, contract(null), price, price_low, price_high, price_avg, change, unit, currency, fetched_at/entered_at, status(ok), origin(manual), note`。人工记录单独表格/图表展示并带“人工录入，非自动抓取”标识，不进入自动多来源对比图。

### status 与防呆
- **ok**：抓取成功且无异常。
- **suspect**：① 相对同来源同 spec 同 category 同 market 上一条有效价（`status=ok`）偏离超过 **±15%**，标记 suspect 且**不覆盖上一次有效值**（suspect 不作为后续有效基准）；② 同日同 spec 同 category 的**不同来源**均价差异超过 **10%**，相关记录标 suspect 并在 `note` 提示人工核对。
- **stale**：某来源失败但有历史有效记录 → 沿用上次有效数据（价格、区间、涨跌、合约、source_url、data_date），标 stale 并写原因；当天全部自动源失败时全部为 stale/failed。
- **failed**：失败且从无有效数据（如未配 key），`price=null`，不伪造。

**Workflow 每次运行后的自查**：`git diff` 应能看到 `data/al_price.json` **末尾新增或更新了当天记录**，而不是整个文件被替换成单条记录；workflow 日志的 `git show --stat` 与 `git diff HEAD~1 -- data/al_price.json` 步骤就是直接检查方法。

**未来数据量大**：允许按年份拆分 JSON（如 `data/al_price_2027.json`），但**不得自动删除旧数据**，拆分需人工执行并同步前端加载列表。

## 五、GitHub Actions

- 主运行：北京时间 17:00 周一至周五 → UTC cron `0 9 * * 1-5`
- 兜底运行：北京时间 21:00 周一至周五 → UTC cron `0 13 * * 1-5`
- 手动触发：`workflow_dispatch`；push 触发路径：`scripts/fetch_price.py`、`adapters/**`、`config/sources.json`、workflow 本身
- 步骤：Checkout → Python 3.12 → `python scripts/fetch_price.py`（env `METALCHARTS_API_KEY` 来自 Secrets）→ 有变化则 `github-actions[bot]` 提交并推回 `main`（`permissions: contents: write`，push 前 `git pull --rebase --autostash origin main`）

**手动触发步骤**：仓库页 **Actions** → 左侧 **Fetch Aluminum Prices** → 右上 **Run workflow** → 分支 `main` → 绿色 **Run workflow**；30~60 秒后刷新可见新 run，日志末尾有 `[SUMMARY] ...`，bot 提交信息为 `chore(data): update aluminum prices YYYY-MM-DD HH:MM`。

**MetalCharts key（可选）**：**Settings → Secrets and variables → Actions → New repository secret**，名 `METALCHARTS_API_KEY`；未配置只记 failed，不影响 SHFE/CCMN。

## 六、开启 GitHub Pages

1. **Settings → Pages**；2. **Source** 选 **Deploy from a branch**；3. **Branch** 选 `main`、目录 `/ (root)` → **Save**；4. 等 1~2 分钟访问 https://p-aaa.github.io/al-price-tracker/ 。页面通过相对路径读取 `data/al_price.json`、`data/manual_prices.json`、`config/sources.json`。不要用 `actions/configure-pages` 工作流方式（本仓库 GITHUB_TOKEN 无权限创建 Pages 站点，已验证报 `Resource not accessible by integration`）。

## 七、页面功能

- **KPI**：最新价格（含区间）、日涨跌（金额与百分比，涨红跌绿）、数据日期（并显示记录日期）、来源/类别（自动或人工）、市场/合约、状态（正常 ok 绿 / 存疑 suspect 橙 / 滞后 stale 灰 / 失败 failed 红）。
- **来源说明横幅 + 页脚**：明确主源 SHFE、CCMN 长江现货、MetalCharts 备援，人工录入不自动抓取 Mysteel/小程序，不同类别不混为一谈。
- **筛选**：品种、类别、日期范围、市场多选、来源多选；变化时表格与所有图表同步；选项由数据动态生成。
- **Chart.js 图表（每图有“导出 PNG”按钮，白底 2 倍 PNG）**：
  1. 价格趋势折线：7/30/90 天切换；每条线为单一 `类别·品种·市场·来源`，不合并口径。
  2. 多来源/多市场对比：**仅同一 spec + 同一 category** 内按 `来源·市场` 分线，期货/现货/基准价/废铝/钢厂采购价不混图；筛选“全部”时自动选来源最多的口径并在图下注明。
  3. 基差/价差：`长江 A00铝现货均价 − SHFE 沪铝主力结算价` 单独序列（按记录日期配对，受日期范围与来源多选影响，不受品种/类别单选限制，图下注明口径）。
  4. 来源对比柱状图：当前口径下最新日期各来源/市场均价，柱色区分正常/存疑/滞后。
  5. 状态分布：当前筛选下 ok/suspect/stale/failed 数量环形图。
- **历史表格**：日期、时间、数据日期、品种、类别、市场、来源、最低、最高、均价/价格、涨跌、合约、状态、来源链接、备注。
- **手工录入区**（单独卡片/表格/柱状图，带“人工录入，非自动抓取”）：预设（衢州元立插边板-钢厂采购价、废铝回收价-废铝、云金属展示价-现货、其他）；可填最低/最高/均价（区间价自动取中值）、涨跌、单位、时间、来源链接、备注；存 localStorage（key `al_manual_prices_v1`）可删除本地；按钮 **下载 manual_prices.json**、**导出手工录入 CSV**（全部人工记录）。**localStorage 可能因清缓存/换设备丢失**，长期保存请下载 `manual_prices.json` 后提交/合并到仓库 `data/manual_prices.json`（纯静态站点不能直接写仓库文件，前端不硬编码任何 GitHub Token）。

### 导出
| 按钮 | 内容 | 格式 |
|---|---|---|
| 导出当前筛选 CSV | 当前筛选的自动记录 | CSV，**UTF-8 BOM**；列 `date,time,data_date,spec,category,market,source,source_url,contract,price,price_low,price_high,price_avg,change,unit,currency,fetched_at,status,note` |
| 导出当前筛选 Excel | 当前筛选 → `明细`、`汇总`（按 来源+类别+市场：最新日期、最新数据日期、最新价、记录区间均价、最新涨跌、记录数、异常记录数、同类最新均价比差、基差列、最新状态、最新来源链接）、`基差序列` | `.xlsx`（SheetJS CDN） |
| **导出全量历史 CSV** | **全部**自动记录（不受当前筛选限制，用于定期备份） | CSV（UTF-8 BOM） |
| **导出全量历史 Excel** | **全部**自动记录（不受当前筛选限制），`明细`、`汇总`、`基差序列` | `.xlsx` |
| 导出手工录入 CSV | 全部人工记录（仓库文件 + 本浏览器） | CSV（UTF-8 BOM） |
| 下载 manual_prices.json | 全部人工记录（可提交到 `data/manual_prices.json`） | JSON |
| 图表“导出 PNG” | 当前图表画布 | PNG |

## 八、系统边界与注意事项

1. 自动抓取的是公开的**沪铝期货价（SHFE 结算价/收盘价）**、**长江现货 A00铝区间/均价**、**MetalCharts 铝基准价（ALI）**；**不是** Mysteel 衢州元立钢厂采购价或废铝回收价。
2. 系统**不会自动抓取** Mysteel、微信小程序（如“云金属”）；相关价格只人工录入，页面用“人工录入，非自动抓取”区分，准确性由录入人负责。
3. 期货/现货/基准价/废铝/钢厂采购价在筛选、对比图（严格同 spec+category）、状态图、导出中均保留 `category`，不混图、不改口径。
4. 纯静态站点不能写仓库 JSON；手工录入只存 localStorage，长期保存靠下载后人工提交；前端不硬编码 Token。
5. 抓取失败只写 `stale`（沿用上次有效数据并标实际数据日期）或 `failed`（价格为空）；`suspect` 不覆盖历史有效值。
6. 合规抓取：只用公开、无需登录、允许自动访问的接口/页面；不用 Selenium 绕过 WAF；CCMN 历史 AJAX 需登录，未使用。
7. 非交易日：取最近交易日/页面数据并保留 `data_date`，`date` 仍为运行日。
8. CDN 依赖：Chart.js 4.4.7（jsdelivr）、SheetJS 0.20.3（cdn.sheetjs.com）；离线打开时图表/Excel 导出不可用，数据本身静态。

## 九、本地运行与调试

```bash
python3 scripts/fetch_price.py            # 读取旧数据 → 更新/追加当天 → 写回完整数组
python3 scripts/fetch_price.py --dry-run  # 只打印结果不写文件
METALCHARTS_API_KEY=xxx python3 scripts/fetch_price.py
python3 -m http.server 8000               # 本地预览 http://127.0.0.1:8000/
```

输出示例：

```
[OK] SHFE 沪铝期货: 17830.0 元/吨 数据日期 2026-12-30
[OK] CCMN 长江现货 A00铝: 17850.0 元/吨 数据日期 2026-12-31
[FAIL] MetalCharts 铝基准价: METALCHARTS_API_KEY 未配置（GitHub Secrets 未设置），跳过备援
[SUMMARY] 2026-12-31 自动来源 3 个；写入 3 条（新增 2，更新 1）；状态分布 {'ok': 2, 'failed': 1}；历史记录 1 → 3 条（永久保留，不自动删除）
```

## 十、验收对照

- Actions 按 `0 9 * * 1-5` / `0 13 * * 1-5` 定时运行并自动提交 `data/al_price.json`；每次只新增/更新当天记录，历史保留（Actions 日志 `git diff HEAD~1 -- data/al_price.json` 可查看）。
- Pages 打开可见：KPI、7/30/90 天趋势图、同口径多来源对比图、基差图、来源柱状图、状态分布、历史表、手工录入区（表+图+localStorage+下载 JSON/导出 CSV）。
- 筛选（品种/类别/日期/市场多选/来源多选）联动表格与全部图表。
- 导出：当前筛选 CSV（UTF-8 BOM）、当前筛选 Excel（多 sheet）、全量历史 CSV/Excel、手工录入 CSV/JSON、每图 PNG。
- 页面明确标注来源与口径，不把期货价标成衢州元立钢厂采购价；不接任何推送通知。
