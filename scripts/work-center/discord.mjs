import { shiftCard } from "./cards.mjs";
import {
  openSync,
  fstatSync,
  constants,
  readFileSync,
  closeSync,
} from "node:fs";
import { isAbsolute } from "node:path";

// Only a worker-local secret file. Never export this capability to a model or a browser.
export function secret(path) {
  if (!isAbsolute(path)) throw Error("missing secret");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const m = fstatSync(fd);
    if (
      !m.isFile() ||
      m.nlink !== 1 ||
      m.uid !== process.getuid() ||
      m.mode & 0o077 ||
      m.size > 400
    )
      throw Error("unsafe webhook file");
    const value = readFileSync(fd, "utf8").trim();
    if (
      !/^https:\/\/discord\.com\/api\/webhooks\/[0-9]{17,21}\/[A-Za-z0-9_-]{40,150}$/.test(
        value,
      )
    )
      throw Error("invalid webhook");
    return value;
  } finally {
    closeSync(fd);
  }
}

export function mirror(file, request = fetch) {
  return async ({
    day,
    main,
    errors,
    audits,
    date,
    results,
    checks,
    holds,
    prs,
    probes,
    issues,
    decisions,
    reserved,
    blocked,
  }) => {
    if (
      !Number.isSafeInteger(day) ||
      day < 1 ||
      !Number.isSafeInteger(errors) ||
      errors < 0 ||
      (main != null && (!Number.isSafeInteger(main) || main < 1))
    )
      return "invalid";
    try {
      const response = await request(secret(file) + "?wait=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          shiftCard({
            day,
            main,
            errors,
            audits,
            date,
            results,
            checks,
            holds,
            prs,
            probes,
            issues,
            decisions,
            reserved,
            blocked,
          }),
        ),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return "rejected";
      return /^\d+$/.test((await response.json()).id ?? "")
        ? "confirmed"
        : "unknown";
    } catch {
      // No retry when delivery is uncertain, and no URL/error in the journal.
      return "unknown";
    }
  };
}
