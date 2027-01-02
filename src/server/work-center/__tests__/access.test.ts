/** @jest-environment node */
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import {
  receipt,
  verifyReceipt,
  ownerProof,
  verifyOwner,
  matches,
  cleanImage,
  intake,
  workerCommand,
  inPilot,
} from "../access";
const key = "x".repeat(48);
test("no login, role escalation or forged commands", () => {
  expect(matches(undefined, undefined)).toBe(false);
  expect(matches("weak", "weak")).toBe(false);
  expect(matches(key, key)).toBe(true);
  const job = {
    key: randomUUID(),
    title: "test",
    note: "note",
    kind: "other",
    system: "event",
    urgent: true,
    images: [],
  };
  expect(intake.safeParse(job).success).toBe(true);
  for (const extra of [
    { source: "owner" },
    { urgent: 1 },
    { note: " " },
    { images: ["1", "2", "3", "4"] },
  ])
    expect(intake.safeParse({ ...job, ...extra }).success).toBe(false);
  expect(workerCommand.safeParse({ action: "approve" }).success).toBe(false);
});
test("owner scope and fresh authentication", () => {
  const proof = ownerProof(key, "owner", "team", 1000);
  expect(verifyOwner(proof, key, "owner", "team", true, 1200)).toBe(true);
  expect(verifyOwner(proof, key, "owner", "team", true, 1601)).toBe(false);
  expect(verifyOwner(proof, key, "owner", "team", false, 1601)).toBe(true);
  for (const [id, session, time] of [
    ["owner", "team", 2801],
    ["owner", "other", 1200],
    ["other", "team", 1200],
  ] as const)
    expect(verifyOwner(proof, key, id, session, false, time)).toBe(false);
});
test("receipt binds upload to submitter and request", () => {
  const id = randomUUID(),
    path = id + "/0-" + "a".repeat(64) + ".webp",
    token = receipt(key, path, "team");
  expect(verifyReceipt(token, key, id, "team")).toBe(path);
  expect(() => verifyReceipt(token, key, randomUUID(), "team")).toThrow();
  expect(() => verifyReceipt(token, key, id, "owner")).toThrow();
});
test("image normalization rejects forged content", async () => {
  const img = sharp({
    create: { width: 48, height: 100, channels: 3, background: "red" },
  });
  const safe = await cleanImage(
    await img.clone().withMetadata().webp().toBuffer(),
  );
  expect((await sharp(safe).metadata()).exif).toBeUndefined();
  await expect(cleanImage(await img.png().toBuffer())).rejects.toThrow();
});
test("pilot bounds", () => {
  const ok = (iso: string, night = true) =>
    inPilot("2027-01-03", Date.parse(iso + "+07:00"), night);
  expect(ok("2027-01-03T00:00")).toBe(true);
  expect(ok("2027-01-03T02:31")).toBe(false);
  expect(ok("2027-01-03T09:30", false)).toBe(true);
  expect(ok("2027-01-05T03:00", false)).toBe(false);
  expect(ok("2027-01-06T00:00")).toBe(false);
});
test("optional early intake never grants an early night slot or extends the pilot", () => {
  const day = "2027-01-02";
  const now = Date.parse("2027-01-01T08:30+07:00");
  expect(inPilot(day, now, false)).toBe(false);
  expect(inPilot(day, now, true, true)).toBe(false);
  expect(inPilot(day, now, false, true)).toBe(true);
  expect(inPilot(day, now - 86400000, false, true)).toBe(false);
  expect(inPilot(day, now + 3 * 86400000, false, true)).toBe(false);
  expect(workerCommand.safeParse({ action: "waiting" }).success).toBe(true);
});

it("continues only opted-in dispatch, retaining Thai shift boundaries", () => {
  const at = (time: string, night: boolean) =>
    inPilot(
      "2027-01-02",
      Date.parse("2028-01-05T" + time + ":00+07:00"),
      night,
      false,
      true,
    );
  expect(at("00:00", true)).toBe(true);
  expect(at("02:29", false)).toBe(true);
  expect(at("02:30", true)).toBe(false);
  expect(at("02:59", false)).toBe(false);
  expect(at("03:00", false)).toBe(true);
  expect(at("03:00", true)).toBe(false);
  expect(
    inPilot("2027-02-29", Date.parse("2028-01-01"), false, false, true),
  ).toBe(false);
});
