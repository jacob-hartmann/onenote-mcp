/**
 * OneNote API Types
 *
 * Shared types for OneNote client and auth modules.
 */

/** Error codes returned by the OneNote client */
export type OneNoteErrorCode =
  | "MISSING_TOKEN"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_REQUEST"
  | "CONFLICT"
  | "TOO_LARGE"
  | "RATE_LIMITED"
  | "SERVER_ERROR"
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "UNKNOWN";

/**
 * Typed error for OneNote API operations.
 */
export class OneNoteClientError extends Error {
  constructor(
    message: string,
    public readonly code: OneNoteErrorCode,
    public readonly statusCode?: number,
    public readonly retryable = false,
    public readonly apiMessage?: string
  ) {
    super(message);
    this.name = "OneNoteClientError";
  }
}

/** OneNote client configuration */
export interface OneNoteClientConfig {
  token: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Delay function used between retries. */
  sleep?: (ms: number) => Promise<void>;
}
