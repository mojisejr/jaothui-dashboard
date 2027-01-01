/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import handler from "~/pages/api/announcements";
import { isAuth } from "~/server/services/auth.service";
import type * as Store from "../store";
import { execute } from "../store";
jest.mock("~/server/db", () => ({ db: {} }));
jest.mock("~/server/services/auth.service", () => ({ isAuth: jest.fn() }));
jest.mock("../store", () => ({
  ...jest.requireActual<typeof Store>("../store"),
  execute: jest.fn(),
}));

async function send(
  headers: Record<string, string> = {},
  method = "POST",
  body: unknown = { action: "list" },
) {
  const status = jest.fn<unknown, [number]>().mockReturnThis();
  const res = {
    status,
    end: jest.fn(),
    setHeader: jest.fn(),
    json: jest.fn(),
  } as unknown as NextApiResponse;
  await handler(
    {
      method,
      headers: {
        origin: "https://dashboard.example",
        host: "dashboard.example",
        authorization: "Bearer test",
        "content-type": "application/json",
        ...headers,
      },
      body,
    } as NextApiRequest,
    res,
  );
  return status.mock.calls[0]?.[0];
}
const env = process.env;
beforeEach(() => {
  process.env = { ...env, secret: "test", username: "test" };
  jest.clearAllMocks();
  jest.mocked(isAuth).mockReturnValue(true);
});
afterEach(() => {
  process.env = env;
});
test("no data access on method, auth, origin, content or schema rejection", async () => {
  expect(await send({}, "GET")).toBe(405);
  expect(await send({ authorization: "" })).toBe(401);
  expect(await send({ origin: "https://different.example" })).toBe(403);
  expect(await send({ "content-type": "text/plain" })).toBe(415);
  expect(await send({}, "POST", { action: "publish" })).toBe(400);
  jest.mocked(isAuth).mockReturnValue(false);
  expect(await send()).toBe(401);
  expect(execute).not.toHaveBeenCalled();
});
test("returns a conflict or temporary error without exposing storage failures", async () => {
  jest
    .mocked(execute)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error("private"))
    .mockResolvedValueOnce([]);
  expect(await send()).toBe(409);
  expect(await send()).toBe(503);
  expect(await send()).toBe(200);
});
