/**
 * OneNote API Client
 *
 * HTTP client for the Microsoft Graph OneNote API. Every method throws
 * OneNoteClientError on failure.
 */

import { FETCH_TIMEOUT_MS, MICROSOFT_GRAPH_BASE_URL } from "../constants.js";
import { validateMicrosoftUrl } from "../utils/validation.js";
import {
  OneNoteClientError,
  type OneNoteClientConfig,
  type OneNoteErrorCode,
} from "./types.js";

/** Retries after the first attempt. */
const MAX_RETRIES = 2;
/** Longest Retry-After we wait for before handing the error to the caller. */
const MAX_RETRY_DELAY_MS = 30_000;
const RETRY_BASE_DELAY_MS = 500;
const MAX_REDIRECTS = 3;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export interface GraphRequest {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /**
   * Path below the Graph version prefix, with every segment already encoded,
   * or an absolute URL on the configured Graph host (nextLink).
   */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON request body. */
  json?: unknown;
  /** Pre-serialized request body. Ignored when `json` is set. */
  body?: { content: string | Uint8Array<ArrayBuffer>; contentType: string };
  accept?: string;
}

export interface BinaryResponse {
  bytes: Uint8Array;
  contentType: string;
}

export class OneNoteClient {
  private readonly token: string;
  private readonly baseUrl: URL;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: OneNoteClientConfig) {
    this.token = config.token;
    const base = (
      config.baseUrl ??
      process.env["ONENOTE_GRAPH_BASE_URL"]?.trim() ??
      MICROSOFT_GRAPH_BASE_URL
    ).replace(/\/+$/, "");
    validateMicrosoftUrl(base, "graph");
    this.baseUrl = new URL(base);
    this.timeoutMs = config.timeoutMs ?? FETCH_TIMEOUT_MS;
    this.sleep =
      config.sleep ??
      ((ms): Promise<void> =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
  }

  /**
   * Resolve a path or link to a URL. Links must point at the configured Graph
   * host and version, so the access token is never sent anywhere else.
   */
  resolveUrl(path: string): URL {
    const basePath = this.baseUrl.pathname.replace(/\/+$/, "");
    if (path.startsWith("/")) {
      return new URL(`${this.baseUrl.origin}${basePath}${path}`);
    }

    let url: URL;
    try {
      url = new URL(path);
    } catch {
      throw new OneNoteClientError("Invalid link", "INVALID_REQUEST");
    }
    if (
      url.origin !== this.baseUrl.origin ||
      url.username !== "" ||
      url.password !== "" ||
      !url.pathname.startsWith(`${basePath}/`)
    ) {
      throw new OneNoteClientError(
        `Refusing to follow a link outside ${this.baseUrl.origin}${basePath}`,
        "INVALID_REQUEST"
      );
    }
    return url;
  }

  /** Make a request and parse a JSON response. Empty responses give `undefined`. */
  async json(request: GraphRequest): Promise<unknown> {
    const response = await this.send({
      accept: "application/json",
      ...request,
    });
    const text = await this.readBody(() => response.text());
    if (text.length === 0) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      const written = (request.method ?? "GET") !== "GET";
      throw new OneNoteClientError(
        `Received a non-JSON response from Microsoft Graph${written ? ". The request succeeded, so do not repeat it" : ""}`,
        "UNKNOWN",
        response.status
      );
    }
  }

  /** Make a request and return the response body as text. */
  async text(request: GraphRequest): Promise<string> {
    const response = await this.send({ accept: "text/html", ...request });
    return this.readBody(() => response.text());
  }

  /** Make a request whose response has no useful body. */
  async empty(request: GraphRequest): Promise<void> {
    const response = await this.send(request);
    await response.body?.cancel();
  }

  /**
   * Make a request whose result may be in the response headers. The body is
   * parsed when it is JSON and ignored otherwise, since the request succeeded.
   */
  async accepted(
    request: GraphRequest
  ): Promise<{ headers: Headers; data: unknown }> {
    const response = await this.send(request);
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
    return { headers: response.headers, data };
  }

  /** Download a binary body, refusing anything larger than `maxBytes`. */
  async binary(
    request: GraphRequest,
    maxBytes: number
  ): Promise<BinaryResponse> {
    const response = await this.send({ accept: "*/*", ...request });
    const tooLarge = (): OneNoteClientError =>
      new OneNoteClientError(
        `The file is larger than the ${maxBytes}-byte download limit`,
        "TOO_LARGE"
      );

    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      await response.body?.cancel();
      throw tooLarge();
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    await this.readBody(async () => {
      if (!response.body) return;
      const body = response.body as unknown as AsyncIterable<Uint8Array>;
      // Leaving the loop early cancels the stream.
      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > maxBytes) throw tooLarge();
        chunks.push(chunk);
      }
    });

    return {
      bytes: Buffer.concat(chunks),
      contentType:
        response.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  private async readBody<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof OneNoteClientError) throw error;
      throw mapNetworkError(error);
    }
  }

  /** Send with retries and same-host redirects. Returns only 2xx responses. */
  private async send(request: GraphRequest): Promise<Response> {
    const method = request.method ?? "GET";
    // PATCH (append) and POST must not be repeated unless Graph rejected them
    // with 429, which means they were not processed.
    const idempotent = method === "GET" || method === "DELETE";

    let url = this.resolveUrl(request.path);
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
    };
    if (request.accept !== undefined) headers["Accept"] = request.accept;
    let body = request.body?.content;
    if (request.json !== undefined) {
      body = JSON.stringify(request.json);
      headers["Content-Type"] = "application/json";
    } else if (request.body) {
      headers["Content-Type"] = request.body.contentType;
    }

    let attempt = 0;
    let redirects = 0;
    for (;;) {
      const init: RequestInit = {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      };
      if (body !== undefined) init.body = body;

      let response: Response;
      try {
        response = await fetch(url, init);
      } catch (error) {
        if (idempotent && attempt < MAX_RETRIES) {
          await this.sleep(RETRY_BASE_DELAY_MS * 2 ** attempt++);
          continue;
        }
        throw mapNetworkError(error);
      }

      if (response.ok) return response;

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (method !== "GET" || !location || redirects++ >= MAX_REDIRECTS) {
          throw new OneNoteClientError(
            "Microsoft Graph returned a redirect that was not followed",
            "UNKNOWN",
            response.status
          );
        }
        url = this.resolveUrl(new URL(location, url).href);
        continue;
      }

      if (
        RETRYABLE_STATUSES.has(response.status) &&
        (idempotent || response.status === 429) &&
        attempt < MAX_RETRIES
      ) {
        const delay =
          retryAfterMs(response.headers.get("retry-after")) ??
          RETRY_BASE_DELAY_MS * 2 ** attempt;
        if (delay <= MAX_RETRY_DELAY_MS) {
          attempt++;
          await response.body?.cancel();
          await this.sleep(delay);
          continue;
        }
      }

      throw await mapHttpError(response);
    }
  }
}

