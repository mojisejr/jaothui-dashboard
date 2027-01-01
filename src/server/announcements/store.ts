import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { content } from "~/announcements/content";
const id = z.string().uuid();
const version = z.number().int().min(0).max(2147483646);
export const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  content.extend({ action: z.literal("publish"), id, version }).strict(),
  z
    .object({ action: z.literal("hide"), id, version: version.positive() })
    .strict(),
]);
type Row = {
  id: string;
  title: string;
  body: string;
  link: string | null;
  version: number;
  publishedAt: Date | null;
  updatedAt: Date;
};
type DB = Pick<Prisma.TransactionClient, "$queryRaw">;
export async function execute(db: DB, input: z.infer<typeof command>) {
  if (input.action === "list") {
    return db.$queryRaw<
      Row[]
    >`SELECT id,title,body,link,version,published_at AS "publishedAt", updated_at AS "updatedAt"
      FROM app_announcements.post ORDER BY published_at DESC NULLS LAST,updated_at DESC,id DESC LIMIT 100`;
  }
  const { id, version } = input;
  if (input.action === "hide") {
    const [row] = await db.$queryRaw<
      Row[]
    >`UPDATE app_announcements.post SET published_at=NULL,updated_at=now(),version=version+1
      WHERE id=${id}::uuid AND version=${version} AND published_at IS NOT NULL
      RETURNING id,title,body,link,version,published_at AS "publishedAt",updated_at AS "updatedAt"`;
    return row ?? null;
  }
  const { title, body, link } = input;
  if (version === 0) {
    // Retry the same creation after an uncertain response. Never resurrect a hidden post.
    const [row] = await db.$queryRaw<
      Row[]
    >`INSERT INTO app_announcements.post AS p(id,title,body,link)
      VALUES (${id}::uuid,${title},${body},${link})
      ON CONFLICT (id) DO UPDATE SET id=p.id
      WHERE p.version=1 AND p.published_at IS NOT NULL AND p.title=excluded.title AND p.body=excluded.body AND p.link IS NOT DISTINCT FROM excluded.link
      RETURNING id,title,body,link,version,published_at AS "publishedAt",updated_at AS "updatedAt"`;
    return row ?? null;
  }
  const [row] = await db.$queryRaw<
    Row[]
  >`UPDATE app_announcements.post SET title=${title},body=${body},link=${link},version=version+1,updated_at=now(),published_at=now()
    WHERE id=${id}::uuid AND version=${version}
    RETURNING id,title,body,link,version,published_at AS "publishedAt",updated_at AS "updatedAt"`;
  return row ?? null;
}
