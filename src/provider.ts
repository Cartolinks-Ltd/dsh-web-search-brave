/**
 * `BraveSearchProvider`: a `WebSearchProvider` backed by the Brave Search API
 * (`GET /res/v1/web/search` with `X-Subscription-Token` auth). It renders each
 * result's HTML-highlighted `description` to plain text for `snippet`, maps
 * `page_age` to `publishedAt`, keeps URL-only entries (the seam's optional
 * fields exist for exactly that), and omits `content` because Brave returns no
 * generated answer.
 *
 * Options are resolved per search, not captured at construction: the settings
 * section is live, so a committed endpoint or key-reference change must reach
 * the NEXT search without re-registration.
 * @module @deepseek-ai/dsh-web-search-brave/provider
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@deepseek-ai/dsh-web'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { BraveError, BraveSearchResponse, BraveWebResult } from './types.ts'

/** Stable id this provider registers under. */
export const BRAVE_PROVIDER_ID = 'brave'

/** Default Brave Search endpoint base; `/res/v1/web/search` is the operation. */
export const BRAVE_DEFAULT_BASE_URL = 'https://api.search.brave.com'

/**
 * Brave's documented maximum `count`. A larger request 422s outright, which
 * would fail the whole search over a bound the seam truncates anyway, so the
 * sent value is clamped here and the seam still enforces the requested limit.
 */
export const BRAVE_MAX_COUNT = 20

/** Attribution header sent on every request. Bump with the package version. */
const USER_AGENT = 'deepseek-harness/0.0.1'

/** Resolved provider options for one search (the plugin's `apply` supplies defaults). */
export interface BraveSearchProviderOptions {
  /** Literal Brave API key; when present it wins over {@link resolveApiKey}. */
  apiKey?: string
  /** Resolve the key from the credential plane for one search. */
  resolveApiKey?: () => Promise<string | undefined>
  /** Credential reference named in diagnostics when no key resolves. */
  apiKeyEnv?: CredentialRef
  /** Endpoint base; `/res/v1/web/search` is appended. */
  baseURL: string
  /** Default result count when a request carries no `maxResults`. */
  numResults?: number
}

/**
 * Render Brave's HTML-highlighted description to plain snippet text: strip
 * tags (`<strong>` markers), then decode the entities Brave emits. Decoding
 * follows stripping so a literal `&lt;strong&gt;` in page text survives as
 * text instead of becoming a tag to strip.
 * @param html - the raw `description` value.
 * @returns the plain-text rendering, whitespace-trimmed.
 */
export function plainSnippet(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, '\'')
    .replace(/&nbsp;/g, ' ')
    .trim()
}

/**
 * Map one Brave web result to a normalized source. Unlike Exa's
 * highlight-less entries, a Brave entry without a description still names a
 * real result, so it is kept with `snippet` omitted — the seam's optional
 * fields exist for URL-only sources.
 * @param result - one entry of Brave's `web.results[]`.
 * @returns the normalized source.
 */
export function mapBraveResult(result: BraveWebResult): WebSearchSource {
  const snippet = result.description == null ? '' : plainSnippet(result.description)
  return {
    url: result.url,
    ...result.title != null && result.title.length > 0 ? { title: result.title } : {},
    ...snippet.length > 0 ? { snippet } : {},
    ...result.page_age != null && result.page_age.length > 0 ? { publishedAt: result.page_age } : {},
  }
}

/**
 * Map a Brave response envelope to a normalized search result.
 * @param response - the parsed `GET /res/v1/web/search` response body.
 * @returns the normalized result; Brave returns no generated answer, so
 *   `content` is omitted, and the seam owns the final `maxResults` truncation.
 */
export function mapBraveResponse(response: BraveSearchResponse): WebSearchResult {
  const sources = (response.web?.results ?? []).map(mapBraveResult)
  return { sources, truncated: false }
}

/**
 * Reduce one configured endpoint to the base the request path appends to.
 * The predictable misconfiguration is pasting the full operation URL (or a
 * trailing slash) into the endpoint field; both would double the path into a
 * request Brave can only 404. Only that exact suffix is stripped — anything
 * else stays a literal claim about the endpoint.
 * @param baseURL - the configured endpoint base.
 * @returns the base without a trailing slash or duplicated operation path.
 */
export function normalizeBaseUrl(baseURL: string): string {
  const trimmed = baseURL.replace(/\/+$/, '')
  return trimmed.endsWith('/res/v1/web/search')
    ? trimmed.slice(0, -'/res/v1/web/search'.length)
    : trimmed
}

