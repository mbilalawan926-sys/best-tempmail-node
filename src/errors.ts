/**
 * Errors thrown by the client.
 *
 * These are separate classes rather than one generic error because the right
 * reaction differs sharply: a rate limit should be waited out, a payment
 * error means the code is calling something the plan does not include and
 * will never succeed on retry, and a timeout on `waitForMessage` is often not
 * an error at all.
 *
 * Catching by type is what makes that possible:
 *
 *   try { await client.getOtp(addr, id); }
 *   catch (e) {
 *     if (e instanceof PaymentRequiredError) upgrade();
 *     else if (e instanceof RateLimitError) await sleep(e.retryAfter * 1000);
 *     else throw e;
 *   }
 */

export class TempMailError extends Error {
  readonly status?: number;
  /** Quote this when contacting support about a failed request. */
  readonly requestId?: string;
  readonly body?: unknown;

  constructor(message: string, status?: number, requestId?: string, body?: unknown) {
    super(message);
    this.name = "TempMailError";
    this.status = status;
    this.requestId = requestId;
    this.body = body;
    // Restores the prototype chain when compiled down to ES5, without which
    // `instanceof` silently stops working.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 401: the key is missing, wrong, or revoked. */
export class AuthenticationError extends TempMailError {
  constructor(message: string, requestId?: string, body?: unknown) {
    super(message, 401, requestId, body);
    this.name = "AuthenticationError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * 402: the plan does not include this capability. Retrying will not help;
 * the caller needs a different plan.
 */
export class PaymentRequiredError extends TempMailError {
  /** Plan the caller is currently on. */
  readonly plan?: string;
  /** Where to upgrade. */
  readonly upgradeUrl?: string;

  constructor(message: string, plan?: string, upgradeUrl?: string, requestId?: string, body?: unknown) {
    super(message, 402, requestId, body);
    this.name = "PaymentRequiredError";
    this.plan = plan;
    this.upgradeUrl = upgradeUrl;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 404: no such inbox, message or attachment, or it has expired. */
export class NotFoundError extends TempMailError {
  constructor(message: string, requestId?: string, body?: unknown) {
    super(message, 404, requestId, body);
    this.name = "NotFoundError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 429: hourly quota or burst limit hit. Worth waiting and retrying. */
export class RateLimitError extends TempMailError {
  /** Seconds to wait before trying again, when the server suggested one. */
  readonly retryAfter?: number;

  constructor(message: string, retryAfter?: number, requestId?: string, body?: unknown) {
    super(message, 429, requestId, body);
    this.name = "RateLimitError";
    this.retryAfter = retryAfter;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** The request did not complete in time, or the network failed. */
export class TimeoutError extends TempMailError {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** No matching message arrived within the timeout (thrown by waitForCode). */
export class NoMessageError extends TempMailError {
  constructor(message: string) {
    super(message);
    this.name = "NoMessageError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** A message arrived but held no code the extractor could trust. */
export class ExtractionError extends TempMailError {
  readonly messageId: string;
  readonly confidence: string;
  constructor(message: string, messageId: string, confidence: string) {
    super(message);
    this.name = "ExtractionError";
    this.messageId = messageId;
    this.confidence = confidence;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
