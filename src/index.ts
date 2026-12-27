/**
 * Best Temp Mail: disposable email inboxes for automated testing.
 *
 * https://best-tempmail.com/api
 */

export { TempMail } from "./client.js";

export {
  TempMailError,
  AuthenticationError,
  PaymentRequiredError,
  NotFoundError,
  RateLimitError,
  TimeoutError,
  NoMessageError,
  ExtractionError,
} from "./errors.js";

export { verifyWebhookSignature, parseWebhook } from "./webhooks.js";
export type { VerifyOptions, VerifyResult } from "./webhooks.js";

export type {
  Plan,
  TempMailOptions,
  Inbox,
  MessageSummary,
  Message,
  Attachment,
  AttachmentFile,
  OtpResult,
  WebhookRegistration,
  WebhookInfo,
  WebhookDelivery,
  WebhookPayload,
  RateLimit,
  WaitOptions,
  CreateInboxOptions,
  ListOptions,
  MessageFilters,
} from "./types.js";
