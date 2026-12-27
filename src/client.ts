import type {
  TempMailOptions, Inbox, MessageSummary, Message, OtpResult,
  AttachmentFile, WebhookRegistration, WebhookInfo, RateLimit,
  WaitOptions, CreateInboxOptions, ListOptions, MessageFilters,
} from "./types.js";
import {
  TempMailError, AuthenticationError, PaymentRequiredError,
  NotFoundError, RateLimitError, TimeoutError, NoMessageError, ExtractionError,
} from "./errors.js";

const DEFAULT_BASE_URL = "https://api.best-tempmail.com/v1";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;

/** One long poll asks for at most 50s; the server holds it for up to 55. */
const MAX_SERVER_WAIT = 50;
/** With a filter the long poll cannot help, so the listing is polled this often. */
const POLL_INTERVAL_MS = 2000;
/** A 429 inside a wait with no Retry-After pauses this long (seconds). */
const DEFAULT_BACKOFF = 5;
/** A longer Retry-After is a real limit (the free-tier cap, say) and is thrown. */
const MAX_BACKOFF = 30;

const FILTER_PARAMS: Array<[keyof MessageFilters, string]> = [
  ["from", "from"], ["subject", "subject"], ["q", "q"], ["to", "to"], ["body", "body"],
  ["excludeFrom", "exclude_from"], ["excludeSubject", "exclude_subject"],
  ["attachmentName", "attachment_name"], ["attachmentType", "attachment_type"],
  ["hasAttachments", "has_attachments"], ["hasCode", "has_code"], ["hasLink", "has_link"],
  ["sinceTime", "since"], ["until", "until"],
];

function filterParams(f: MessageFilters): URLSearchParams {
  const p = new URLSearchParams();
  for (const [key, param] of FILTER_PARAMS) {
    const v = f[key];
    if (v === undefined || v === null || v === "") continue;
    p.set(param, typeof v === "boolean" ? String(v) : String(v));
  }
  return p;
}

