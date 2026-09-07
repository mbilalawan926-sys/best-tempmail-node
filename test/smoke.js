const { TempMail, PaymentRequiredError, NotFoundError, verifyWebhookSignature, parseWebhook } = require("../dist/index.js");
const server = require("./mock-server.js");
const BASE = "http://127.0.0.1:4991/v1";

(async () => {
  await new Promise(r => server.listen(4991, r));
  let pass = 0, fail = 0;
  const check = (ok, label, detail = "") => { console.log(`${ok?"✅":"❌"} ${label}${detail?"  "+detail:""}`); ok?pass++:fail++; };

  const free = new TempMail({ baseUrl: BASE });
  const dev  = new TempMail({ baseUrl: BASE, apiKey: "DEV" });
  const pro  = new TempMail({ baseUrl: BASE, apiKey: "PRO" });

  check((await free.getDomains()).length === 5, "getDomains");
  check((await free.health()).status === "ok", "health");

  const inbox = await free.createInbox();
  check(inbox.address === "test1234@dextde.site", "createInbox", inbox.address);
  check(inbox.expiresAt.includes("15:00"), "  free inbox expires in 2h", inbox.expiresAt);

  const proInbox = await pro.createInbox();
  check(proInbox.expiresAt.includes("09-08"), "  pro inbox expires in 24h", proInbox.expiresAt);

  check((await free.getInbox(inbox.address)).address === inbox.address, "getInbox");

  const msgs = await free.getMessages(inbox.address);
  check(msgs.length === 1 && msgs[0].hasAttachments === true, "getMessages maps has_attachments -> hasAttachments");

  check(free.rateLimit?.limit === 150, "rate limit captured", `${free.rateLimit?.remaining}/${free.rateLimit?.limit}`);

  const m = await free.getMessage(inbox.address, "msg1");
  check(m.attachments[0].requiresPlan === "pro", "attachment metadata maps requires_plan");
  const pm = await pro.getMessage(inbox.address, "msg1");
  check(pm.attachments[0].downloadable === true, "pro sees downloadable:true");

  // wait: mock returns timeout first, then a message
  check((await free.waitForMessage(inbox.address, { timeout: 5 })) === null, "waitForMessage returns null on timeout");
  const got = await free.waitForMessage(inbox.address, { timeout: 5 });
  check(got?.id === "msg1", "waitForMessage returns the message", got?.subject);

  // typed errors
  try { await free.getOtp(inbox.address, "msg1"); check(false, "free blocked from OTP"); }
  catch (e) { check(e instanceof PaymentRequiredError && e.plan === "Free", "free -> PaymentRequiredError", `plan=${e.plan}`); }

  const otp = await dev.getOtp(inbox.address, "msg1");
  check(otp.code === "889231" && otp.confidence === "high", "getOtp on paid plan", otp.code);

  try { await free.getMessages("nobody@dextde.site"); check(false, "unknown inbox"); }
  catch (e) { check(e instanceof NotFoundError, "unknown inbox -> NotFoundError"); }

  // attachments
  try { await dev.downloadAttachment(inbox.address, "msg1", 0); check(false, "developer blocked from attachments"); }
  catch (e) { check(e instanceof PaymentRequiredError, "developer -> PaymentRequiredError on attachment"); }

  const file = await pro.downloadAttachment(inbox.address, "msg1", 0);
  check(file.filename === "invoice.pdf" && file.content.length > 0, "downloadAttachment", `${file.filename} ${file.size}b`);

  // webhooks
  const reg = await pro.registerWebhook("https://x.com/h");
  check(reg.secret === "whsec_abc123", "registerWebhook returns secret");
  const info = await pro.getWebhook();
  check(info?.recentDeliveries[0].statusCode === 200, "getWebhook maps recent deliveries");
  check(await pro.deleteWebhook() === true, "deleteWebhook");

  // signature helper
  const secret = "s3cret", body = JSON.stringify({ event: "message.received" });
  const ts = Math.floor(Date.now()/1000);
  const sig = require("node:crypto").createHmac("sha256", secret).update(`${ts}.${body}`).digest("base64");
  check(verifyWebhookSignature({ payload: body, signature: `v1,${sig}`, timestamp: ts, secret }).valid, "verify accepts valid");
  check(!verifyWebhookSignature({ payload: body, signature: "v1,ZmFrZQ==", timestamp: ts, secret }).valid, "verify rejects forgery");
  check(verifyWebhookSignature({ payload: body, signature: `v1,${sig}`, timestamp: ts-9999, secret }).reason === "expired", "verify rejects replay");
  check(parseWebhook({ payload: body, signature: `v1,${sig}`, timestamp: ts, secret }).event === "message.received", "parseWebhook returns payload");
  try { parseWebhook({ payload: body, signature: "v1,bad", timestamp: ts, secret }); check(false, "parseWebhook throws on bad sig"); }
  catch { check(true, "parseWebhook throws on bad signature"); }

  check(await free.deleteInbox(inbox.address) === true, "deleteInbox");

  console.log(`\n${pass} passed, ${fail} failed`);
  server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL:", e); server.close(); process.exit(1); });
