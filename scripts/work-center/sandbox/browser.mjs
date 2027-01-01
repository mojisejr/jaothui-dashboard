import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { listen } from "../notify/listen.mjs";
import { harness } from "../simulate.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT_CORE_PATH || "playwright-core",
);
const creds = require(process.cwd() + "/.tmp/jtwc3/fixture.json");
if (!creds.sandbox || process.env.WORK_CENTER_SANDBOX !== "local")
  throw Error("local fixtures only");
const sharp = require("sharp");
const root = "http://127.0.0.1:3312";
const sink =
  process.env.WORK_CENTER_SCREENSHOTS || process.cwd() + "/.tmp/jtwc3/screens/";
mkdirSync(sink, { recursive: true });
const api = async (
  route,
  data,
  token = creds.team,
  status = 200,
  extra = {},
) => {
  const r = await fetch(root + "/api/work-center/" + route, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
      origin: root,
      ...extra,
    },
    body: JSON.stringify(data),
  });
  assert.equal(r.status, status, route + " returned " + r.status);
  return r.json();
};
const team = await api("feed", {});
assert(!team.owner && !team.notices.length);
await api("feed", {}, creds.worker, 401);
await api("read", { ids: [1] }, creds.team, 403);
await api("feed", {}, creds.team, 403, { origin: "https://other.invalid" });
await api("submit", { source: "owner" }, creds.team, 400);
await api(
  "worker",
  { action: "claim", night: false, worker: "test" },
  creds.team,
  403,
);
await api(
  "login",
  { email: "nobody@example.test", password: "expired" },
  creds.team,
  403,
);
await api(
  "worker",
  { action: "claim", night: false, worker: "fake" },
  creds.worker,
  403,
);
await api(
  "worker",
  { action: "claim", night: true, worker: "fake" },
  creds.business,
  403,
);
await api("worker", { action: "report", text: "denied" }, creds.business, 403);
const seed = {
  key: randomUUID(),
  title: "ตรวจความเร็วค้นหาบนแอป",
  kind: "other",
  system: "mobile",
  urgent: false,
  note: "วิเคราะห์เท่านั้น",
  images: [],
};
const ownerJob = await api("delegate", seed, creds.delegate);
assert.deepEqual(await api("delegate", seed, creds.delegate), ownerJob);
await api(
  "delegate",
  { ...seed, key: randomUUID(), title: "ทบทวนเวลารับภาพ" },
  creds.oracle,
);
assert(!(await api("feed", {})).jobs.some((x) => x.id === ownerJob.id));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
page.on("response", (r) => {
  if (r.status() > 399)
    console.log("response", r.status(), new URL(r.url()).pathname);
});
await page
  .context()
  .route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
