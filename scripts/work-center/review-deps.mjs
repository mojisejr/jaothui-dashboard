// Older Event installations linked these packages to a temporary checkout.
// Resolve only the two pinned, integrity-checked archives inside the disposable copy.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { lstatSync, readFileSync, unlinkSync, mkdirSync } from "node:fs";
import { run } from "./review-checks.mjs";
export async function repairEventLinks(work, signal) {
  const lock = readFileSync(join(work, "yarn.lock"), "utf8");
  for (const [name, version] of [
    ["jsqr", "1.4.0"],
    ["qrcode.react", "4.2.0"],
  ]) {
    const target = join(work, "node_modules", name);
    const info = lstatSync(target, { throwIfNoEntry: false });
    if (info?.isDirectory()) continue;
    if (info && !info.isSymbolicLink()) throw Error("unexpected dependency");
    const file = name + "-" + version + ".tgz";
    const bytes = readFileSync(
      join(process.env.HOME, ".cache/jaothui-work-center", file),
    );
    const digest = createHash("sha512").update(bytes).digest("base64");
    const entry =
      'resolved "https://registry.npmjs.org/' +
      name +
      "/-/" +
      file +
      '"\n  integrity sha512-' +
      digest;
    if (!lock.includes(entry)) throw Error("dependency mismatch");
    if (info) unlinkSync(target);
    mkdirSync(target);
    await run("/usr/bin/tar", ["-xzf", "-", "--strip-components", "1"], {
      cwd: target,
      env: { PATH: "/usr/bin:/bin" },
      signal,
      input: bytes,
    });
  }
}
