<div align="center">

# Resetwise · Codex 重置卡与额度规划器

计算 Codex 重置卡什么时候用，并比较续订、换档或到期不续订时的预计可用额度。

[**打开计算器**](https://codex-resetwise.vercel.app/) · [重置卡使用指南](https://codex-resetwise.vercel.app/zh/codex-reset-cards.html) · [English](README.md)

</div>

<p align="center">
  <img src="docs/resetwise-preview.jpg" width="460" alt="时间线上安排了三张重置卡，按方案预计可用 916%，不用卡预计可用 686%">
</p>

## 可以规划什么

- **安排多张重置卡。** 查看每张卡的使用时段，以及它给整套方案增加的预计可用额度。
- **在时间线上调整用卡。** 选中一张卡，拖到其他可用时段。默认保持预计总额度。打开「允许降低额度」可比较更多时段。
- **纳入额度规则和作息。** 可设置周额度、5 小时窗口和最多 3 条自动重置公告。健康模式按可用时段规划。

个人方案会预填适用的自动重置预告，可查看 X 原帖并修改预计时间。网页和 Skill 使用同一份[公告历史](https://codex-resetwise.vercel.app/reset-announcements.json)。

## 在 Codex 中使用 Skill

Skill 默认把规划输入发到 Resetwise 线上服务计算。安装后可直接在 Codex 中使用，无需启动本地服务。

1. 登录 Codex，并确认 Codex 环境可以运行 Node.js。
2. 把 [Skill 目录](codex-plugin/skills/plan-codex-quota)的 GitHub 链接贴给 Codex，请它用 `$skill-installer` 安装。
3. 在 Codex 中运行 `$plan-codex-quota`。

Skill 会读取剩余额度和重置卡。按提示补充订阅到期时间及缺失的卡片信息。iOS 订阅按预计 3 天宽限期计算，可指定其他天数。拿到方案后，可以在 Codex 里继续找预计总额度相同的安排，也可以打开预填链接，在网页上拖动卡片。

<details>
<summary>本地开发、测试与部署</summary>

先运行 `npm ci` 安装依赖。运行 `node server.mjs` 启动开发服务，再打开[本地网页](http://127.0.0.1:3000/)。测试 Skill 时，可在它的运行环境中设置 `RESETWISE_BASE_URL=http://127.0.0.1:3000` 来连接本地服务。

```sh
node --test
```

已在 Node.js 24 上验证。

[Cloudflare Workers 部署](docs/cloudflare.md)使用 Workers Builds 直连 GitHub。推送到 `main` 后自动测试并部署。Cron 每 15 分钟抓取公告，自动记录保存在 Workers KV。

Vercel 发布 `public/` 并通过 `api/plan.mjs` 运行规划器。多实例部署时，在服务端为各实例设置同一个随机的 `RESETWISE_PLAN_SECRET`，用于签名和验证方案令牌。

[启用自动抓取](docs/local-development.md#启用抓取)只需一个私有 Vercel Blob 存储。部署和定时任务合并公告。网页和规划 API 通过 CDN 读取 `/reset-announcements.json`，缓存 15 分钟。Blob 不可用时，公告接口返回包含 Git 公告的部署快照。

</details>

代码采用 [MIT 许可证](LICENSE)。
