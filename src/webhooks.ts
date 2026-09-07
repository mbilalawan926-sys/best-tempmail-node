import { createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookPayload } from "./types.js";

/**
 * Verify that a webhook really came from Best Temp Mail.
 *
 * This matters more than it might seem. A webhook endpoint is a public URL
 * that receives verification codes. Without a signature check, anyone who
 * learns the URL can POST fabricated mail to it, and an application that
 * trusts the payload would act on a code an attacker chose.
 *
 * Two details are easy to get wrong by hand, so this helper handles both:
 *
 *  1. The signature covers the RAW body, exactly as sent. Re-serialising a
 *     parsed object (JSON.stringify(req.body)) can reorder keys or alter
 *     spacing, and the signature will then never match. Frameworks that parse
 *     JSON automatically need configuring to keep the raw bytes.
 *
 *  2. Comparison must be timing-safe. A plain `===` leaks, through how long
 *     it takes to fail, how much of a guessed signature was correct, which is
 *     enough to reconstruct a valid one given enough attempts.
 */

export interface VerifyOptions {
  /** Raw request body, exactly as received. A string or Buffer, not a parsed object. */
  payload: string | Buffer;
  /** The X-BTM-Signature header, in the form "v1,<base64>". */
  signature: string;
  /** The X-BTM-Timestamp header. */
  timestamp: string | number;
  /** The secret returned when the webhook was registered. */
  secret: string;
  /**
   * How old a delivery may be before it is rejected, in seconds. Default 300.
   * This is replay protection: without it, a captured request could be
   * replayed indefinitely. Retries arrive within a few minutes, so five
   * minutes is comfortable.
   */
  toleranceSeconds?: number;
}

export interface VerifyResult {
  valid: boolean;
  /** Why verification failed, for logging. Undefined when valid. */
  reason?: "bad_signature" | "expired" | "malformed";
}

export function verifyWebhookSignature(options: VerifyOptions): VerifyResult {
  const { payload, signature, timestamp, secret, toleranceSeconds = 300 } = options;

  if (!payload || !signature || !timestamp || !secret) {
    return { valid: false, reason: "malformed" };
  }

  const ts = typeof timestamp === "number" ? timestamp : parseInt(timestamp, 10);
  if (!Number.isFinite(ts)) return { valid: false, reason: "malformed" };

  const age = Math.abs(Math.floor(Date.now() / 1000) - ts);
  if (age > toleranceSeconds) return { valid: false, reason: "expired" };

  const body = typeof payload === "string" ? payload : payload.toString("utf8");
  const expected = createHmac("sha256", secret).update(`${ts}.${body}`).digest("base64");

  // The header may carry one or several space-separated signatures, each
  // prefixed with a version: "v1,<sig>".
  const provided = String(signature)
    .split(" ")
    .map((part) => (part.includes(",") ? part.split(",")[1] : part))
    .filter(Boolean);

  for (const candidate of provided) {
    const a = Buffer.from(expected);
    const b = Buffer.from(candidate);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      return { valid: true };
    }
  }

  return { valid: false, reason: "bad_signature" };
}

/**
 * Verify and parse in one step.
 *
 * Throws when the signature does not check out, so an unverified payload
 * cannot be used by accident: the common mistake is to verify, ignore the
 * result, and carry on with the parsed body regardless.
 *
 * ```ts
 * app.post("/hooks/mail",
 *   express.raw({ type: "application/json" }),   // keep the raw bytes
 *   (req, res) => {
 *     const event = parseWebhook({
 *       payload: req.body,
 *       signature: req.headers["x-btm-signature"] as string,
 *       timestamp: req.headers["x-btm-timestamp"] as string,
 *       secret: process.env.BTM_WEBHOOK_SECRET!,
 *     });
 *     console.log(event.message.subject);
 *     res.sendStatus(200);
 *   });
 * ```
 */
export function parseWebhook(options: VerifyOptions): WebhookPayload {
  const result = verifyWebhookSignature(options);
  if (!result.valid) {
    throw new Error(`Webhook signature verification failed: ${result.reason}`);
  }
  const body = typeof options.payload === "string"
    ? options.payload
    : options.payload.toString("utf8");
  return JSON.parse(body) as WebhookPayload;
}
