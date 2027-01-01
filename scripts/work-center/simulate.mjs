import { pathToFileURL } from "node:url";
import { tick } from "./controller.mjs";

// All defaults are local fixtures. The optional transport is injected by integration tests only.
export function harness(overrides = {}) {
  const trace = {
    roles: [],
    finishes: [],
    reports: [],
    claimsAfterClose: 0,
    events: [],
  };
  let time = 0,
    n = 0;
  const queue = [];
  const ctx = {
    start: "2030-06-01",
    state: { start: "2030-06-01" },
    now: () => time,
    dayEnabled: true,
    save: (op, data) => trace.events.push({ op, ...data }),
    meter: async () => ({
      used: 12,
      time,
      minFree: 88,
      reset: Date.UTC(2030, 5, 6),
    }),
    inspect: async (role, job) => {
      trace.roles.push({ role, id: job.id });
      return {
        reason: "ผลจำลองจากผู้ตรวจ " + role,
        suggestion: "ตรวจกรณีซ้ำในระบบแยก",
      };
    },
    post: async (data) => {
      if (time >= Date.UTC(2030, 5, 2, 20)) trace.claimsAfterClose++;
      if (data.action === "claim") {
        const pos = queue.findIndex((j) =>
          data.night
            ? ["owner", "oracle"].includes(j.source)
            : j.source === "team" && (j.urgent || time >= j.readyAt),
        );
        if (pos < 0) return null;
        return { job: queue.splice(pos, 1)[0], lease: "sim-lease" };
      }
      if (data.action === "finish") trace.finishes.push(data);
      if (data.action === "report") trace.reports.push(data.text);
      return { ok: true };
    },
    businessPost: (data) => ctx.post(data),
    ...overrides,
  };
  return {
    ctx,
    trace,
    add: (props = {}) =>
      queue.push({
        id: ++n,
        source: "owner",
        readyAt: time + 30 * 60000,
        system: "dashboard",
        kind: "bug",
        version: 1,
        urgent: false,
        ...props,
      }),
    run: (day, hour, min = 0) => {
      time = Date.UTC(2030, 5, day, hour - 7, min);
      return tick(ctx);
    },
  };
}
export async function exercise() {
  const h = harness();
  await h.run(0, 23, 59);
  await h.run(1, 0);
  h.add();
  await h.run(1, 0, 1);
  await h.run(1, 0, 1);
  await h.run(1, 2, 41);
  await h.run(1, 2, 55);
  h.add({ kind: "feature" });
  await h.run(1, 11);
  h.add({ source: "team", urgent: true });
  await h.run(1, 11, 1);
  await h.run(2, 0);
  await h.run(2, 2, 45);
  h.add();
  await h.run(3, 0);
  await h.run(3, 2, 55);
  h.add({ source: "team", urgent: true });
  await h.run(3, 3);
  await h.run(4, 0);
  return h.trace;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { reports, roles, finishes, claimsAfterClose } = await exercise();
  console.log(
    JSON.stringify(
      {
        source: "simulation only",
        reports,
        roles,
        outcomes: finishes.map((f) => f.state),
        claimsAfterClose,
      },
      null,
      2,
    ),
  );
}
