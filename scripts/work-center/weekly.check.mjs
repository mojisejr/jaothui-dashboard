import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./simulate.mjs";
import { destination, selectContext } from "./review.mjs";
import { promptFor } from "./runtime.mjs";

const job = {
  source: "team",
  system: "mobile",
  urgent: true,
  kind: "bug",
  title: "โหลดข้อมูลควายช้า",
  note: "หน้าแอปต้องรอโหลดช้า",
};
const meter =
  (h, used, minFree = 100 - used) =>
  async () => ({
    time: h.ctx.now(),
    used,
    minFree,
    reset: Date.UTC(2030, 5, 7),
  });

test("weekly plan accepts work after 2/day, 6/pilot, measured cost and short-window 50%", async () => {
  const h = harness({ weekly: true });
  h.ctx.state.calls = 6;
  h.ctx.state.ledger = { day: 1, current: 2, total: 4 };
  h.ctx.meter = meter(h, 37, 22);
  for (let i = 0; i < 4; i++) {
    h.add(job);
    assert.equal(await h.run(1, 13, i), "decision");
  }
  assert.equal(h.ctx.state.calls, 10);
  await h.run(2, 2, 41);
  assert.doesNotMatch(h.trace.reports.at(-1), /\/2 ครั้ง|\/6 ครั้ง/);
});
test("weekly floor is durable, empty short windows block admission without burning a call", async () => {
  for (const [used, free] of [
    [50, 50],
    [55, 45],
    [12, 0],
  ]) {
    const h = harness({ weekly: true });
    h.ctx.meter = meter(h, used, free);
    h.add(job);
    assert.equal(await h.run(1, 11), "hold");
    assert.equal(h.trace.roles.length, 0);
    assert.equal(!!h.ctx.state.reserveStop, used >= 50);
    if (free === 0) {
      h.ctx.meter = meter(h, used);
      assert.equal(await h.run(1, 11, 2), "decision");
    }
  }
});
function fixture() {
  let publishes = 0,
    calls = 0;
  const h = harness({
    weekly: true,
    prepare: async () => ({
      clean() {},
      fragments: [{ path: "first", text: "abc" }],
      expand: () => [{ path: "more", text: "details" }],
      publish: async (p, guard) => {
        await guard();
        publishes++;
        return { state: "paused", summary: "PR", checkpoint: "" };
      },
    }),
    inspect: async (role, j, d, b, lead, context) => {
      calls++;
      assert.equal(context[0].path, calls === 1 ? "first" : "more");
      return {
        reason: "ok",
        suggestion: "next",
        disposition: calls === 1 ? "context" : "patch",
        edits: [],
      };
    },
  });
  h.add(job);
  return { h, calls: () => calls, published: () => publishes };
}
test("one additional evidence round, one guarded publication, both attempts counted", async () => {
  const f = fixture();
  await f.h.run(1, 12);
  assert.equal(f.calls(), 2);
  assert.equal(f.published(), 1);
  assert.equal(f.h.ctx.state.calls, 2);
});
test("decision does not retry, repeated requests stop after two passes", async () => {
  for (const disposition of ["decision", "context"]) {
    const { h, published } = fixture();
    h.ctx.inspect = async () => ({
      reason: "r",
      suggestion: "s",
      disposition,
      edits: [],
    });
    assert.equal(await h.run(1, 12), "decision");
    assert.equal(h.ctx.state.calls, disposition === "decision" ? 1 : 2);
    assert.equal(published(), 0);
  }
});
test("weekly floor between passes prevents another call or publish", async () => {
  const f = fixture();
  const orig = f.h.ctx.inspect;
  f.h.ctx.inspect = async (...args) => {
    f.h.ctx.meter = meter(f.h, 50);
    return orig(...args);
  };
  await f.h.run(1, 12);
  assert.equal(f.calls(), 1);
  assert.equal(f.published(), 0);
  assert.equal(f.h.ctx.state.reserveStop, true);
});
test("load complaint follows related UI imports within limits, omits protected paths", () => {
  const screen = "src/features/buffalos/BuffaloListScreen.tsx";
  const m = new Map([
    [
      screen,
      'import { usePage } from "./usePage";\nimport {x} from "@/server/auth";\n' +
        "โหลดข้อมูลควาย\n".repeat(1700),
    ],
    ["src/features/buffalos/usePage.ts", "export const usePage = () => 1;"],
    ["src/server/auth.ts", "secret"],
  ]);
  const first = selectContext(job, m),
    more = selectContext(job, m, true);
  assert(first.some((x) => x.path.endsWith("usePage.ts")));
  assert(!JSON.stringify(more).includes("secret"));
  assert(more.reduce((n, x) => n + x.text.length, 0) <= 36000);
  assert(
    more.find((x) => x.path === screen).text.length >
      first.find((x) => x.path === screen).text.length,
  );
  assert.match(promptFor("Developer", job, null, first), /context/);
});
test("broadcasts require owner scope before PR", () => {
  for (const title of [
    "ระบบบอร์ดแคชข้อความ",
    "Broadcast ข้อความ",
    "ส่งข้อความถึงผู้ใช้ทุกคน",
  ])
    assert.equal(destination({ ...job, title, id: 9 }), null);
});
test("Thai mobile load issue includes data hook even when screen imports many components first", () => {
  const hook = "src/features/buffalos/useBuffaloList.ts";
  const m = new Map([
    [
      "src/features/buffalos/BuffaloListScreen.tsx",
      'import {Shell} from "@/components/Shell";\nimport {useBuffaloList} from "./useBuffaloList";\n' +
        "รายการควาย\n".repeat(1600),
    ],
    ["src/components/Shell.tsx", "export const Shell = true;"],
    [hook, "export function useBuffaloList(){getBuffalos()}"],
    [
      "src/features/profile/ProfileShell.tsx",
      "ตรวจสอบ แอปพลิเคชั่น อะไร ควาย โหลด ข้อมูล User ระบบ ใช้งาน ช้า รอโหลด มีอะไร หน้า การใช้งาน ต้อง ให้มัน ไวขึ้น เวลา".repeat(
        120,
      ),
    ],
  ]);
  for (const expanded of [false, true]) {
    const items = selectContext(
      {
        ...job,
        note: "ตรวจสอบหน้าแอปพลิเคชั่น ว่ามีอะไรที่ทำให้เงลา User เข้ามาใช้งานให้มันไวขึ้นกว่านี้ ในการโหลดข้อมูลควายในระบบ",
      },
      m,
      expanded,
    );
    assert(
      items.some((x) => x.path === hook && x.text.includes("getBuffalos(")),
    );
    assert(
      items.reduce((sum, x) => sum + x.text.length, 0) <=
        (expanded ? 36000 : 12000),
    );
  }
});