const toSummary = (m: any): MessageSummary => ({
  id: m.id, from: m.from, subject: m.subject,
  date: m.date ?? null, hasAttachments: Boolean(m.has_attachments),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Client for the Best Temp Mail API.
 *
 * ```ts
 * const client = new TempMail({ apiKey: "btm_sk_live_..." });
 *
 * const inbox = await client.createInbox();
 * const msg = await client.waitForMessage(inbox.address);
 * const { code } = await client.getOtp(inbox.address, msg!.id);
 * ```
 *
 * Constructing without an apiKey uses the free tier, which needs no key.
 */
export class TempMail {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly maxRetries: number;
  private readonly extraHeaders: Record<string, string>;

  /** Rate limit reported by the most recent response, or null before any call. */
  public rateLimit: RateLimit | null = null;

  constructor(options: TempMailOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.extraHeaders = options.headers ?? {};
  }

  /* ===================== transport ===================== */

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/json",
      ...this.extraHeaders,
      ...extra,
    };
    if (this.apiKey) h["x-api-key"] = this.apiKey;
    return h;
  }

  private captureRateLimit(res: Response): void {
    const limit = res.headers.get("x-ratelimit-limit");
    const remaining = res.headers.get("x-ratelimit-remaining");
    const reset = res.headers.get("x-ratelimit-reset");
    if (limit && remaining) {
      this.rateLimit = {
        limit: Number(limit),
        remaining: Number(remaining),
        reset: Number(reset ?? 0),
      };
    }
  }

  /** Turn a non-2xx response into the most specific error available. */
  private async toError(res: Response): Promise<TempMailError> {
    let body: any = null;
    let message = `Request failed with status ${res.status}`;
    try {
      body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* non-JSON error body; keep the generic message */
    }
    const requestId = body?.request_id;

    switch (res.status) {
      case 401:
        return new AuthenticationError(message, requestId, body);
      case 402:
        return new PaymentRequiredError(message, body?.plan, body?.upgrade, requestId, body);
      case 404:
        return new NotFoundError(message, requestId, body);
      case 429: {
        const header = res.headers.get("retry-after");
        return new RateLimitError(message, header ? Number(header) : undefined, requestId, body);
      }
      default:
        return new TempMailError(message, res.status, requestId, body);
    }
  }

  /**
   * One HTTP call, with retries for failures that retrying can actually fix.
   *
   * 401, 402 and 404 are never retried: the request was understood and
   * refused, so repeating it only wastes quota and delays the error reaching
   * the caller. Network errors, timeouts, 429 and 5xx are retried with
   * exponential backoff.
   */
  private async request<T>(
    path: string,
    init: RequestInit = {},
    opts: { raw?: boolean; timeoutMs?: number; retries?: number } = {}
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const timeoutMs = opts.timeoutMs ?? this.timeout;
    let lastError: Error | null = null;

    const maxRetries = opts.retries ?? this.maxRetries;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        // 500ms, 1s, 2s ... capped so a retry storm cannot stall a test suite.
        await sleep(Math.min(500 * 2 ** (attempt - 1), 4000));
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(url, {
          ...init,
          headers: this.headers(init.headers as Record<string, string>),
          signal: controller.signal,
        });
        clearTimeout(timer);
        this.captureRateLimit(res);

        if (!res.ok) {
          const err = await this.toError(res);
          // Refusals are final. Only transient conditions are worth retrying.
          const retryable = res.status === 429 || res.status >= 500;
          if (!retryable || attempt === maxRetries) throw err;
          lastError = err;
          continue;
        }

        if (opts.raw) return res as unknown as T;
        return (await res.json()) as T;
      } catch (err: any) {
        clearTimeout(timer);
        if (err instanceof TempMailError) throw err;

        const isAbort = err?.name === "AbortError";
        lastError = isAbort
          ? new TimeoutError(`Request to ${path} timed out after ${timeoutMs}ms`)
          : new TempMailError(err?.message ?? "Network error");

        if (attempt === maxRetries) throw lastError;
      }
    }

    throw lastError ?? new TempMailError("Request failed");
  }

  /* ===================== service ===================== */

  /**
   * Domains inboxes can be created on.
   *
   * Worth calling rather than hardcoding: the list changes as domains are
   * added or rotated, and callers who read it keep working when it does.
   */
  async getDomains(): Promise<string[]> {
    const r = await this.request<{ domains: string[] }>("/domains");
    return r.domains;
  }

  async health(): Promise<{ status: string; version: string; time: string }> {
    return this.request("/health");
  }

  /* ===================== inboxes ===================== */

  /** Create a disposable inbox. Both options may be omitted. */
  async createInbox(options: CreateInboxOptions = {}): Promise<Inbox> {
    const r = await this.request<any>("/inboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });
    return { address: r.address, createdAt: r.created_at, expiresAt: r.expires_at };
  }

  async getInbox(address: string): Promise<Inbox> {
    const r = await this.request<any>(`/inboxes/${encodeURIComponent(address)}`);
    return { address: r.address, createdAt: r.created_at, expiresAt: r.expires_at };
  }

  /**
   * Delete an inbox. Deleting one that is already gone is not an error (it
   * returns false), so cleanup code never fails over the thing it cleans up.
   */
  async deleteInbox(address: string): Promise<boolean> {
    try {
      const r = await this.request<any>(`/inboxes/${encodeURIComponent(address)}`, {
        method: "DELETE",
      });
      return Boolean(r.success);
    } catch (err) {
      if (err instanceof NotFoundError) return false;
      throw err;
    }
  }

  /* ===================== messages ===================== */

  async getMessages(address: string, limit = 100): Promise<MessageSummary[]> {
    return this.listMessages(address, { limit });
  }

  /**
   * Messages in an inbox, newest first unless `order: "oldest"`, narrowed by
   * any of the search filters.
   *
   * ```ts
   * await client.listMessages(inbox.address, { from: "github", hasCode: true });
   * ```
   */
  async listMessages(address: string, options: ListOptions = {}): Promise<MessageSummary[]> {
    const r = await this.request<any>(
      `/inboxes/${encodeURIComponent(address)}/messages?${this.listParams(options)}`
    );
    return (r.messages ?? []).map(toSummary);
  }

  private listParams(options: ListOptions): URLSearchParams {
    const p = filterParams(options);
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 200) {
        throw new RangeError("limit must be between 1 and 200");
      }
      p.set("limit", String(options.limit));
    }
    if (options.offset !== undefined) p.set("offset", String(options.offset));
    if (options.order !== undefined) p.set("order", options.order);
    return p;
  }

  async getMessage(address: string, messageId: string): Promise<Message> {
    const r = await this.request<any>(
      `/inboxes/${encodeURIComponent(address)}/messages/${encodeURIComponent(messageId)}`
    );
    const m = r.message;
    return {
      id: m.id, from: m.from, to: m.to, subject: m.subject, date: m.date,
      text: m.text, html: m.html,
      attachments: (m.attachments ?? []).map((a: any) => ({
        index: a.index, filename: a.filename, mime: a.mime, size: a.size,
        downloadable: a.downloadable, downloadUrl: a.download_url,
        requiresPlan: a.requires_plan,
      })),
    };
  }

  /**
   * Wait for a message, replacing a polling loop with one call.
   *
   * Mail that ALREADY arrived counts: in a test the email often lands before
   * the wait starts, and the server's long poll only signals mail arriving.
   * With a filter the listing is polled, because the long poll cannot
   * filter. The timeout (seconds, default 60) is honoured in full, across as
   * many requests as it takes. A short 429 (too many waits open on one key)
   * pauses and keeps waiting rather than failing.
   *
   * Returns null on timeout rather than throwing, because nothing went wrong:
   * the mail simply has not arrived.
   */
  async waitForMessage(
    address: string,
    options: WaitOptions = {}
  ): Promise<MessageSummary | null> {
    const timeoutSec = options.timeout ?? 60;
    const start = Date.now();
    const deadline = start + timeoutSec * 1000;
    const filters = filterParams(options);
    const filtered = [...filters.keys()].length > 0;
    const path = `/inboxes/${encodeURIComponent(address)}`;
    const listing = new URLSearchParams(filters);
    // Two, so the message to skip (since) does not hide the one before it.
    listing.set("limit", options.since ? "2" : "1");

    const pick = (msgs: any[] | undefined): MessageSummary | null => {
      const m = (msgs ?? []).find((x) => x && x.id !== options.since);
      return m ? toSummary(m) : null;
    };

    // A short 429 means "try again in a moment"; longer limits are thrown.
    // Resolves to undefined after pausing when the server said it is busy.
    const attempt = async <T>(p: string, timeoutMs?: number): Promise<T | undefined> => {
      try {
        return await this.request<T>(p, {}, { retries: 0, timeoutMs });
      } catch (err) {
        if (!(err instanceof RateLimitError)) throw err;
        const pause = err.retryAfter ?? DEFAULT_BACKOFF;
        if (pause > MAX_BACKOFF) throw err;
        const left = deadline - Date.now();
        if (left > 0) await sleep(Math.min(left, pause * 1000));
        return undefined;
      }
    };

    const first = await attempt<any>(`${path}/messages?${listing}`);
    const already = pick(first?.messages);
    if (already) return already;

    while (Date.now() < deadline) {
      const left = deadline - Date.now();
      if (filtered) {
        await sleep(Math.min(left, POLL_INTERVAL_MS));
        const page = await attempt<any>(`${path}/messages?${listing}`);
        const m = pick(page?.messages);
        if (m) return m;
      } else {
        const secs = Math.max(1, Math.min(MAX_SERVER_WAIT, Math.ceil(left / 1000)));
        const params = new URLSearchParams({ timeout: String(secs) });
        if (options.since) params.set("since", options.since);
        const r = await attempt<any>(`${path}/wait?${params}`, (secs + 10) * 1000);
        if (r && r.timed_out !== true && r.message) return toSummary(r.message);
      }
    }
    return null;
  }

  /**
   * Wait for a message and return its verification code in one step.
   *
   * This is the common case for a signup test: trigger the flow, then get the
   * code. Returns null if no message arrived within the timeout.
   *
   * Requires a paid plan, since OTP extraction does.
   */
  async waitForOtp(
    address: string,
    options: WaitOptions = {}
  ): Promise<{ message: MessageSummary; code: string | null; confidence: string } | null> {
    const message = await this.waitForMessage(address, options);
    if (!message) return null;
    const otp = await this.getOtp(address, message.id);
    return { message, code: otp.code, confidence: otp.confidence };
  }

  /**
   * Wait for a message and return just its verification code.
   *
   * Throws rather than returning an empty value: a NoMessageError when
   * nothing arrived in time, an ExtractionError when the mail held no code
   * the extractor could trust. A wrong code fails a test far from its cause.
   */
  async waitForCode(address: string, options: WaitOptions = {}): Promise<string> {
    const r = await this.waitForOtp(address, options);
    if (!r) {
      throw new NoMessageError(`No matching message arrived at ${address} within ${options.timeout ?? 60}s`);
    }
    if (!r.code) {
      throw new ExtractionError(
        `Message ${r.message.id} arrived but no verification code could be extracted from it`,
        r.message.id, r.confidence,
      );
    }
    return r.code;
  }

  /**
   * Extract the verification code from a message. Requires a paid plan.
   *
   * `code` is null when nothing scored highly enough to be trusted; check
   * `candidates` in that case rather than assuming there was no code.
   */
  async getOtp(address: string, messageId: string): Promise<OtpResult> {
    const r = await this.request<any>(
      `/inboxes/${encodeURIComponent(address)}/messages/${encodeURIComponent(messageId)}/otp`
    );
    return {
      messageId: r.message_id, code: r.code,
      confidence: r.confidence, candidates: r.candidates ?? [],
    };
  }

  /* ===================== attachments ===================== */

  /**
   * Download an attachment. Requires the Pro plan.
   *
   * Addressed by index, matching the order in `message.attachments`, because
   * attachment ids are regenerated on every read.
   */
  async downloadAttachment(
    address: string,
    messageId: string,
    index: number
  ): Promise<AttachmentFile> {
    const res = await this.request<Response>(
      `/inboxes/${encodeURIComponent(address)}/messages/${encodeURIComponent(messageId)}/attachments/${index}`,
      {},
      { raw: true }
    );

    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^"]+)"?/.exec(disposition);
    const buffer = new Uint8Array(await res.arrayBuffer());

    return {
      filename: match ? match[1] : "attachment",
      mime: res.headers.get("content-type") ?? "application/octet-stream",
      size: buffer.byteLength,
      content: buffer,
    };
  }

  /* ===================== webhooks ===================== */

  /**
   * Register the URL mail should be POSTed to. Requires a paid plan.
   *
   * One URL per key; calling this again replaces it and issues a new secret,
   * which is how the secret is rotated. The secret is returned once, here.
   */
  async registerWebhook(url: string): Promise<WebhookRegistration> {
    const r = await this.request<any>("/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    return { url: r.url, secret: r.secret };
  }

  /** Current registration plus recent delivery attempts, for debugging. */
  async getWebhook(): Promise<WebhookInfo | null> {
    const r = await this.request<any>("/webhooks");
    if (!r.webhook) return null;
    return {
      url: r.webhook.url,
      status: r.webhook.status,
      createdAt: r.webhook.created_at,
      lastSuccessAt: r.webhook.last_success_at,
      lastFailureAt: r.webhook.last_failure_at,
      consecutiveFailures: r.webhook.consecutive_failures,
      recentDeliveries: (r.recent_deliveries ?? []).map((d: any) => ({
        attempt: d.attempt, statusCode: d.status_code, error: d.error,
        address: d.address, messageId: d.message_id, deliveredAt: d.delivered_at,
      })),
    };
  }

  async deleteWebhook(): Promise<boolean> {
    const r = await this.request<any>("/webhooks", { method: "DELETE" });
    return Boolean(r.removed);
  }
}
