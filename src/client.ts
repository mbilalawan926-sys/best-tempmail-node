import type {
  TempMailOptions, Inbox, MessageSummary, Message, OtpResult,
  AttachmentFile, WebhookRegistration, WebhookInfo, RateLimit,
  WaitOptions, CreateInboxOptions,
} from "./types.js";
import {
  TempMailError, AuthenticationError, PaymentRequiredError,
  NotFoundError, RateLimitError, TimeoutError,
} from "./errors.js";

const DEFAULT_BASE_URL = "https://api.best-tempmail.com/v1";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;

/** Server clamps waits to 55s; sending more just wastes a round trip. */
const MAX_WAIT_SECONDS = 55;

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
    opts: { raw?: boolean; timeoutMs?: number } = {}
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const timeoutMs = opts.timeoutMs ?? this.timeout;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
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
          if (!retryable || attempt === this.maxRetries) throw err;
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

        if (attempt === this.maxRetries) throw lastError;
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

  async deleteInbox(address: string): Promise<boolean> {
    const r = await this.request<any>(`/inboxes/${encodeURIComponent(address)}`, {
      method: "DELETE",
    });
    return Boolean(r.success);
  }

  /* ===================== messages ===================== */

  async getMessages(address: string, limit = 100): Promise<MessageSummary[]> {
    const r = await this.request<any>(
      `/inboxes/${encodeURIComponent(address)}/messages?limit=${limit}`
    );
    return (r.messages ?? []).map((m: any) => ({
      id: m.id,
      from: m.from,
      subject: m.subject,
      date: m.date,
      hasAttachments: m.has_attachments,
    }));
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
   * Wait for the next message, replacing a polling loop with one call.
   *
   * Returns null on timeout rather than throwing, because nothing went wrong:
   * the mail simply has not arrived. That lets a caller loop or assert
   * without wrapping this in a try/catch.
   *
   * The HTTP timeout is set above the wait window so the connection is not
   * cut while the server is still legitimately holding it open.
   */
  async waitForMessage(
    address: string,
    options: WaitOptions = {}
  ): Promise<MessageSummary | null> {
    const timeout = Math.min(options.timeout ?? 30, MAX_WAIT_SECONDS);
    const params = new URLSearchParams({ timeout: String(timeout) });
    if (options.since) params.set("since", options.since);

    const r = await this.request<any>(
      `/inboxes/${encodeURIComponent(address)}/wait?${params}`,
      {},
      { timeoutMs: (timeout + 10) * 1000 }
    );

    if (!r.message) return null;
    return {
      id: r.message.id, from: r.message.from, subject: r.message.subject,
      date: r.message.date, hasAttachments: r.message.has_attachments,
    };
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