/** Parse Retry-After, given as seconds or as an HTTP date. */
export function retryAfterMs(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

const STATUS_ERRORS: Record<number, [OneNoteErrorCode, string]> = {
  400: ["INVALID_REQUEST", "Microsoft Graph rejected the request"],
  401: ["UNAUTHORIZED", "Invalid or expired access token"],
  403: ["FORBIDDEN", "Access forbidden by Microsoft Graph"],
  404: ["NOT_FOUND", "Resource not found"],
  409: ["CONFLICT", "Conflict"],
  412: ["CONFLICT", "Precondition failed"],
  413: ["TOO_LARGE", "Request too large for Microsoft Graph"],
  429: ["RATE_LIMITED", "Rate limit exceeded"],
};

async function mapHttpError(response: Response): Promise<OneNoteClientError> {
  const status = response.status;

  let apiMessage: string | undefined;
  try {
    const body = (await response.json()) as {
      message?: string;
      error?: { message?: string; code?: string };
    } | null;
    const message = body?.error?.message ?? body?.message;
    const code = body?.error?.code;
    apiMessage = message && code ? `${message} (${code})` : (message ?? code);
  } catch {
    // The error body is optional and may not be JSON.
  }

  const [code, label] =
    STATUS_ERRORS[status] ??
    (status >= 500
      ? (["SERVER_ERROR", `Server error (${status})`] as const)
      : (["UNKNOWN", `Unexpected error (${status})`] as const));

  return new OneNoteClientError(
    apiMessage ? `${label}: ${apiMessage}` : label,
    code,
    status,
    status === 429 || status >= 500,
    apiMessage
  );
}

function mapNetworkError(error: unknown): OneNoteClientError {
  const name = error instanceof Error ? error.name : undefined;
  if (name === "AbortError" || name === "TimeoutError") {
    return new OneNoteClientError(
      "Request timed out",
      "TIMEOUT",
      undefined,
      true
    );
  }
  return new OneNoteClientError(
    `Network error: ${error instanceof Error ? error.message : "unknown"}`,
    "NETWORK_ERROR",
    undefined,
    true
  );
}
