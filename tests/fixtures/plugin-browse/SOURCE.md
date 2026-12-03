# Plugin Browse fixtures

Answers of `GET https://api.github.com/search/repositories?q=topic:climanager-plugin`, signed out, 2026-12-03.

- `search-topic-2026-12-03.json` — the 200 answer (one repository, `woorichicken/auth-queue`), fields cut to the ones a row
  reads plus a few it ignores.
- `rate-limited-2026-12-03.json` — the 9th request in a minute: status, the `x-ratelimit-*` headers and the body as GitHub sent
  them, with the caller's IP replaced by `192.0.2.1` (TEST-NET-1).

Read by T255 (unit) and T256 (app).