page.setDefaultTimeout(6000);
await page.addInitScript(
  (t) => localStorage.setItem("jaothui-jwt", t),
  creds.team,
);
let stop;
async function capture(label) {
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.waitForTimeout(250);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      label + " overflow " + width,
    );
    await page.screenshot({
      path: sink + label + "-" + width + ".png",
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}
const text = (s) => page.getByText(s, { exact: true }).first();
const button = (name) => page.getByRole("button", { name }).first();
try {
  await page.goto(root + "/dashboard");
  await text("สำหรับเจ้าของ").waitFor();
  await capture("home");
  await page.locator('[href="/dashboard/jobs/new"]').first().click();
  await page.locator("input[name=title]").fill("แจ้งปัญหารูปใบรับรอง");
  await page
    .locator("textarea[name=note]")
    .fill("ภาพหายหลังโหลดหน้าใหม่ ตรวจสอบในระบบจำลองเท่านั้น");
  await text("ด่วน").click();
  const shots = await Promise.all(
    ["blue", "orange", "green"].map(async (background, i) => ({
      name: i + ".png",
      mimeType: "image/png",
      buffer: await sharp({
        create: { width: 480, height: 1000, channels: 3, background },
      })
        .png()
        .toBuffer(),
    })),
  );
  await page.locator("input[type=file]").setInputFiles(shots);
  await page.waitForTimeout(900);
  await capture("form");
  const ready = Promise.withResolvers(),
    wake = Promise.withResolvers();
  stop = listen(
    {
      host: process.cwd() + "/.tmp/jtwc3",
      database: "jobs4",
      user: "wcdev",
      port: 55438,
      onReady: ready.resolve,
    },
    wake.resolve,
    ready.reject,
  );
  await ready.promise;
  const sent = Date.now();
  await button("ส่งงาน").click();
  await text("รับงานแล้ว").waitFor();
  const id = Number(
    await Promise.race([
      wake.promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("wake signal expired")), 3500),
      ),
    ]),
  );
  console.log("job", id, "wake_ms", Date.now() - sent);
  const h = harness({
    sha: "c".repeat(40),
    post: (data) => api("worker", data, creds.worker),
    businessPost: (data) => api("worker", data, creds.business),
  });
  const th = new Date(Date.now() + 7 * 3600000);
  const hour = th.getUTCHours();
  if (hour === 2 && th.getUTCMinutes() >= 30)
    throw Error("Server cutoff 02:30-03:00, no claims");
  assert.equal(await h.run(1, hour < 3 ? 1 : 11, 1), "decision");
  assert.equal(h.trace.roles[0].id, id);
  await h.run(2, 2, 45);
  await page.goto(root + "/dashboard");
  await text("สำหรับเจ้าของ").click();

  await page.locator("[name=password]").fill("demo-only-".repeat(5));
  await button(/^ยืนยันตัวตน$/).click();
  await button(/รอตัดสินใจ/).waitFor();
  await capture("owner");
  await button(/การแจ้งเตือน ยังไม่อ่าน/).click();
  await text("อ่านทั้งหมด").click();
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await button(/แจ้งปัญหารูปใบรับรอง/).click();
  await text("ข้อเสนอเพื่อพิจารณา").waitFor();
  await capture("decision");
  assert.equal(await page.getByRole("button", { name: /ดูรูป/ }).count(), 3);
  await button(/ดูรูป 1/).click();
  await page.waitForTimeout(550);
  assert(
    await page.evaluate(
      () => !!document.querySelector("dialog dialog img")?.naturalWidth,
    ),
  );
  await page.keyboard.press("Escape");
  await button("อนุมัติตามข้อเสนอ").click();
  await button("ยืนยันการตัดสินใจ").click();
  await page.waitForTimeout(450);
  const proof = await page.evaluate(() =>
    sessionStorage.getItem("jt-owner-proof"),
  );
  const report = await api("feed", {}, creds.team, 200, {
    "x-work-owner": proof,
  });
  const approved = report.jobs.find((j) => j.id === id);
  assert(approved.approval);
  assert.equal(approved.state, "queued");
  assert(
    !("approval" in (await api("feed", {})).jobs.find((j) => j.id === id)),
  );
  assert(!report.notices.some((n) => n.kind === "submitted" && !n.read));
  await page.goto(root + "/dashboard");
  await text("ออกจากโหมดเจ้าของ").waitFor();
  const tab = await page.context().newPage();
  await tab.addInitScript(
    (p) => sessionStorage.setItem("jt-owner-proof", p),
    proof,
  );
  await tab.goto(root + "/dashboard");
  await tab
    .getByText("ออกจากโหมดเจ้าของ", { exact: true })
    .waitFor({ timeout: 6000 });
  await text("ออกจากโหมดเจ้าของ").click();
  await text("สำหรับเจ้าของ").waitFor();
  await tab
    .getByText("สำหรับเจ้าของ", { exact: true })
    .waitFor({ timeout: 6000 });
  assert(!(await tab.evaluate(() => sessionStorage.getItem("jt-owner-proof"))));
  await tab.close();
  assert.equal(errors.length, 0, errors.join(" "));
  console.log("web-eye passed", h.trace.roles);
} catch (e) {
  console.log((await page.locator("body").innerText()).slice(0, 650), errors);
  throw e;
} finally {
  await stop?.();
  await browser.close();
}
