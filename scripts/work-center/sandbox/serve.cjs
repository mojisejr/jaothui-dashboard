const http = require("node:http"),
  { spawn } = require("node:child_process"),
  fs = require("fs");
const dir = process.cwd() + "/.tmp/jtwc3";
const secret = () => require("node:crypto").randomBytes(32).toString("hex");
if (
  process.env.WORK_CENTER_SANDBOX !== "local" ||
  !fs.existsSync(dir + "/.s.PGSQL.55438")
)
  throw Error("private local fixture only");
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  DATABASE_URL: "postgresql://wcdev@localhost:55438/jobs4?host=" + dir,
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_WORK_CENTER: "1",
  WORK_CENTER_ENABLED: "1",
  WORK_CENTER_INTAKE: "1",
  WORK_CENTER_DECISIONS: "1",
  username: "wc-sandbox",
  password: secret(),
  secret: secret(),
  WORK_CENTER_OWNER_UUID: require("node:crypto").randomUUID(),
  WORK_CENTER_SIGNING_KEY: secret(),
  WORK_CENTER_ANON_KEY: secret(),
  WORK_CENTER_EVIDENCE: "database",
  WORK_CENTER_BUSINESS_TOKEN: secret(),
  WORK_CENTER_OWNER_CODE_HASH: require("node:crypto")
    .createHash("sha256")
    .update("demo-only-".repeat(5))
    .digest("hex"),
  WORK_CENTER_WORKER_TOKEN: secret(),
  WORK_CENTER_STORAGE_TOKEN: secret(),
  WORK_CENTER_OWNER_INBOX_TOKEN: secret(),
  WORK_CENTER_ORACLE_INBOX_TOKEN: secret(),
  WORK_CENTER_ORIGINS: "http://127.0.0.1:3312",
  WORK_CENTER_SUPABASE_URL: "http://127.0.0.1:3313",
};
if (!env.DATABASE_URL.includes(dir)) throw Error("sandbox required");
const files = new Map();
const server = http
  .createServer(async (req, res) => {
    const body = [];
    for await (const b of req) body.push(b);
    /** @param {number} n @param {unknown} v */
    const send = (n, v) => {
      res.writeHead(n, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    const route = req.url ?? "";
    if (route.startsWith("/auth/v1/token")) {
      const data = JSON.parse(Buffer.concat(body).toString("utf8"));
      if (
        data.email !== "owner@example.test" ||
        data.password !== "demo-password"
      )
        return send(403, {});
      return send(200, {
        user: {
          id: env.WORK_CENTER_OWNER_UUID,
          email_confirmed_at: "2027-01-01",
        },
      });
    }
    if (req.method === "POST" && route.startsWith("/storage/v1/object/sign/"))
      return send(200, { signedURL: route.substring(11) + "?token=local" });
    if (req.method === "GET" && route.endsWith("?token=local")) {
      res.setHeader("Content-Type", "image/webp");
      res.end(
        files.get(
          route.slice(0, -"?token=local".length).replace("/sign/", "/"),
        ),
      );
      return;
    }
    if (req.method === "POST" && route.startsWith("/storage/v1/object/")) {
      if (files.has(route)) return send(409, { error: "Duplicate" });
      files.set(route, Buffer.concat(body));
      return send(200, { Key: route });
    }
    send(400, {});
  })
  .listen(3313, "127.0.0.1");
const jwt = require("jsonwebtoken");
const test = {
  sandbox: true,
  team: jwt.sign({ username: env.username }, env.secret),
  worker: env.WORK_CENTER_WORKER_TOKEN,
  business: env.WORK_CENTER_BUSINESS_TOKEN,
  delegate: env.WORK_CENTER_OWNER_INBOX_TOKEN,
  oracle: env.WORK_CENTER_ORACLE_INBOX_TOKEN,
};
fs.writeFileSync(dir + "/fixture.json", JSON.stringify(test), { mode: 0o600 });
fs.writeFileSync(dir + "/pid", String(process.pid));
const child = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3312"],
  {
    stdio: "inherit",
    env: {
      ...env,
      NODE_ENV: "production",
      WORK_CENTER_DISPATCH: "1",
      WORK_CENTER_START: new Date(Date.now() + 7 * 3600000)
        .toISOString()
        .slice(0, 10),
    },
  },
);
for (const sig of ["SIGTERM", "SIGINT"])
  process.on(sig, () => {
    child.kill();
    server.close();
  });
child.on("exit", () => {
  server.close();
});