/** The Brave-backed search provider; HTTP redirects fail as `WEB_PROVIDER_ERROR`. */
export class BraveSearchProvider implements WebSearchProvider {
  readonly id = BRAVE_PROVIDER_ID

  /**
   * @param resolveOptions - the currently authoritative options; read once per
   *   `available()` answer and once per search.
   */
  constructor(private readonly resolveOptions: () => BraveSearchProviderOptions) {}

  available(): boolean {
    const options = this.resolveOptions()
    return ((options.apiKey?.length ?? 0) > 0 || options.resolveApiKey !== undefined)
      && isValidBaseUrl(options.baseURL)
      && (options.numResults === undefined || isPositiveInteger(options.numResults))
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    // One snapshot for the whole operation: credential resolution awaits, and
    // a settings write landing inside that await must not send the key
    // resolved from the old section to the endpoint named by the new one.
    const options = this.resolveOptions()
    const apiKey = await this.apiKey(options, signal)
    signal?.throwIfAborted()
    // A per-request bound wins over the configured default; either may be absent.
    const count = request.maxResults ?? options.numResults
    const query = new URLSearchParams({
      q: request.query,
      ...count !== undefined ? { count: String(Math.min(count, BRAVE_MAX_COUNT)) } : {},
    })
    let response: Response
    try {
      response = await fetch(`${normalizeBaseUrl(options.baseURL)}/res/v1/web/search?${query}`, {
        method: 'GET',
        redirect: 'error',
        headers: {
          'x-subscription-token': apiKey,
          'accept': 'application/json',
          'user-agent': USER_AGENT,
        },
        ...signal !== undefined ? { signal } : {},
      })
    } catch (error: unknown) {
      if (isAbortError(error)) throw new WebError('Brave search aborted', 'WEB_ABORTED', { cause: error })
      throw new WebError(`Brave search request failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }

    if (!response.ok) {
      const status = response.status
      let message = `Brave API error (HTTP ${status})`
      try {
        const parsed = await response.json() as BraveError
        const detail = typeof parsed.error === 'string' ? parsed.error : parsed.error?.detail ?? parsed.message
        if (detail !== undefined && detail.length > 0) message = detail
      } catch (error: unknown) {
        // An abort fired mid-body must surface as WEB_ABORTED, not be swallowed
        // into a generic HTTP-error message — cancellation is not a provider
        // error (the seam's cancellation contract).
        if (isAbortError(error)) throw new WebError('Brave search aborted', 'WEB_ABORTED', { cause: error })
        // Otherwise: the HTTP status is already captured in `message` above; a
        // malformed/non-JSON error body (normal for gateway 5xx/429s) can only
        // cost a richer provider message, never the real error.
      }
      throw new WebError(message, 'WEB_PROVIDER_ERROR')
    }

    try {
      const payload = await response.json() as BraveSearchResponse
      return mapBraveResponse(payload)
    } catch (error: unknown) {
      if (isAbortError(error)) throw new WebError('Brave search aborted', 'WEB_ABORTED', { cause: error })
      throw new WebError(`Brave returned an unprocessable response body: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
  }

  /** The key one search sends: the literal, else the credential plane, else the loud refusal. */
  private async apiKey(options: BraveSearchProviderOptions, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    if (options.apiKey !== undefined && options.apiKey.length > 0) return options.apiKey
    let resolved: string | undefined
    try {
      resolved = await (options.resolveApiKey?.() ?? Promise.resolve(undefined))
    } catch (error: unknown) {
      if (signal?.aborted === true || isAbortError(error)) {
        throw new WebError('Brave search aborted', 'WEB_ABORTED', { cause: error })
      }
      throw new WebError(
        `Brave search credential resolution failed: ${String(error)}`,
        'WEB_PROVIDER_ERROR',
        { cause: error },
      )
    }
    if (resolved !== undefined && resolved.length > 0) return resolved
    const ref = options.apiKeyEnv ?? 'BRAVE_API_KEY'
    throw new WebError(
      `Brave search has no API key for "${ref}"; store it through the Plugins settings card,`
      + ' export it in the launching environment, or set a literal "apiKey" in the'
      + ' web-search-brave config',
      'WEB_PROVIDER_CREDENTIAL_MISSING',
    )
  }
}

/** True when `baseURL` parses as an absolute URL (a cheap local config check). */
function isValidBaseUrl(baseURL: string): boolean {
  return URL.canParse(baseURL)
}

/** True for a request limit that can be sent to Brave (a positive whole number). */
function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

/** True for a fetch/`AbortSignal` abort, surfaced as `WEB_ABORTED`. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}