test("no second call for identical evidence, fallback when a quota read is unavailable", async () => {
  const f = fixture();
  f.h.ctx.prepare = async () => ({
    fragments: [{ path: "first", text: "abc" }],
    expand: () => [{ path: "first", text: "abc" }],
    clean() {},
  });
  const original = f.h.ctx.meter;
  f.h.ctx.meter = async () => {
    throw Error("offline");
  };
  assert.equal(await f.h.run(1, 12), "hold");
  assert.equal(f.calls(), 0);
  f.h.ctx.meter = original;
  assert.equal(await f.h.run(1, 12, 2), "decision");
  assert.equal(f.calls(), 1);
});
test("completed proposal never spends an extra analysis call", async () => {
  const f = fixture();
  f.h.ctx.inspect = async () => ({
    disposition: "patch",
    edits: [],
    reason: "a",
    suggestion: "b",
  });
  await f.h.run(1, 12);
  assert.equal(f.h.ctx.state.calls, 1);
  assert.equal(f.published(), 1);
});

test("a transport timeout retries metering only, never restarts the model", async () => {
  const f = fixture();
  const original = f.h.ctx.meter;
  let reads = 0,
    attempts = 0;
  f.h.ctx.meter = async () => {
    if (++reads === 3) throw Error("meter timeout");
    return original();
  };
  f.h.ctx.inspect = async (r, j, d, beat) => {
    attempts++;
    await beat();
    return { reason: "r", suggestion: "s", disposition: "decision", edits: [] };
  };
  assert.equal(await f.h.run(1, 12), "decision");
  assert.equal(attempts, 1);
  assert.equal(f.h.ctx.state.calls, 1);
  assert.equal(f.published(), 0);
});
test("unknown meter inside claim aborts that job, next job requires a fresh valid sample", async () => {
  const f = fixture();
  const original = f.h.ctx.meter;
  let reads = 0;
  f.h.ctx.meter = async () => {
    if (++reads === 3) throw Error("unverified account budget");
    return original();
  };
  f.h.ctx.inspect = async (r, j, d, beat) => {
    await beat();
    return { reason: "r", suggestion: "s", disposition: "decision", edits: [] };
  };
  assert.equal(await f.h.run(1, 12), "paused");
  assert.equal(f.published(), 0);
  f.h.add(job);
  assert.equal(await f.h.run(1, 12, 2), "decision");
  assert.equal(f.h.ctx.state.calls, 2);
});

test("continuous Business resumes only after verified weekly reset, never on stale or missing meter", async () => {
  const h = harness({ weekly: true, continuous: true });
  h.ctx.meter = meter(h, 50);
  h.add(job);
  assert.equal(await h.run(3, 3), "hold");
  h.ctx.state = structuredClone(h.ctx.state);
  const fresh = async () => ({
    time: h.ctx.now(),
    used: 1,
    minFree: 95,
    reset: Date.UTC(2030, 5, 14),
  });
  h.ctx.meter = fresh;
  assert.equal(await h.run(4, 12), "hold");
  h.ctx.meter = async () => {
    throw Error("offline");
  };
  assert.equal(await h.run(8, 12), "hold");
  h.ctx.meter = async () => ({ ...(await fresh()), time: h.ctx.now() - 61000 });
  assert.equal(await h.run(8, 12, 1), "hold");
  assert.equal(h.trace.roles.length, 0);
  assert.ok(h.ctx.state.reserveStop);
  h.ctx.meter = fresh;
  assert.equal(await h.run(8, 12, 2), "decision");
  assert.equal(h.trace.roles.length, 1);
  assert.equal(h.ctx.state.ledger.resetAnchor, Date.UTC(2030, 5, 14));
});
test("floor reached during work releases only the settled job, never an uncertain finish", async () => {
  const h = harness({
    weekly: true,
    continuous: true,
    prepare: async () => ({ clean() {} }),
  });
  h.ctx.meter = meter(h, 49);
  h.ctx.inspect = async () => {
    h.ctx.meter = meter(h, 50);
    return { reason: "r", suggestion: "s" };
  };
  h.add(job);
  assert.equal(await h.run(4, 12), "paused");
  assert.ok(h.ctx.state.reserveStop);
  assert.ok(!h.ctx.state.pendingAnalysis);
  h.ctx.state.incident = true;
  h.ctx.meter = async () => ({
    time: h.ctx.now(),
    used: 1,
    minFree: 95,
    reset: Date.UTC(2030, 5, 14),
  });
  h.add(job);
  assert.equal(await h.run(8, 12), "hold");
  assert.equal(h.ctx.state.calls, 1);
});
