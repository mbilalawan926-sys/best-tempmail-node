// Checks this package against the real API. Needs BTM_API_KEY. Exits 1 on any failure.
import { TempMail } from "../dist/index.mjs";

const key = process.env.BTM_API_KEY;
if (!key) { console.error("BTM_API_KEY is not set; refusing to run a live check that would test nothing."); process.exit(1); }
const c = new TempMail({ apiKey: key });
let fails = 0;
const check = async (name, fn) => {
  try { const d = await fn(); console.log(`PASS  ${name}${d ? `  (${d})` : ""}`); }
  catch (e) { fails++; console.log(`FAIL  ${name}: ${e.message}`); }
};
const inbox = await c.createInbox();
await check("create inbox", () => inbox.address);
await check("domains", async () => { if (!(await c.getDomains()).length) throw new Error("empty"); });
await check("every filter accepted", async () => { await c.listMessages(inbox.address, { from: "a", to: "+x", hasCode: true, order: "oldest", limit: 5 }); });
await check("filtered wait times out with null", async () => {
  if ((await c.waitForMessage(inbox.address, { timeout: 3, subject: "never" })) !== null) throw new Error("expected null");
});
await check("unfiltered wait honours 60s", async () => {
  const t = Date.now();
  if ((await c.waitForMessage(inbox.address, { timeout: 60 })) !== null) throw new Error("expected null");
  const s = (Date.now() - t) / 1000;
  if (s < 59) throw new Error(`gave up early after ${s}s`);
  return `waited ${s.toFixed(0)}s`;
});
await check("delete", () => c.deleteInbox(inbox.address).then(() => ""));
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
