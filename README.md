<div align="center">

# Resetwise · Codex Reset Card & Quota Planner

Find when to use your Codex reset cards and compare how much quota you can use if you renew, change plans, or let your subscription expire.

[**Open the calculator**](https://codex-resetwise.pages.dev/) · [Reset card guide](https://codex-resetwise.pages.dev/codex-reset-cards) · [简体中文](README.zh-CN.md)

</div>

<p align="center">
  <img src="docs/resetwise-preview.jpg" width="460" alt="Three cards scheduled on the timeline, with 916% projected usable quota compared with 686% without cards">
</p>

## What you can plan

- **Use multiple reset cards.** See when to use each card and how much usable quota it adds.
- **Adjust a card on the timeline.** Select a card and drag it to another available window. By default, moves preserve the projected total. Turn on **Allow lower quota** to explore more times.
- **Fit your limits and schedule.** Account for weekly quotas, optional 5-hour windows, and up to three announced resets. Use Healthy mode to plan around your waking hours.

Personal plans include applicable reset announcements. You can check the source post on X and edit the estimated time. See the Cloudflare site’s [announcement history](https://codex-resetwise.pages.dev/reset-announcements.json).

## Codex skill

The skill sends planning inputs to the hosted Resetwise planner by default. You can run it directly in Codex without starting a local server.

1. Sign in to Codex and make sure Node.js is available in its environment.
2. Paste the GitHub link to the [skill directory](codex-plugin/skills/plan-codex-quota) into Codex and ask it to install the skill with `$skill-installer`.
3. Invoke `$plan-codex-quota` in Codex.

The skill reads your remaining quota and reset cards. Provide your subscription expiry and any missing card details when prompted. For iOS subscriptions, the estimated grace period defaults to 3 days and can be adjusted. Once you have a plan, ask Codex for another schedule with the same projected total, or open the prefilled link to drag cards on the timeline.

<details>
<summary>Local development, tests, and deployment</summary>

Install dependencies with `npm ci`. Run the development server with `node server.mjs` and open [the local site](http://127.0.0.1:3000/). To test the skill against this server, set `RESETWISE_BASE_URL=http://127.0.0.1:3000` in the skill's environment.

```sh
node --test
```

Tested with Node.js 24.

For [Cloudflare](docs/cloudflare.md), connect both Pages (website) and Workers Builds (API) to GitHub. Each deploys independently on pushes to `main`. Use Worker name `resetwise`, production branch `main`, build command `node --test`, and deploy command `npx wrangler deploy`. Set the runtime secret `RESETWISE_PLAN_SECRET` before using the planner. Cron collects announcements every 15 minutes and stores them in Workers KV.

Vercel serves `public/` and runs the planner through `api/plan.mjs`. When deploying multiple instances, set the same randomly generated `RESETWISE_PLAN_SECRET` on each server to sign and verify plan tokens.

[Automatic collection](docs/local-development.md#启用抓取) uses one private Vercel Blob store. Builds and scheduled runs merge the announcements. The website and planner API both fetch `/reset-announcements.json` through the CDN, which caches it for 15 minutes. If Blob is unavailable, the endpoint serves the deployment snapshot, which includes the announcements tracked in Git.

</details>

The code is available under the [MIT License](LICENSE).
