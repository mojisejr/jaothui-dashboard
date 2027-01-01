/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import handler from "~/pages/api/work-center/[action]";
import { reserve, ticket } from "../delivery";
jest.mock("../delivery", () => ({
  reserve: jest.fn(),
  ticket: jest.fn(),
  command: { parse: () => ({ action: "take" }) },
  lookup: { parse: () => ({ id: 4 }) },
}));
jest.mock("../store", () => ({}));
jest.mock("../private", () => ({}));
async function call(action: string, secret: string) {
  const req = {
    query: { action },
    headers: {
      authorization: "Bearer " + secret,
      "content-type": "application/json",
    },
    method: "POST",
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("{}");
    },
  } as unknown as NextApiRequest;
  const status = jest.fn<unknown, [number]>().mockReturnThis();
  await handler(req, {
    status,
    setHeader: jest.fn(),
    json: jest.fn(),
  } as unknown as NextApiResponse);
  return status.mock.calls[0]?.[0];
}
test("relay and chat use independent credentials outside AI worker permissions", async () => {
  const env = process.env;
  const chat = "a".repeat(42),
    relay = "b".repeat(42);
  process.env = {
    ...env,
    WORK_CENTER_ENABLED: "1",
    WORK_CENTER_CHAT_TOKEN: chat,
    WORK_CENTER_RELAY_TOKEN: relay,
  };
  try {
    expect(await call("relay", chat)).toBe(403);
    expect(await call("chat", relay)).toBe(403);
    expect(await call("ticket", relay)).toBe(403);
    expect(reserve).not.toHaveBeenCalled();
    expect(ticket).not.toHaveBeenCalled();
    expect(await call("relay", relay)).toBe(200);
    expect(await call("ticket", chat)).toBe(200);
  } finally {
    process.env = env;
  }
});
