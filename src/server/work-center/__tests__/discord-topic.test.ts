import { topic } from "../discord-topic";
test("only classify a broad work area without returning ticket data", () => {
  expect(topic("ระบบบอร์ดแคชข้อความ", "feature")).toBe("broadcast");
  expect(topic("การใช้งานในหน้าแอปต้องรอโหลดช้า", "bug")).toBe("performance");
  expect(topic("ใบรับรอง 123456789 @everyone", "bug")).toBe("cert");
  expect(topic("งานของเบอร์ 123456789", "other")).toBe("other");
  expect(topic("private", "constructor")).toBe("other");
});
