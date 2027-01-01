/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { command, execute } from "../store";

const post = {
  action: "publish",
  id: randomUUID(),
  version: 0,
  title: " ข่าววันนี้ ",
  body: "บรรทัดแรก\nบรรทัดสอง",
  link: "https://www.jaothui.com/v2",
};
test("only supported commands, complete content and HTTPS destinations", () => {
  expect(command.parse(post)).toMatchObject({ title: "ข่าววันนี้" });
  for (const patch of [
    { version: -1 },
    { title: " " },
    { body: "x".repeat(2001) },
    { link: "javascript:alert(1)" },
    { link: "https://abc@login.test/" },
    { link: "http://localhost" },
    { link: "https://foo.bar\\@other.test" },
    { action: "remove" },
    { publishedAt: "now" },
  ])
    expect(command.safeParse({ ...post, ...patch }).success).toBe(false);
});

const url = process.env.ANNOUNCEMENT_TEST_URL;
(url ? test : test.skip)(
  "publish, duplicate retry, stale edit, hide and re-publish the same ID",
  async () => {
    const address = new URL(url!);
    expect(address.hostname).toBe("localhost");
    expect(address.searchParams.get("host")).toMatch(/\/.tmp\/jt5$/);
    const client = new PrismaClient({ datasources: { db: { url: url! } } });
    try {
      await expect(
        client.$transaction(async (db) => {
          const create = command.parse(post);
          expect(await execute(db, create)).toMatchObject({ version: 1 });
          expect(await execute(db, create)).toMatchObject({ version: 1 });
          expect(
            await execute(db, command.parse({ ...post, title: "collision" })),
          ).toBeNull();
          const edit = command.parse({
            ...post,
            version: 1,
            title: "หัวข้อใหม่",
            link: "",
          });
          expect(await execute(db, edit)).toMatchObject({
            version: 2,
            link: null,
          });
          expect(await execute(db, edit)).toBeNull();
          const hide = command.parse({
            action: "hide",
            version: 2,
            id: post.id,
          });
          expect(await execute(db, hide)).toMatchObject({
            version: 3,
            publishedAt: null,
          });
          expect(await execute(db, hide)).toBeNull();
          expect(
            await execute(db, command.parse({ ...post, version: 3 })),
          ).toMatchObject({
            version: 4,
            publishedAt: expect.any(Date) as Date,
          });
          const records = await execute(db, { action: "list" });
          expect(records).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: post.id, version: 4 }),
            ]),
          );
          throw Error("rollback test");
        }),
      ).rejects.toThrow("rollback test");
    } finally {
      await client.$disconnect();
    }
  },
);
