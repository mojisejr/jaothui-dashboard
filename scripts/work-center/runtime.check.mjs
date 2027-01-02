import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { harness } from "./simulate.mjs";
import { DIAGNOSTIC_SCOPE } from "./controller.mjs";
import { meter, inspect, sampleFrom, publicConfig } from "./runtime.mjs";
import { acquire, journal } from "./worker.mjs";

const dir = () => {
  mkdirSync(join(process.cwd(), ".tmp"), { recursive: true });
  return mkdtempSync(join(process.cwd(), ".tmp", "work-center-runtime-"));
};
test("fixture CLI calls reproduce metering and structured model output with no inherited worker environment", async (t) => {
  const root = dir();
  t.after(() => rmSync(root, { recursive: true }));
  const cfg = {
    bin: join(root, "codex-fixture.cjs"),
    dir: root,
    home: join(root, "profile"),
  };
  mkdirSync(cfg.home, { mode: 0o700 });
  const release = acquire(cfg);
  assert.throws(() => acquire(cfg));
  writeFileSync(
    cfg.bin,
    "#!" +
      process.execPath +
      "\n" +
      String.raw`
 const {createInterface}=require('node:readline');
 const emit=x=>console.log(JSON.stringify(x));
 if(process.env.WORK_CENTER_BUSINESS_TOKEN||process.env.WORK_CENTER_WORKER_TOKEN||process.env.OPENAI_API_KEY||process.env.DATABASE_URL)process.exit(1);
 if(process.argv[2]==="app-server"){
  createInterface({input:process.stdin}).on("line",line=>{
   const {id,method}=JSON.parse(line);
   if(method==="initialize")emit({id,result:{}});
   if(method==="account/read")emit({id,result:{account:{type:"chatgpt"}}});
   if(method==="account/rateLimits/read")emit({id,result:{rateLimitsByLimitId:{codex:{
    primary:{usedPercent:8,windowDurationMins:10080,resetsAt:Date.UTC(2099,1)/1000},
    secondary:{usedPercent:12,windowDurationMins:300,resetsAt:Date.UTC(2099,1)/1000},
    spendControlReached:false,credits:{hasCredits:false,unlimited:false}
   }}}});
  });
 } else {
  let s="";process.stdin.on("data",chunk=>s+=chunk).on("end",()=>{
   if(s.includes("DO_NOT_EXPOSE"))process.exit(2);
   if(s.includes("HANG"))return setInterval(()=>{},300);
   const notice = {type:"item.completed", item:{type:"error",message:"Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable "+String.fromCharCode(96)+"features.code_mode_host"+String.fromCharCode(96)+" and install "+String.fromCharCode(96)+"codex-code-mode-host"+String.fromCharCode(96)+"."}};
   emit(notice);
   if(s.includes("OTHER_FAILURE"))emit({type:"item.completed",item:{type:"error",message:"unrecognized failure"}});
   emit({type:"turn.started"});
   if(s.includes("LATE_NOTICE"))emit(notice);
   if(s.includes("USE_TOOLS"))emit({type:"item.started",item:{type:"command_execution"}});
   emit({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({reason:"diagnostic",suggestion:"verify"})}});
   emit({type:"turn.completed",usage:{input_tokens:5,output_tokens:10,cached_input_tokens:3}});
  });
 }`,
    { mode: 0o700 },
  );
  const usage = await meter(cfg);
  assert.equal(usage.used, 8);
  assert.equal(usage.minFree, 88);
  const ask = (note, wait = 3000) =>
    inspect(
      cfg,
      "Quality",
      { note, lease: "DO_NOT_EXPOSE" },
      Date.now() + wait,
      () => {},
    );
  assert.deepEqual(await ask("normal"), {
    reason: "diagnostic",
    suggestion: "verify",
    usage: { input: 5, output: 10, cached: 3 },
  });
  await assert.rejects(ask("USE_TOOLS"));
  await assert.rejects(ask("LATE_NOTICE"));
  await assert.rejects(ask("OTHER_FAILURE"));
  await assert.rejects(ask("HANG", 240));
  const { state, save } = journal(root, "2030-06-01");
  state.job = 32;
  save("test", { id: 32 });
  assert.equal(journal(root, "2030-06-01").state.job, 32);
  assert.match(
    readFileSync(join(root, "2030-06-01.journal.jsonl"), "utf8"),
    /"op":"test"/,
  );
  release();
  // Exercise the actual process signal with a local fake endpoint and CLI.
  // The fixture clock is in the first daytime window, with a night already missed.
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      String.raw`
   import {serve} from "./scripts/work-center/worker.mjs";
   Date.now=()=>Date.parse("2030-06-01T11:00:00+07:00");
   let polls=0;
   globalThis.fetch=async (_,init)=>{
    const data=JSON.parse(init.body);let result={ok:true};
    const token = data.action==="report"?"x":"b";
    if(init.headers.authorization!=="Bearer "+token.repeat(35))throw Error("wrong lane");
    if(data.action==="waiting")result.waiting=true;
    if(data.action==="claim"){
     polls++;
     if(polls===1){setTimeout(()=>process.kill(process.pid,"SIGUSR2"),50);result=null;}
     else result={job:{id:1,version:1,source:"team",urgent:true,kind:"bug",system:"dashboard"},lease:"fixture"};
    }
    if(data.action==="finish"){
     console.log(JSON.stringify({polls,outcome:data.state}));
     setTimeout(()=>process.kill(process.pid,"SIGTERM"),30);
    }
    return {ok:true,json:async()=>result};
   };
   await serve(process.env);
 `,
    ],
    {
      encoding: "utf8",
      timeout: 8000,
      killSignal: "SIGKILL",
      env: {
        WORK_CENTER_START: "2030-06-01",
        WORK_CENTER_PILOT: "three-night-pilot",
        WORK_CENTER_ORIGIN: "https://test.invalid",
        WORK_CENTER_STATE: root,
        WORK_CENTER_CODEX: cfg.bin,
        WORK_CENTER_CODEX_HOME: cfg.home,
        WORK_CENTER_DAY_ENABLED: "1",
        WORK_CENTER_BUSINESS_TOKEN: "b".repeat(35),
        WORK_CENTER_WORKER_TOKEN: "x".repeat(35),
        WORK_CENTER_USAGE_ONLY: "subscription-no-overflow",
      },
    },
  );
  assert.deepEqual(JSON.parse(output), { polls: 2, outcome: "decision" });
});
test("disallow unclear subscription, credits, unverified protocol or stale meter", () => {
  const now = Date.now();
  const b = {
    primary: {
      usedPercent: 12,
      windowDurationMins: 10080,
      resetsAt: now / 1000 + 50,
    },
    credits: { hasCredits: false, unlimited: false },
    spendControlReached: false,
  };
  for (const x of [
    { primary: null },
    { credits: { hasCredits: true } },
    { credits: null },
    { spendControlReached: null },
    { secondary: { ...b.primary, resetsAt: now / 1000 - 1 } },
    { rateLimitReachedType: "exceeded" },
  ]) {
    assert.throws(() => sampleFrom({ rateLimits: { ...b, ...x } }, now));
  }
  const env = {
    WORK_CENTER_PILOT: "three-night-pilot",
    WORK_CENTER_START: "2030-06-01",
    WORK_CENTER_ORIGIN: "https://test.invalid",
    WORK_CENTER_STATE: "/isolated",
    WORK_CENTER_CODEX_HOME: "/isolated/auth",
    WORK_CENTER_CODEX: "/fixture",
    WORK_CENTER_WORKER_TOKEN: "x".repeat(35),
    WORK_CENTER_USAGE_ONLY: "subscription-no-overflow",
  };
  assert.equal(publicConfig(env).dayEnabled, false);
  const forever = { ...env, WORK_CENTER_PILOT: "continuous-v1" };
  assert.throws(() => publicConfig(forever));
  assert.equal(
    publicConfig({ ...forever, WORK_CENTER_BUDGET: "weekly-reserve" })
      .continuous,
    true,
  );
  for (const patch of [
    { WORK_CENTER_DAY_ENABLED: "1" },
    {
      WORK_CENTER_DAY_ENABLED: "1",
      WORK_CENTER_BUSINESS_TOKEN: env.WORK_CENTER_WORKER_TOKEN,
    },
    { WORK_CENTER_ORIGIN: "http://test.invalid" },
    { WORK_CENTER_ORIGIN: "https://x:pass@test.invalid" },
    { WORK_CENTER_PILOT: "1" },
    { WORK_CENTER_STATE: "relative" },
    { WORK_CENTER_USAGE_ONLY: "" },
  ])
    assert.throws(() => publicConfig({ ...env, ...patch }));
});
test("daytime cannot take owner jobs; reconnect picks urgent team job once", async () => {
  const h = harness();
  h.add({ urgent: false });
  await h.run(1, 10);
  assert.equal(h.trace.roles.length, 0);
  const original = h.ctx.post;
  h.ctx.post = async () => {
    throw Error("offline");
  };
  h.add({ source: "team", urgent: true });
  await assert.rejects(h.run(1, 10, 1));
  h.ctx.post = original;
  await h.run(1, 10, 2);
  await h.run(1, 10, 2);
  assert.equal(h.trace.roles.length, 1);
  await h.run(2, 0);
  assert.equal(h.trace.roles.length, 3);
});
test("unknown finish fences all later claims", async () => {
  const h = harness();
  h.add();
  const send = h.ctx.post;
  h.ctx.post = (data) =>
    data.action === "finish" ? Promise.reject(Error("network")) : send(data);
  await assert.rejects(h.run(1, 0));
  h.add();
  assert.equal(await h.run(2, 0), "hold");
  assert.equal(h.trace.roles.length, 1);
});
test("insufficient quota stops calls, warning suppresses extra role", async () => {
  const h = harness();
  h.add();
  h.ctx.meter = async () => null;
  assert.equal(await h.run(1, 0), "hold");
  assert.equal(h.trace.roles.length, 0);
  const b = harness();
  b.add();
  const inspect = b.ctx.inspect;
  const meter = b.ctx.meter;
  b.ctx.inspect = async (...args) => {
    b.ctx.meter = async () => ({ ...(await meter()), used: 13 });
    return inspect(...args);
  };
  assert.equal(await b.run(2, 0), "paused");
  assert.equal(b.trace.roles.length, 1);
});
test("approval tied to SHA, expiry, scope and version. Accepted work hands off safely", async () => {
  const approval = {
    scope: DIAGNOSTIC_SCOPE,
    version: 4,
    sha: "abc4567",
    expires: "2030-06-02T00:00:00Z",
  };
  for (const change of [
    {},
    { sha: "bad9876" },
    { version: 5 },
    { scope: "deploy" },
    { expires: "2000-01-01" },
  ]) {
    const h = harness({ sha: approval.sha });
    h.add({ version: 6, approval: { ...approval, ...change } });
    assert.equal(await h.run(1, 0), "paused");
    assert.equal(h.trace.roles.length, Object.keys(change).length ? 0 : 1);
  }
});
test("worker sleeps through night one and reports the missing shift exactly once", async () => {
  const h = harness();
  await h.run(2, 2, 45);
  await h.run(2, 2, 46);
  assert.equal(h.trace.reports.length, 1);
  assert.match(h.trace.reports[0], /คืน 1 ขาดรายงาน/);
  assert.equal(h.trace.roles.length, 0);
});
test("stale code during review, broken heartbeat and late wake cannot complete a job", async () => {
  let revision = "aaa1111";
  const h = harness({ revision: () => revision });
  const inspect = h.ctx.inspect;
  h.ctx.inspect = async (...args) => {
    revision = "bbb2222";
    return inspect(...args);
  };
  h.add();
  assert.equal(await h.run(1, 0), "paused");
  const b = harness();
  b.add();
  const send = b.ctx.post;
  b.ctx.post = (p) =>
    p.action === "heartbeat" ? Promise.reject(Error("no lease")) : send(p);
  assert.equal(await b.run(1, 0), "paused");
  assert.equal(b.trace.roles.length, 0);
  const late = harness();
  late.add();
  await late.run(2, 2, 30);
  await late.run(2, 2, 52);
  assert.equal(late.trace.roles.length, 0);
  assert.equal(late.trace.reports.length, 1);
});
test("sending confirmation missing on report does not resend blindly", async () => {
  const h = harness();
  let calls = 0;
  h.ctx.post = () => {
    calls++;
    throw Error("unknown");
  };
  await assert.rejects(h.run(1, 2, 45));
  await h.run(1, 2, 46);
  assert.equal(calls, 1);
});
