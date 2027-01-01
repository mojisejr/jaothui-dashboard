import { z } from "zod";

export const content = z.object({
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(2000),
  link: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      if (!value) return true;
      if (!/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return false;
      try {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          !!url.hostname
        );
      } catch {
        return false;
      }
    })
    .transform((value) => (value ? new URL(value).href : null))
    .pipe(z.string().max(2048).nullable()),
});
export type Announcement = {
  id: string;
  version: number;
  title: string;
  body: string;
  link: string | null;
  publishedAt: string | null;
  updatedAt: string;
};
