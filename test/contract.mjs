// Contract tests shared by every best-tempmail SDK, against test/mock_server.py.
//   python3 test/mock_server.py 8765 &   then   node --test test/contract.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { TempMail, RateLimitError, ExtractionError, NoMessageError, TempMailError } from "../dist/index.mjs";

const MOCK = process.env.BTM_MOCK_URL ?? "http://127.0.0.1:8765";
const ADDR = "nepu+signup@linsal.site";
const KEY = "test-key-0000";
const c = new TempMail({ apiKey: KEY, baseUrl: `${MOCK}/v1`, maxRetries: 0 });

const route = (method, path_suffix, ...responses) => ({ method, path_suffix, responses });
const reset = async (...routes) => { await (await fetch(`${MOCK}/__mock/reset`, { method: "POST", body: JSON.stringify({ routes }) })).text(); };
const requests = async () => (await fetch(`${MOCK}/__mock/requests`)).json();
const waits = async () => (await requests()).filter((r) => r.path.endsWith("/wait"));
const summary = { id: "m1", from: "Shop <no@shop.com>", subject: "Your code", date: "2026-12-27T10:00:00.000Z", has_attachments: false, to: ADDR };
const listing = (...messages) => ({ status: 200, json: { messages, has_more: false, scanned: messages.length, scan_limit_reached: false } });
const refuse = (...msgs) => reset(
  route("GET", "/wait", { status: 500, text: "this mock refuses the long poll" }),
  route("GET", "/otp", { status: 200, json: { message_id: "m1", code: "482913", confidence: "high", candidates: [] } }),
  route("GET", "/messages", listing(...msgs)),
);

test("plus-addressed address survives the path", async () => {
  await reset(route("GET", "", { status: 200, json: { address: ADDR } }));
  await c.getInbox(ADDR);
  assert.equal((await requests())[0].raw_path, "/v1/inboxes/nepu%2Bsignup%40linsal.site");
});

test("delete: 404 is not an error, 500 is", async () => {
  await reset(route("DELETE", "", { status: 404, json: { error: "gone" } }));
  assert.equal(await c.deleteInbox(ADDR), false);
  await reset(route("DELETE", "", { status: 500, json: { error: "boom" } }));
  await assert.rejects(() => c.deleteInbox(ADDR), TempMailError);
});

test("listMessages sends every filter and nothing else", async () => {
  await reset(route("GET", "/messages", listing()));
  await c.listMessages(ADDR, {
    limit: 20, offset: 40, order: "oldest", from: "github", subject: "verify", q: "confirm", to: "+signup",
    body: "click", excludeFrom: "news", excludeSubject: "welcome", attachmentName: "invoice", attachmentType: "pdf",
    hasAttachments: false, hasCode: true, hasLink: false, sinceTime: "2026-12-27T10:00:00Z", until: "2026-12-28T00:00:00Z",
  });
  assert.deepEqual((await requests())[0].query, {
    limit: "20", offset: "40", order: "oldest", from: "github", subject: "verify", q: "confirm", to: "+signup",
    body: "click", exclude_from: "news", exclude_subject: "welcome", attachment_name: "invoice", attachment_type: "pdf",
    has_attachments: "false", has_code: "true", has_link: "false", since: "2026-12-27T10:00:00Z", until: "2026-12-28T00:00:00Z",
  });
});

test("guard: the mock really refuses the long poll", async () => {
  await refuse();
  await assert.rejects(() => c.waitForMessage(ADDR, { timeout: 1 }), TempMailError);
});

test("waitForMessage finds mail that had already arrived", async () => {
  await refuse(summary);
  assert.equal((await c.waitForMessage(ADDR, { timeout: 5 }))?.id, "m1");
  assert.equal((await waits()).length, 0);
});

test("waitForCode finds mail that had already arrived", async () => {
  await refuse(summary);
  assert.equal(await c.waitForCode(ADDR, { timeout: 5 }), "482913");
  assert.equal((await waits()).length, 0);
});

test("since skips the message already handled", async () => {
  await reset(route("GET", "/wait", { status: 200, json: { message: { ...summary, id: "m2" } } }), route("GET", "/messages", listing(summary)));
  assert.equal((await c.waitForMessage(ADDR, { timeout: 5, since: "m1" }))?.id, "m2");
  assert.equal((await waits())[0].query.since, "m1");
});

test("unfiltered wait long-polls when the inbox is empty", async () => {
  await reset(route("GET", "/wait", { status: 200, json: { message: summary } }), route("GET", "/messages", listing()));
  assert.equal((await c.waitForMessage(ADDR, { timeout: 5 }))?.id, "m1");
  const w = await waits();
  assert.equal(w.length, 1);
  assert.equal(w[0].query.timeout, "5");
});

test("filtered wait never long-polls", async () => {
  await reset(route("GET", "/wait", { status: 500, text: "no" }), route("GET", "/messages", listing(), listing(summary)));
  assert.equal((await c.waitForMessage(ADDR, { timeout: 10, subject: "code", hasCode: true }))?.id, "m1");
  const r = await requests();
  const q = r[r.length - 1].query;
  assert.equal(q.subject, "code"); assert.equal(q.has_code, "true"); assert.equal(q.limit, "1");
  assert.equal((await waits()).length, 0);
});

test("honours the timeout across several long polls, then returns null", async () => {
  await reset(route("GET", "/wait", { status: 200, json: { message: null, timed_out: true } }), route("GET", "/messages", listing()));
  const t = Date.now();
  assert.equal(await c.waitForMessage(ADDR, { timeout: 2.5 }), null);
  assert.ok(Date.now() - t >= 2400);
  assert.ok((await waits()).length > 1);
});

test("a short 429 during a wait pauses and keeps waiting; a long one throws", async () => {
  await reset(
    route("GET", "/wait", { status: 429, json: { error: "Too many concurrent wait requests." }, headers: { "Retry-After": "1" } }, { status: 200, json: { message: summary } }),
    route("GET", "/messages", listing()),
  );
  let t = Date.now();
  assert.equal((await c.waitForMessage(ADDR, { timeout: 10 }))?.id, "m1");
  assert.ok(Date.now() - t >= 900);
  assert.equal((await waits()).length, 2);
  await reset(
    route("GET", "/wait", { status: 429, json: { error: "Daily limit reached." }, headers: { "Retry-After": "3600" } }),
    route("GET", "/messages", listing()),
  );
  t = Date.now();
  await assert.rejects(() => c.waitForMessage(ADDR, { timeout: 10 }), RateLimitError);
  assert.ok(Date.now() - t < 2000);
});

test("waitForCode throws when no code could be extracted, or nothing arrived", async () => {
  await reset(
    route("GET", "/otp", { status: 200, json: { message_id: "m1", code: null, confidence: "none", candidates: [] } }),
    route("GET", "/messages", listing(summary)),
  );
  const e = await c.waitForCode(ADDR, { timeout: 2 }).catch((x) => x);
  assert.ok(e instanceof ExtractionError); assert.equal(e.messageId, "m1");
  await reset(route("GET", "/wait", { status: 200, json: { message: null, timed_out: true } }), route("GET", "/messages", listing()));
  await assert.rejects(() => c.waitForCode(ADDR, { timeout: 1 }), NoMessageError);
});

test("sends the key, keyless sends none", async () => {
  await reset(route("GET", "/health", { status: 200, json: { status: "ok" } }));
  await c.health();
  await new TempMail({ baseUrl: `${MOCK}/v1` }).health();
  const [r1, r2] = await requests();
  assert.equal(r1.headers["x-api-key"], KEY);
  assert.equal(r2.headers["x-api-key"], undefined);
});
