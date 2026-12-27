# Changelog

## 2.0.0 (28 Dec 2026)

Behaviour changes, hence the major version:

- **`waitForMessage` returns mail that already arrived.** 1.x only returned mail arriving after the call started, so an email that won the race against the wait was missed and the test timed out. Pass `since: <id>` to skip a message you already handled.
- **The timeout is honoured in full** (default now 60 seconds, was 30). 1.x capped it at 55; the client now keeps waiting across as many server long polls as it takes.

New:

- Search filters on `listMessages` and every wait method: `from`, `subject`, `q`, `to`, `body`, `excludeFrom`, `excludeSubject`, `attachmentName`, `attachmentType`, `hasAttachments`, `hasCode`, `hasLink`, `sinceTime`, `until`, plus `order`, `limit`, `offset` when listing.
- A short `429` during a wait (too many waits open on one key, typical in parallel test runs) pauses for its `Retry-After` and keeps waiting. A `Retry-After` over 30 seconds is a real limit and is thrown as `RateLimitError`.
- `waitForCode()`: the code as a string, throwing `NoMessageError` or `ExtractionError` instead of returning an empty value.
- `listMessages()`; `getMessages(address, limit)` still works.

## 1.0.0

First release.
