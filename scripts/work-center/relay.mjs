import { jobCard, repos } from "./cards.mjs";
export { repos };
export const projects = {
  "jaothui-dashboard": "dashboard",
  "jaothui-frontend": "web",
  "jaothui-mobile": "mobile",
  "jaothui-event": "event",
};
export async function send(item, url, request = fetch) {
  try {
    const r = await request(url + "?wait=true", {
      method: "POST",
      body: JSON.stringify(jobCard(item)),
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 429) {
      const body = await r.json().catch(() => null);
      const seconds = Number(body?.retry_after ?? r.headers.get("retry-after"));
      if (seconds > 86400) return { result: "rejected" };
      return {
        result: "retry",
        delay:
          Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60,
      };
    }
    if (r.status >= 500) return { result: "retry" };
    if (!r.ok) return { result: "rejected" };
    const data = await r.json();
    return typeof data?.id === "string" && /^\d{17,21}$/.test(data.id)
      ? { result: "sent", message: data.id }
      : { result: "unknown" };
  } catch (err) {
    return {
      result: [
        "ENOTFOUND",
        "ECONNREFUSED",
        "EAI_AGAIN",
        "UND_ERR_CONNECT_TIMEOUT",
      ].includes(err?.cause?.code)
        ? "retry"
        : "unknown",
    };
  }
}
export async function drain(post, discord, journal) {
  const prior = journal.read();
  if (prior) {
    await post(prior);
    journal.done();
  }
  for (let n = 0; n < 12; n++) {
    const { item } = await post({ action: "take" });
    if (!item) return n;
    const ack = {
      action: "settle",
      receipt: item.receipt,
      ...(await discord(item)),
    };
    journal.put(ack);
    await post(ack);
    journal.done();
    if (ack.result !== "sent") return n;
  }
  return 12;
}
export function snapshot(text) {
  const parts = text.split(/^---\r?$/m);
  if (parts.length < 3 || parts[0].trim()) return null;
  const head = parts[1];
  const id = Number(/^task_id: "#?JT-(\d{5,9})"\r?$/m.exec(head)?.[1]);
  const project = /^project: ([a-z-]+)\r?$/m.exec(head)?.[1];
  const system = projects[project];
  const status = /^status: ([a-z-]+)\r?$/m.exec(head)?.[1];
  const tags =
    /^tags: \[([^\]]*)\]/m
      .exec(head)?.[1]
      .split(",")
      .map((t) => t.trim()) ?? [];
  if (!id || (!system && !(project === "oracle" && tags.includes("jaothui"))))
    return null;
  const data = { id, ...(system ? { system } : {}) };
  if (tags.includes("jt-decision")) return { ...data, phase: "blocked" };
  if (tags.includes("jt-failed")) return { ...data, phase: "failed" };
  if (status === "active" && tags.includes("jt-start"))
    return { ...data, phase: "started" };
  if (
    status === "completed" &&
    /^## Evidence\s*\r?\n- \S/m.test(parts.slice(2).join("\n"))
  )
    return { ...data, phase: "completed" };
  return null;
}
export function pull(pr, system) {
  if (
    !Object.hasOwn(repos, system) ||
    pr.state !== "open" ||
    pr.draft ||
    pr.user?.login !== "mojisejr" ||
    pr.head?.repo?.full_name !== "mojisejr/jaothui-" + repos[system] ||
    !Number.isSafeInteger(pr.number)
  )
    return [];
  const prefix = /^\[(JT-\d{5,9}(?:,\s*JT-\d{5,9})*)\]/.exec(pr.title)?.[1];
  return [...new Set(prefix?.match(/\d+/g) ?? [])].map((id) => ({
    id: Number(id),
    system,
    phase: "review",
    pr: pr.number,
  }));
}

// Editing an existing receipt is idempotent. Never create a second message to repair a link.
export async function updateLinks(queue, url, request = fetch) {
  const pending = [...queue];
  for (let n = 0; n < 4 && pending.length; n++) {
    const { message, ...item } = pending[0];
    if (!/^\d{17,21}$/.test(message)) throw Error("invalid message");
    try {
      const patch = jobCard({ ...item, historical: true, review: false });
      const r = await request(url + "/messages/" + message, {
        method: "PATCH",
        body: JSON.stringify(patch),
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      if (r.status !== 404 && (!r.ok || (await r.json()).id !== message)) break;
      pending.shift();
    } catch {
      break;
    }
  }
  return pending;
}
