/**
 * Types for the Best Temp Mail API.
 *
 * These mirror the shapes documented in the OpenAPI spec at
 * https://api.best-tempmail.com/v1/openapi.json
 */

/** Plan a key belongs to. Free callers use no key at all. */
export type Plan = "free" | "founders" | "developer" | "pro" | "growth";

export interface TempMailOptions {
  /**
   * Paid plan key. Omit it to use the free tier, which needs no key but is
   * rate limited per IP and cannot use webhooks, OTP extraction or
   * attachment downloads.
   */
  apiKey?: string;
  /** Override the API base. Rarely needed outside testing. */
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeout?: number;
  /**
   * Retry attempts for transient failures: network errors, 429 and 5xx.
   * Default 2. Set 0 to disable. Requests that failed for a reason retrying
   * cannot fix (401, 402, 404) are never retried.
   */
  maxRetries?: number;
  /** Extra headers sent with every request. */
  headers?: Record<string, string>;
}

export interface Inbox {
  address: string;
  createdAt: string;
  /** 2 hours after creation on Free and Developer, 24 hours on Pro. */
  expiresAt: string;
}

export interface MessageSummary {
  id: string;
  from: string;
  subject: string;
  date: string | null;
  hasAttachments: boolean;
}

export interface Attachment {
  /**
   * Position in this message. Use this to download, not an id: attachment
   * ids are regenerated on every read and do not survive a round trip.
   */
  index: number;
  filename: string;
  mime: string;
  /** Bytes. */
  size: number;
  /** Whether the current plan can download this particular attachment. */
  downloadable: boolean;
  downloadUrl?: string;
  /** Plan needed, when the current one is too low. */
  requiresPlan?: string;
}

export interface Message {
  id: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  text: string;
  html: string;
  attachments: Attachment[];
}

export interface OtpResult {
  messageId: string;
  /**
   * The extracted code, or null when nothing scored highly enough to be
   * trusted. A null is deliberate: a wrong code fails a test in a way that is
   * hard to trace back.
   */
  code: string | null;
  confidence: "high" | "medium" | "low" | "none";
  /** Runners-up, so a questionable pick can be inspected. */
  candidates: Array<{ code: string; score: number }>;
}

export interface AttachmentFile {
  filename: string;
  mime: string;
  size: number;
  /** Raw bytes. */
  content: Uint8Array;
}

export interface WebhookRegistration {
  url: string;
  /** Shown once, at registration. Store it to verify incoming signatures. */
  secret: string;
}

export interface WebhookDelivery {
  attempt: number;
  statusCode: number | null;
  error: string | null;
  address: string;
  messageId: string;
  deliveredAt: number;
}

export interface WebhookInfo {
  url: string;
  status: string;
  createdAt: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  consecutiveFailures: number;
  recentDeliveries: WebhookDelivery[];
}

/** Payload POSTed to a registered webhook URL. */
export interface WebhookPayload {
  event: "message.received";
  /** Unix seconds. */
  timestamp: number;
  address: string;
  message: MessageSummary;
}

export interface RateLimit {
  limit: number;
  remaining: number;
  /** Unix seconds at which the hourly window resets. */
  reset: number;
}

/**
 * Search filters. Text filters match case-insensitively as substrings.
 * Encode nothing yourself: the client does it.
 */
export interface MessageFilters {
  from?: string;
  subject?: string;
  /** Matches sender, subject or body. */
  q?: string;
  /** Matches the To address, e.g. "+signup" for plus-addressed mail. */
  to?: string;
  body?: string;
  excludeFrom?: string;
  excludeSubject?: string;
  attachmentName?: string;
  /** Extension or MIME fragment, e.g. "pdf". */
  attachmentType?: string;
  hasAttachments?: boolean;
  hasCode?: boolean;
  hasLink?: boolean;
  /** ISO 8601 time; only mail received at or after it. */
  sinceTime?: string;
  /** ISO 8601 time; only mail received before it. */
  until?: string;
}

export interface ListOptions extends MessageFilters {
  /** 1 to 200, default 100. */
  limit?: number;
  offset?: number;
  order?: "newest" | "oldest";
}

export interface WaitOptions extends MessageFilters {
  /**
   * Seconds to wait in total, default 60. Honoured in full: the client keeps
   * waiting across as many requests as it takes.
   */
  timeout?: number;
  /**
   * Ignore the message with this id, typically the last one you handled.
   * Mail that arrived before the call is otherwise returned too: in a test
   * the email often wins the race against the wait.
   */
  since?: string;
}

export interface CreateInboxOptions {
  /** Local part. Lowercase letters, digits, dot, underscore, hyphen. */
  username?: string;
  /** One of the domains from getDomains(). Random if omitted. */
  domain?: string;
}
