"""适配器包：config/sources.json 中每个来源对应一个模块（adapters.shfe / adapters.ccmn / ...）。

新增自动来源步骤：
  1) 在 adapters/ 下新建模块，暴露 fetch(cfg: dict, ctx: dict) -> list[dict]
  2) 在 config/sources.json 的 sources 中追加一项，adapter 填模块路径（如 "adapters.newsrc"）
主脚本按 enabled 与 priority 依次加载，单个来源失败不影响其他来源。
"""
