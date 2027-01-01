// Pure evaluation plus an injected, isolated adapter. There is no GitHub/Vercel writer.
import { releaseAllowed } from "./controller.mjs";
const same = (a, b) =>
  typeof a === "string" && /^[a-f0-9]{40}$/.test(a) && a === b;
export async function rehearse(e, sim) {
  const ready = () =>
    releaseAllowed(sim.clock(), e) &&
    !sim.incident() &&
    !sim.signing() &&
    !sim.recorded(e.day) &&
    sim.clock().day === e.day &&
    same(e.sha, sim.ref("candidate")) &&
    same(e.sha, e.checked) &&
    same(e.sha, e.reviewed) &&
    same(e.base, sim.ref("main")) &&
    e.base !== e.sha &&
    e.paths.length === 1 &&
    /^docs\/[a-z0-9-]+\.md$/.test(e.paths[0]);
  if (!ready() || !same(e.base, sim.ref("staging"))) return "blocked";
  sim.intent("stage", e.sha);
  sim.advance("staging", e.sha, e.base);
  if (!same(e.sha, sim.ref("staging")) || !ready()) return "recheck";
  sim.intent("main", e.sha);
  sim.advance("main", e.sha, e.base);
  if (!same(e.sha, sim.ref("main"))) return "unknown";
  if (await sim.verify(e.sha)) return "verified";
  if (
    !same(e.sha, sim.ref("main")) ||
    sim.signing() ||
    sim.clock().minute >= 135
  )
    return "manual";
  sim.intent("restore", e.base);
  // Model a rollback of the served version, never rewind the history on main.
  return (await sim.restore(e.base)) ? "rolled-back" : "manual";
}
