/* Minimal stand-in for the API, so the SDK can be exercised offline.
 * Mirrors the real response shapes exactly, including snake_case fields. */
const http = require("http");
let waitCalls = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  // Decode, because the SDK correctly percent-encodes the @ in addresses and
  // Express does this automatically on the real server.
  const p = decodeURIComponent(url.pathname);
  const key = req.headers["x-api-key"];
  const plan = key === "PRO" ? "pro" : key === "DEV" ? "developer" : null;
  const send = (code, obj, headers = {}) => {
    res.writeHead(code, { "Content-Type": "application/json",
      "X-RateLimit-Limit": plan ? "2000" : "150",
      "X-RateLimit-Remaining": "149", "X-RateLimit-Reset": "1788000000", ...headers });
    res.end(JSON.stringify(obj));
  };

  if (p === "/v1/domains") return send(200, { domains: ["dextde.site","linsal.site","martaz.site","simtim.site","alagen.site"] });
  if (p === "/v1/health") return send(200, { status: "ok", version: "1", time: new Date().toISOString() });
  if (p === "/v1/inboxes" && req.method === "POST")
    return send(200, { success: true, address: "test1234@dextde.site",
      created_at: "2026-09-07 13:00:00", expires_at: plan === "pro" ? "2026-09-08 13:00:00" : "2026-09-07 15:00:00" });
  if (p === "/v1/inboxes/test1234@dextde.site" && req.method === "GET")
    return send(200, { success: true, address: "test1234@dextde.site", created_at: "2026-09-07 13:00:00", expires_at: "2026-09-07 15:00:00" });
  if (p === "/v1/inboxes/test1234@dextde.site" && req.method === "DELETE")
    return send(200, { success: true });
  if (p === "/v1/inboxes/nobody@dextde.site/messages")
    return send(404, { error: "Inbox not found or expired.", request_id: "req_404" });
  if (p === "/v1/inboxes/test1234@dextde.site/messages")
    return send(200, { success: true, address: "test1234@dextde.site",
      messages: [{ id: "msg1", from: '"S" <a@b.com>', subject: "Your code 889231", date: "2026-09-07T13:00:00Z", has_attachments: true }] });
  if (p === "/v1/inboxes/test1234@dextde.site/wait") {
    waitCalls++;
    // First call times out, second returns a message, so both paths are covered.
    if (waitCalls === 1) return send(200, { success: true, address: "test1234@dextde.site", message: null, timed_out: true, waited_seconds: 5 });
    return send(200, { success: true, address: "test1234@dextde.site",
      message: { id: "msg1", from: '"S" <a@b.com>', subject: "Your code 889231", date: "2026-09-07T13:00:00Z", has_attachments: true } });
  }
  if (p === "/v1/inboxes/test1234@dextde.site/messages/msg1/otp") {
    if (!plan) return send(402, { error: "OTP extraction requires a paid plan.", plan: "Free", upgrade: "https://best-tempmail.com/api/pricing", request_id: "req_402" });
    return send(200, { success: true, message_id: "msg1", code: "889231", confidence: "high", candidates: [{ code: "889231", score: 8 }] });
  }
  if (p === "/v1/inboxes/test1234@dextde.site/messages/msg1") {
    const canDl = plan === "pro";
    return send(200, { success: true, message: { id: "msg1", from: "a@b.com", to: "test1234@dextde.site",
      subject: "Your code 889231", date: "2026-09-07T13:00:00Z", text: "code 889231", html: "<p>889231</p>",
      attachments: [{ index: 0, filename: "invoice.pdf", mime: "application/pdf", size: 1024,
        downloadable: canDl, ...(canDl ? { download_url: "/v1/..." } : { requires_plan: "pro" }) }] } });
  }
  if (p === "/v1/inboxes/test1234@dextde.site/messages/msg1/attachments/0") {
    if (plan !== "pro") return send(402, { error: "Attachment downloads require the Pro plan.", plan: plan || "Free", request_id: "req_402" });
    const buf = Buffer.from("%PDF-1.4 fake pdf bytes");
    res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": buf.length,
      "Content-Disposition": 'attachment; filename="invoice.pdf"' });
    return res.end(buf);
  }
  if (p === "/v1/webhooks" && req.method === "POST") {
    if (!plan) return send(402, { error: "Webhooks require a paid plan.", plan: "Free", request_id: "req_402" });
    return send(200, { success: true, url: "https://x.com/h", secret: "whsec_abc123" });
  }
  if (p === "/v1/webhooks" && req.method === "GET") {
    if (!plan) return send(402, { error: "Webhooks require a paid plan.", plan: "Free" });
    return send(200, { success: true, webhook: { url: "https://x.com/h", status: "active", created_at: 1788000000,
      last_success_at: 1788000100, last_failure_at: null, consecutive_failures: 0 },
      recent_deliveries: [{ attempt: 1, status_code: 200, error: null, address: "test1234@dextde.site", message_id: "msg1", delivered_at: 1788000100 }] });
  }
  if (p === "/v1/webhooks" && req.method === "DELETE") return send(200, { success: true, removed: true });
  send(404, { error: "Not found", request_id: "req_x" });
});
module.exports = server;
if (require.main === module) server.listen(4991, () => console.log("mock on 4991"));
