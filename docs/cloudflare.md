# 从 GitHub 部署到 Cloudflare Workers

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) 直接连接 GitHub。无需 GitHub Actions 或 GitHub Secrets。

## 首次接入

1. 将包含 `wrangler.jsonc` 的代码推送到 GitHub。在 Cloudflare 控制台进入 Workers & Pages → Create application → GitHub，授权访问 `huaxiaolong/resetwise`。已有同名 Worker 时，在 Settings → Builds → Connect 连接仓库。
2. 按下表配置并部署。只需生产环境时，关闭非生产分支构建。
3. 在 Worker 的 Settings → Variables and Secrets 中将 `RESETWISE_PLAN_SECRET` 添加为 **Secret** 并部署。可用 `openssl rand -hex 32` 生成。只配置在运行环境，勿提交到 Git。未设置时规划接口返回 503，轮换后旧方案需重新计算。
4. 打开部署地址，确认首页能算出示例方案，检查 `/reset-announcements.json` 和 Cron 执行记录。之后推送到 `main` 会触发测试，通过后自动部署。

| 设置 | 值 |
| --- | --- |
| Worker 名称 | `resetwise`，与 Wrangler 配置一致 |
| 生产分支 | `main` |
| 根目录 | 仓库根目录 |
| 构建环境变量 | `NODE_VERSION=24` |
| 构建命令 | `node --test` |
| 部署命令 | `npx wrangler deploy` |

Wrangler 发布 `public/`，并[自动配置](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning) KV 绑定 `ANNOUNCEMENTS`。构建使用的 Cloudflare 令牌需有部署 Worker 和管理 KV 的权限。复杂规划可能超出免费套餐的 [CPU 限制](https://developers.cloudflare.com/workers/platform/limits/)，上线前请用实际卡片组合验证。

## 部署排查

- 手动部署成功但推送没有触发构建时，检查 Worker 的设置 → 构建。若显示 Git 帐户已断开，点击管理，在 GitHub 的 Cloudflare Workers and Pages 应用中确认授权列表包含 `huaxiaolong/resetwise`。公开仓库能被读取，仍可能缺少推送事件授权。保存后用下一次推送核对生产构建的提交号。
- 首次部署失败后，如果 Wrangler 提示 `resetwise-announcements` 已存在，先核实该命名空间属于此项目。在 Worker 的设置 → 绑定中添加 KV 命名空间，变量名填 `ANNOUNCEMENTS`，选择已有命名空间后重试构建。无需删除原有数据。

## 公告与迁移

[定时任务](https://developers.cloudflare.com/workers/configuration/cron-triggers/)按 UTC 每 15 分钟运行一次。首次配置可能需要 15 分钟生效。只有定时任务写入 KV。网页和规划 API 读取时将 KV 自动记录与 Git 公告合并，Git 修正优先。KV 不可用时返回 Git 公告。不同区域可能短暂读到不同版本。

Cloudflare 不会导入 Vercel Blob 中的历史。切换前请核对旧站公告，将需要保留且 Git 缺失的记录补入 `data/reset-announcements.json`。现有 Vercel 部署、域名和插件默认地址保持不变。插件可用 `RESETWISE_BASE_URL` 指向新站。

## 本地验证

使用 Node.js 24，运行 `npm ci`、`node --test` 和 `npx wrangler deploy --dry-run`。在仓库根目录的 `.dev.vars` 设置仅用于本地的 `RESETWISE_PLAN_SECRET`，再运行 `npx wrangler dev --local --port 8787`。打开 http://127.0.0.1:8787/ 检查首页。以下命令手动触发本地定时任务，会访问外部公告源，只写入本地 KV。

```sh
curl http://127.0.0.1:8787/cdn-cgi/local/scheduled
```
