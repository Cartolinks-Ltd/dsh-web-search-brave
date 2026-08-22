# @cartolinks-ltd/dsh-web-search-brave

A [Brave Search](https://brave.com/search/api/)-backed `WebSearchProvider` plugin for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) web capability seam (`ctx.web`). It calls Brave's `GET /res/v1/web/search` endpoint with `X-Subscription-Token` auth and maps the `web.results[]` vertical into the seam's normalized `WebSearchResult`, powering the harness's model-facing `web_search` tool through `dsh-tool-web`.

This is an **implementation** plugin: it registers a provider into `ctx.web`; it does not own the `ctx.web` key and it does not register a model-facing tool. Like the harness's shipped Exa, Perplexity, and DeepSeek search providers, it is a function/namespace plugin (`inject: ['web']`).

## Install

```sh
pnpm add @cartolinks-ltd/dsh-web-search-brave
```

Mount it in your composition (`cordis.patch.yml` bundle row, or the `$DSH_HOME/cordis.patch.yml` user layer), and point the web seam's selection at it:

```yaml
- id: web
  config:
    searchProvider: brave

- insert:
    - id: web-search-brave
      name: '@cartolinks-ltd/dsh-web-search-brave'
```

Supply the key as `BRAVE_API_KEY` in any launch-environment layer (shell, project `.env`, or `$DSH_HOME/.env`), or set `apiKey` in the row's config. Get a key at the [Brave Search API dashboard](https://api-dashboard.search.brave.com) — the free tier covers ordinary agent usage.

## Config

| Key | Default | Meaning |
|---|---|---|
| `apiKey` | omitted | Literal Brave API key. Prefer `apiKeyEnv` so no secret enters configuration; a non-empty literal wins. |
| `apiKeyEnv` | `BRAVE_API_KEY` | Credential reference resolved for each search through `ctx.credentials`, or from the launch environment when that seam is absent. A missing value fails the call as `WEB_PROVIDER_CREDENTIAL_MISSING`. |
| `baseURL` | `https://api.search.brave.com` | Endpoint base; `/res/v1/web/search` is appended. An unparseable value makes the provider unavailable. |
| `numResults` | (unset) | Default result count when a request carries no `maxResults`. Unset sends no `count`. Must be a positive integer. |

The plugin owns the `web-search-brave` settings section: on harness builds whose Plugins settings page ships a matching card, the key writes through the credentials domain (never into the settings file), and the endpoint and result default edit live — a committed change reaches the next search without a restart.

## Mapping

Brave returns no generated answer, so `content` is omitted. Each `web.results[]` entry maps to a `WebSearchSource`: `url` ← `url`, `title` ← `title`, `snippet` ← `description` rendered to plain text (highlight tags stripped, HTML entities decoded), `publishedAt` ← `page_age`. A URL-only entry is kept with the optional fields omitted — the seam declares them optional for exactly that. A request's `maxResults` wins over the configured `numResults` default and is sent as Brave's `count`, clamped to Brave's documented maximum of 20 (a larger value would fail the whole request with a validation error over a bound the seam truncates anyway); the final bound is enforced by the seam. Provider failures (HTTP errors, network failure, unparseable or wrong-shape bodies) surface as `WebError` `WEB_PROVIDER_ERROR`; an aborted request surfaces as `WEB_ABORTED`. HTTP redirects are rejected before the `Location` target is contacted and surface as `WEB_PROVIDER_ERROR`.

## Known limitations

- **Only the `web` vertical is read** — Brave's mixed response can also carry news, videos, and discussions verticals; those entries are not mapped.
- **Entity decoding is a fixed table** — the common entities Brave emits (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#x27;`, `&#39;`, `&nbsp;`) are decoded; an exotic numeric entity passes through as text.

## Develop

```sh
pnpm install
pnpm test        # vitest unit suite (fetch is mocked; no key needed)
pnpm typecheck
pnpm build       # emits lib/ via tsdown
```

## License

MIT © Cartolinks Ltd
