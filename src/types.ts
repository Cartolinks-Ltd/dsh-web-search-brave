/**
 * Wire types for the Brave Search API (`GET
 * https://api.search.brave.com/res/v1/web/search`). Types only — no runtime
 * code. Brave nests web hits under `web.results[]`; each entry carries a URL,
 * optional title, an optional `description` (HTML-highlighted), and an
 * optional `page_age` publication timestamp.
 *
 * @module @deepseek-ai/dsh-web-search-brave/types
 */

/** One entry of Brave's `web.results[]`. */
export interface BraveWebResult {
  url: string
  title?: string | null
  /** Snippet text; may carry `<strong>` highlight tags and HTML entities. */
  description?: string | null
  /** Publication timestamp (ISO-like, e.g. `2026-01-01T00:00:00`). */
  page_age?: string | null
}

/** Brave's search response envelope; only the web vertical is read. */
export interface BraveSearchResponse {
  web?: { results?: BraveWebResult[] }
}

/** Brave's error response envelope (best-effort; fields vary by failure). */
export interface BraveError {
  error?: string | { detail?: string; code?: string; status?: number }
  message?: string
}
