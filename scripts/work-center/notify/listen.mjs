// Session-mode Postgres only. The listener role needs CONNECT, no table grants.
// The payload is a wake hint, never executable input or evidence of ownership.
import pg from "pg";
export function listen(options, wake, onFault = () => {}) {
  let closed = false,
    client,
    retry,
    last = 0;
  function connect() {
    if (closed) return;
    let ended = false;
    const socket = (client = new pg.Client({
      ...options,
      connectionTimeoutMillis: 6000,
      keepAlive: true,
    }));
    function lost() {
      if (closed || ended) return;
      ended = true;
      onFault();
      socket.end().catch(() => {});
      retry = setTimeout(connect, 15000);
    }
    socket.on("error", lost);
    socket.on("end", lost);
    socket.on("notification", (n) => {
      if (
        closed ||
        ended ||
        n.channel !== "jt_work_center" ||
        !/^\d+$/.test(n.payload)
      )
        return;
      if (Date.now() - last >= 1500) {
        last = Date.now();
        wake(n.payload);
      }
    });
    socket
      .connect()
      .then(() => socket.query("LISTEN jt_work_center"))
      .then(() => options.onReady?.())
      .catch(lost);
  }
  connect();
  return async () => {
    closed = true;
    clearTimeout(retry);
    await client?.end().catch(() => {});
  };
}
export async function connectWake(connectionString, wake, onFault) {
  const url = new URL(connectionString);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.search ||
    !url.username ||
    url.port === "6543"
  )
    throw Error("requires direct TLS connection");
  return listen(
    { connectionString, ssl: { rejectUnauthorized: true } },
    wake,
    onFault,
  );
}
