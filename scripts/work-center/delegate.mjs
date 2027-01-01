// Run from the owner's authenticated tool or an Oracle-only process. Read JSON on stdin.
// Intake-only credentials are separate from worker credentials and owner decisions.
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
export async function enqueue(data, env, send = fetch) {
  const url = new URL(env.WORK_CENTER_ORIGIN);
  const token = env.WORK_CENTER_INBOX_TOKEN;
  if (
    url.protocol !== "https:" ||
    url.origin !== env.WORK_CENTER_ORIGIN ||
    !(token?.length >= 32)
  )
    throw Error("Unconfigured inbox");
  const r = await send(new URL("/api/work-center/delegate", url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
    },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error("Not acknowledged");
  const { id } = await r.json();
  if (!Number.isSafeInteger(id) || id < 1)
    throw Error("Invalid acknowledgement");
  return id;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let key = randomUUID();
  try {
    let text = "";
    for await (const c of process.stdin) {
      text += c;
      if (text.length > 24000) throw Error("Too large");
    }
    const data = JSON.parse(text);
    if (data.key) key = data.key;
    const id = await enqueue(
      { ...data, key, images: data.images ?? [] },
      process.env,
    );
    console.log("บันทึกงาน JT-" + String(id).padStart(5, "0") + " แล้ว");
  } catch {
    console.error(
      "ยังไม่ยืนยันผล กรุณาตรวจแล้วลองด้วย key เดิม",
      /^[a-f0-9-]{36}$/i.test(key) ? key : "",
    );
    process.exitCode = 1;
  }
}
