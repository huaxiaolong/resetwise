# Resetwise 项目指南

Resetwise 用 Node.js 提供网页和规划 API。网页与 Codex 插件都通过 `POST /api/plan` 调用同一个规划器。

## 本地预览

在仓库根目录运行 `node server.mjs`，打开 [本地首页](http://127.0.0.1:3000/)。预览、验收和给用户展示页面都使用本地 HTTP 地址。首页从站点根路径加载脚本、样式和 API，直接打开 HTML 文件会跳过开发服务。

## 按任务查阅

- **页面与交互**：入口是 [public/index.html](public/index.html)。改页面或需要处理端口占用时，参见[本地开发与验收](docs/local-development.md)。
- **自动重置预告**：服务端自动抓取，漏报、修正和撤回在[手动公告](data/reset-announcements.json)追加记录。配置和验收见[公告维护说明](docs/local-development.md#维护自动重置预告)。
- **额度计算**：在 [planner.js](planner.js) 实现规则，在 [planner.test.js](planner.test.js) 写出预期额度或时间窗口，运行 `node --test planner.test.js`。
- **规划 API 与路由**：[api/plan.mjs](api/plan.mjs) 处理规划请求、流式响应和方案令牌，[server.mjs](server.mjs) 接入本地 HTTP 服务。运行 `node --test server.test.mjs`。
- **Codex 插件**：先读[额度规划 Skill](codex-plugin/skills/plan-codex-quota/SKILL.md)。本地联调时将 `RESETWISE_BASE_URL` 设为开发服务的实际地址，运行 `node --test codex-plugin.test.mjs`。

需要全量回归时，在仓库根目录运行 `node --test`。
