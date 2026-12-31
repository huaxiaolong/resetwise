# 本地开发与验收

## 打开当前工作区的页面

1. 首次开发或依赖变更后先运行 `npm ci`。在仓库根目录运行 `node server.mjs`。如果本工作区的服务已经运行，直接复用。
2. 在浏览器打开终端打印的地址，默认是 [http://127.0.0.1:3000/](http://127.0.0.1:3000/)。若端口已被其他进程占用，运行 `RESETWISE_PORT=0 node server.mjs` 让系统分配可用端口。
3. 修改页面后刷新当前标签页。向用户展示时，在 Codex 内置浏览器打开该地址，并保持服务运行。首页出现示例的「按方案」额度，表示页面已收到本地规划 API 的结果。

## 维护自动重置预告

Cloudflare 的存储和定时任务见 [Workers 部署](cloudflare.md)。下文介绍本地与 Vercel 环境。

网页和规划 API 在需要自动补入公告时，都向 `/reset-announcements.json` 请求合并后的公告。只有公告内容对外公开。两个文件都放在同一个私有 Vercel Blob 存储中。

[部署构建](../build-announcements.mjs)和[定时任务](../api/refresh-announcements.mjs)调用同一个[发布函数](../reset-history.mjs)，合并 Git 和自动公告、去重，内容有变化时才写合并文件。部署不抓取推文，用户请求也不会触发合并。

- `reset-announcements.auto.json` 保存自动公告。首次发现新增公告时创建。抓取失败保留上次核验的数据。合并文件写入失败后，下一轮即使没有新帖也会重试。
- `reset-announcements.<版本>.json` 保存合并结果。版本取自 Git 公告内容摘要。Git 修正后，新部署读取新版本，旧部署无法覆盖新版本。仍有部署使用的文件需保留。
- 构建时生成 `data/reset-announcements.snapshot.json` 并打包进函数。Blob 不可用时，构建仍可用 Git 公告生成快照。公告接口读取合并文件失败时返回快照。规划 API 访问公告接口失败时也会使用快照。快照不含部署后才抓到的公告。
- [Git 文件](../data/reset-announcements.json) 保留原有历史，可补录漏报或纠错。同一来源优先使用 Git 中的全部记录，支持一帖多次重置。同一 ID 后续发布的改期和撤回保留此前的快照历史。同一分钟的多条预告沿用原有规则，只计一次。
- [采集器](../reset-collector.mjs) 从 [Codex Reset Alerts](https://t.me/s/codexresetalerts) 和 [AI Resets](https://ai-resets.com/) 提取候选链接。每次最多检查近三天最新的六条未知帖子。通过 FxTwitter 核对账号 ID、用户名、帖子 ID 和发帖时间。仅接受已支持的明确句型，按美西日期换算今天或明天的 PST/PDT 时刻。原帖时间优先。若原帖明确今天或明天重置但没写时刻，采用同一帖对应的 Telegram 截止时间（UTC）或 AI Resets 参考时间（北京时间），标注「预计」并参与规划。一个来源即可，两个来源时间冲突时跳过。预计时间须落在对应的美西日期内，允许截止到次日零点。单独的概率预测、未识别句型、改期和撤回需人工核实。

### 启用抓取

本地服务启动时先合并 `data/` 下的文件。修改 Git 公告后重启服务，或运行 `node build-announcements.mjs` 重新生成。启用本地抓取时运行 `RESETWISE_AUTO_REFRESH=1 node server.mjs`，启动时和每轮结束十五分钟后抓取。默认开发服务不访问外部数据源。运行 `node --test` 回归。

线上首次启用按以下步骤操作。

1. 为 Vercel 生产环境连接一个私有 Blob 存储。将 `BLOB_READ_WRITE_TOKEN` 仅用于服务端，勿写入网页或 Git。保留 Vercel 系统环境变量，构建和运行环境须能识别 `VERCEL_ENV=production`。预览部署只使用 Git 公告。
2. 运行 `npm ci` 安装依赖。Vercel 按 `vercel.json` 运行 `node build-announcements.mjs` 并发布 `public/`。没有配置 Blob 时仍可使用 Git 公告。
3. [Vercel Schedules](https://vercel.com/docs/schedules/quickstart) 每 15 分钟计划调用私有函数 `api/refresh-announcements`。Hobby 的调度浮动窗口为 15 分钟。打开 Observability → Schedules，选择 `refresh-announcements`，用 Run Schedule 试运行。查看执行记录和新增数量，再核对该 Vercel 部署的 `/reset-announcements.json`。并发版本冲突时保留已写入的版本，下一轮重试。

在 Schedules 中可停用任务，已有自动记录仍参与合并。若自动文件损坏，先备份并核对内容，再恢复上次有效版本。损坏期间用 Git 补录。

### 验证公告缓存

网页请求本站的 `/reset-announcements.json`。规划 API 请求相同路径，生产环境使用 `VERCEL_PROJECT_PRODUCTION_URL`，缺省时回退到 `codex-resetwise.pages.dev`。预览环境使用 `VERCEL_URL`，本地使用开发服务的实际端口。

浏览器每次请求都重新验证。Vercel CDN 缓存公告 900 秒，不另外延长过期内容的服务时间。定时抓取和 CDN 缓存各有自己的周期。抓取完成后，已缓存的旧公告还可能显示近 15 分钟。[CDN 按区域提供缓存](https://vercel.com/docs/caching/cdn-cache)，不同域名和区域可能分别回源。缓存不能保证全球每 15 分钟只读一次 Blob，也不能保证始终在[免费额度](https://vercel.com/docs/vercel-blob/usage-and-pricing)内。

将 `VERCEL_PROJECT_PRODUCTION_URL` 设为待测 Vercel 项目的生产域名（不含协议）。部署后从同一网络连续运行两次以下命令，检查响应中的 [`x-vercel-cache`](https://vercel.com/docs/headers/response-headers#x-vercel-cache)。`HIT` 表示命中缓存，首次请求可能为 `MISS`。本地 HTTP 服务无法验证 Vercel CDN 命中情况。

```sh
curl --silent --show-error --dump-header - --output /dev/null "https://${VERCEL_PROJECT_PRODUCTION_URL}/reset-announcements.json"
```

### Git 补录与修正

将记录追加到 Git 文件的数组末尾。到点后保留记录，历史条数不受单份方案最多 3 条的限制。

- 每次重置使用唯一的 `id`。一条帖子预告多次重置时，为每个时刻建一条记录，可在帖子 ID 后加序号，共用同一个 `sourceUrl`。
- `sourceUrl` 指向原帖，`text` 保留原文。`postedAt` 是发帖时间，`resetAt` 是预计重置时间，两者均用带 `Z` 的 UTC 时间。换算 “tomorrow” 时先确定发帖人在原文所用时区的日期。
- 原文给出大约时间时使用 `precision: "approximate"`，明确给出确定时间时使用 `"exact"`。有效预告用 `status: "scheduled"`。如果作者另发帖子改期或撤回，追加一条相同 ID 的记录，填入新帖的发布时间、链接和原文。改期更新 `resetAt`，撤回用 `"withdrawn"` 并保留上次预计时刻。这样可以按额度快照还原当时已知的预告。
- Git 补录随部署生效。可在本地查看[公告 JSON](http://127.0.0.1:3000/reset-announcements.json)。在公告发布后、重置前取同一份额度快照，核对网页和 Skill 采用的时刻，再确认移除预告后重新计算可以得到空清单。

调用 `POST /api/plan` 首次计算时，`input.resetMode` 取 `auto` 表示可补入公告，取 `explicit` 表示使用请求中的最终清单（包括空数组）。结果中的 `effectiveResets` 记录本次采用的时刻。后续拖动使用方案令牌，Skill 预填链接使用这份已确定的清单。

## 按改动验收

- **布局或交互**：在本地页面操作受影响的控件。导航和布局改动检查手机与桌面宽度，确认标签可读、控件可点击。
- **时间线拖动**：用首页示例选中第 3 张卡，将它拖到续订后的等额度时段。松手后确认时段收起、用卡时刻更新、预计总额度与拖动前相同。再次选卡应能展开时段。打开「允许降低额度」，选一个会改变总额度的时刻，核对调整前后的数值，再在全屏时间线点「恢复初始方案」核对原始时刻和总额度。
- **用卡时段 API**：`POST /api/plan` 的 `windows` 和 `move` 请求使用同一个布尔参数 `allowQuotaChange`。省略或传 `false` 时，查询和移动均以当前方案的预计总额度为准。传 `true` 时，查询可包含其他可行时段，移动会返回重新计算的方案。修改这项约定后运行 `node --test planner.test.js server.test.mjs`。
- **中英文文案**：首页静态文案使用 `data-i18n`，动态文案由 [app.js](../public/app.js) 调用 `t()`，英文翻译在 [i18n.js](../public/i18n.js)。切换中英文核对实际文案。修改语言选择或记忆行为时运行 `node --test i18n.test.js`。
- **新增页面或资源**：在 [server.mjs](../server.mjs) 的 `assets` 路由表中登记需要对外提供的路径，通过本地 URL 验证。调整静态路由或 API 后运行 `node --test server.test.mjs`。
