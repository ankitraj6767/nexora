# Web vitals budgets

`scripts/check-web-vitals.mjs` measures lab Core Web Vitals for `apps/web` in Playwright's Chromium, using the
`web-vitals` library, and exits non-zero when a page is over budget. It complements
`scripts/check-web-budgets.mjs`, which caps shipped bytes: bytes are a cause, these are the effect.

## What is measured

Pages and budgets live in `scripts/web-budgets.json` under `vitals`. Today: the landing page (`/`) and a
public post (`/p/{postId}`), each loaded `runs` times cold and anonymous, on the `device` profile with the CPU
slowed `cpuSlowdown`×. The median is compared with the budget.

| Metric | Source                                                                              | Default budget |
| ------ | ----------------------------------------------------------------------------------- | -------------- |
| LCP    | `web-vitals` `onLCP`                                                                | 2500 ms        |
| CLS    | `web-vitals` `onCLS`                                                                | 0.1            |
| TBT    | Long tasks over 50 ms, from FCP to `settleMs` after `load` (proxy for lab TBT)      | 200 ms         |
| INP    | One click on the first `<h1>` after settling, via `onINP` (proxy; `<16` = no entry) | 200 ms         |

A page can override any default with `"budget": { "lcpMs": … }`. Raising a budget is a reviewed change, like
the byte budgets: say what changed and what conditions the new number was measured under.

These are lab numbers on one machine. They catch regressions (a render-blocking script, an image without
dimensions, a hydration-time long task). They are not field data, and they do not replace RUM.

## Running it

```sh
pnpm --filter @nexora/web build
NEXORA_API_URL=http://localhost:8080 pnpm --filter @nexora/web start --port 3100 &
pnpm --filter @nexora/web exec playwright install chromium   # once
node scripts/check-web-vitals.mjs                             # defaults to http://localhost:3100
```

Options: `--base-url`, `--api-url`, `--post-id <id>`, `--runs <n>`, `--page <name>`, `--budgets <file>`.
Without `--post-id` (or `WEB_VITALS_POST_ID`), the newest post from the API's anonymous
`GET /api/v1/posts/public` is used. If there is none, the script fails rather than skipping the page.

Exit status: `0` within budget, `1` over budget, `2` usage, input or environment error (no server, no public
post, a page that rendered nothing). In GitHub Actions each breach is an `::error` annotation, and the result
table is appended to the job summary.
