# Nexora Creator Studio

The management surface for creators and businesses — a third Next.js client alongside `apps/web`
(the public app) and `apps/admin` (the staff console). It shares the same design tokens, the same
BFF/httpOnly-cookie session model, and the same centralised API client.

## What it does

Everything here is wired to the real API. There are no placeholder screens.

- **Sign in** — two-step (`/auth/login` then `/auth/mfa` when a factor is enrolled). Uses your
  existing Nexora account; accounts are created in the public app.
- **Overview** — your profile, recent engagement computed from `GET /posts/mine`, and a pages summary.
- **Content** — compose a post (`POST /posts`), review your posts with their real reaction/comment/
  share counts, see posts held for community approval (`/posts/mine/pending`), delete, and open
  per-post insights (`GET /posts/{id}/insights` for totals, impressions and estimated unique viewers;
  reaction mix from `GET /reactions/POST/{id}`).
- **Pages** — list the pages you administer (`/pages/mine`), create one, edit details, publish /
  unpublish, view the role roster, request verification, and read follower-growth insights.
- **Audience** — your combined reach across your profile and pages, plus 30 days of profile follower
  gains, losses and running total (`GET /creators/me/followers/series`).

## Running it

```bash
pnpm --filter @nexora/creator-studio dev      # http://localhost:3300
pnpm --filter @nexora/creator-studio build
pnpm --filter @nexora/creator-studio typecheck
pnpm --filter @nexora/creator-studio lint
```

## Configuration

| Variable                       | Default                 | Meaning                                                                   |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------------- |
| `NEXORA_API_URL`               | `http://localhost:8080` | Where the backend API lives.                                              |
| `NEXORA_CREATOR_COOKIE_SECURE` | unset → `true` off dev  | Force `Secure` on session cookies. Set `false` only for local plain-HTTP. |
| `NEXT_PUBLIC_APP_VERSION`      | `0.1.0`                 | Sent as `X-Nexora-App-Version` for the server's version floor.            |

Session cookies are named `nxcr_at` / `nxcr_rt` — distinct from the public app (`nx_`) and the
console (`nxs_`) so the three sessions stay independent when served from one host.

## What is deliberately not here

- **Audience demographics.** The API does not compute them (no lawful basis yet), so the studio does
  not chart them. Page follower growth is gross additions only (page unfollows are not counted) and is
  labelled that way; per-post impressions are shown only as totals, never as who viewed.
- **Media in the composer.** The composer is text + audience today; media upload is a follow-up that
  belongs with the signed-URL upload flow.
- **Role assignment on pages.** The roster is shown read-only; assigning roles needs handle search,
  which lives in the main app.
