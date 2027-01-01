import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { WorkProvider } from "../WorkProvider";
import { WorkHome, WorkBell } from "../Inbox";
import Jobs from "~/pages/dashboard/jobs/index";
import NewJob from "~/pages/dashboard/jobs/new";
import {
  getFeed,
  decideJob,
  markRead,
  ownerLogin,
  submitJob,
  uploadImage,
} from "~/work-center/client";
import type { Feed, Job } from "~/work-center/types";
import { dimensions, prepareImage } from "../images";

jest.mock("~/context/auth.context", () => ({
  useAuth: () => ({ logout: jest.fn() }),
}));

jest.mock("~/work-center/client", () => ({
  enabled: true,
  getFeed: jest.fn(),
  decideJob: jest.fn(),
  ownerLogout: jest.fn(),
  ownerLogin: jest.fn(),
  markRead: jest.fn(),
  submitJob: jest.fn(),
  uploadImage: jest.fn(),
}));
jest.mock("../images", () => ({
  ...jest.requireActual<{ dimensions: typeof dimensions }>("../images"),
  prepareImage: jest.fn(),
}));
const job: Job = {
  id: 42,
  version: 3,
  created: "2027-01-01T10:00:00Z",
  updated: "2027-01-01T10:02:00Z",
  source: "team",
  kind: "bug",
  system: "dashboard",
  title: "อัปโหลดรูปไม่ได้",
  urgent: true,
  state: "decision",
  summary: "",
  proposal: {
    reason: "รออนุมัติ",
    suggestion: "ตรวจขนาดรูป",
    risk: "ต่ำ",
    cost: "ไม่มี",
    scope: "ทดสอบเท่านั้น",
    impact: "ระบบทดสอบ",
  },
};
const feed: Feed = {
  owner: true,
  jobs: [job],
  notices: [
    {
      id: 31,
      jobId: 42,
      kind: "decision",
      text: "ต้องเคาะ",
      created: job.updated,
      read: false,
    },
  ],
  now: job.updated,
};
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getFeed).mockResolvedValue(feed);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
function inbox() {
  return render(
    <WorkProvider token="team">
      <WorkBell />
      <WorkHome />
    </WorkProvider>,
  );
}
it("keeps a pending decision after marking a notice read and confirms the displayed version", async () => {
  inbox();
  fireEvent.click(await screen.findByRole("button", { name: /แจ้งเตือน/ }));
  fireEvent.click(screen.getByText("อ่านทั้งหมด"));
  await waitFor(() => expect(markRead).toHaveBeenCalledWith([31]));
  fireEvent.click(screen.getByLabelText("ปิดการแจ้งเตือน"));
  fireEvent.click(screen.getByText("อัปโหลดรูปไม่ได้"));
  fireEvent.click(screen.getByText("อนุมัติตามข้อเสนอ"));
  expect(decideJob).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByText("ยืนยันการตัดสินใจ"));
  });
  expect(decideJob).toHaveBeenCalledWith({
    id: 42,
    version: 3,
    choice: "approve",
    comment: "",
  });
});
it("does not display private data when owner session ends", async () => {
  const root = inbox();
  await screen.findByText(job.title);
  root.rerender(
    <WorkProvider token={null}>
      <WorkBell />
      <WorkHome />
    </WorkProvider>,
  );
  expect(screen.queryByText(job.title)).toBeNull();
  expect(screen.queryByText("ต้องเคาะ")).toBeNull();
});
it("renders no owner controls to team accounts", async () => {
  jest.mocked(getFeed).mockResolvedValue({ ...feed, owner: false });
  inbox();
  await screen.findByText("แจ้งงาน");
  expect(screen.queryByText(job.title)).toBeNull();
  expect(screen.queryByText("ต้องเคาะ")).toBeNull();
});
it("bounds photos and preserves legibility of long screenshots", () => {
  expect(dimensions(4000, 3000)).toEqual([2048, 1536]);
  expect(dimensions(900, 6100)).toEqual([900, 6100]);
  expect(dimensions(400, 200)).toEqual([400, 200]);
});
it("does not re-upload successful attachments or issue a second key after failed submit", async () => {
  let num = 0;
  Object.assign(URL, {
    createObjectURL: jest.fn(() => "blob:" + ++num),
    revokeObjectURL: jest.fn(),
  });
  Object.assign(crypto, { randomUUID: jest.fn(() => "unique") });
  jest.mocked(getFeed).mockResolvedValue({ ...feed, owner: false });
  jest.mocked(prepareImage).mockResolvedValue(new Blob());
  jest
    .mocked(uploadImage)
    .mockResolvedValueOnce("a")
    .mockResolvedValueOnce("b")
    .mockRejectedValueOnce(new Error("ลองใหม่"))
    .mockResolvedValue("c");
  jest
    .mocked(submitJob)
    .mockRejectedValueOnce(new Error("ติดต่อไม่ได้"))
    .mockResolvedValueOnce({ id: 5 });
  render(
    <WorkProvider token="team">
      <NewJob />
    </WorkProvider>,
  );
  fireEvent.change(await screen.findByLabelText("เรื่อง"), {
    target: { value: "ทดสอบ" },
  });
  fireEvent.change(screen.getByLabelText("รายละเอียด"), {
    target: { value: "แนบรูป" },
  });
  const f = new File(["x"], "x.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("เลือกรูปภาพ"), {
    target: { files: [f, f, f, f] },
  });
  expect(prepareImage).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("เลือกรูปภาพ"), {
    target: { files: [f, f, f] },
  });
  await screen.findByLabelText("ลบรูปที่ 3");
  fireEvent.click(screen.getByText("ส่งงาน"));
  fireEvent.click(await screen.findByText("ลองส่งอีกครั้ง"));
  await screen.findByText(/ติดต่อไม่ได้/);
  fireEvent.click(screen.getByText("ลองส่งอีกครั้ง"));
  await screen.findByText("รับงานแล้ว");
  expect(uploadImage).toHaveBeenCalledTimes(4);
  expect(submitJob).toHaveBeenCalledTimes(2);
  expect(jest.mocked(submitJob).mock.calls[0]?.[0]).toEqual(
    jest.mocked(submitJob).mock.calls[1]?.[0],
  );
});
it("invalidates pending confirmation if another owner tab changed the revision", async () => {
  inbox();
  fireEvent.click(await screen.findByText(job.title));
  fireEvent.click(screen.getByText("อนุมัติตามข้อเสนอ"));
  jest
    .mocked(getFeed)
    .mockResolvedValue({ ...feed, jobs: [{ ...job, version: 4 }] });
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await screen.findByText(/รายการเปลี่ยนแล้ว/);
  expect(screen.queryByText("ยืนยันการตัดสินใจ")).toBeNull();
  expect(decideJob).not.toHaveBeenCalled();
});
it("hides owner data on logout in another tab even if a stale request completes", async () => {
  inbox();
  await screen.findByText(job.title);
  let release: ((x: Feed) => void) | undefined;
  jest.mocked(getFeed).mockImplementationOnce(
    () =>
      new Promise<Feed>((resolve) => {
        release = resolve;
      }),
  );
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key: "jt-owner-exit" }));
    release?.(feed);
  });
  expect(screen.queryByText(job.title)).toBeNull();
  expect(screen.queryByRole("button", { name: /แจ้งเตือน/ })).toBeNull();
});
it("alerts on unclaimed urgent jobs after 60s and retains the morning report", async () => {
  jest.mocked(getFeed).mockResolvedValue({
    ...feed,
    jobs: [{ ...job, state: "queued" }],
    notices: [
      {
        id: 8,
        text: "ดำเนินการสำเร็จ 3 งาน",
        kind: "report",
        read: true,
        created: job.updated,
      },
    ],
  });
  inbox();
  await screen.findByText(/งานด่วนยังไม่มีผู้รับ/);
  expect(screen.getByText(/รายงานกะล่าสุด/)).toBeVisible();
  expect(screen.getByText("ดำเนินการสำเร็จ 3 งาน")).toBeVisible();
});
it("blocks an accidental owner-to-team downgrade after session expiry", async () => {
  render(
    <WorkProvider token="team">
      <NewJob />
    </WorkProvider>,
  );
  await screen.findByText("มอบหมายงาน");
  fireEvent.change(screen.getByLabelText("เรื่อง"), {
    target: { value: "คำสั่งส่วนตัว" },
  });
  jest.mocked(getFeed).mockResolvedValue({ ...feed, owner: false });
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(await screen.findByText(/บัญชีเปลี่ยนไปแล้ว/)).toBeVisible();
  expect(screen.getByText("ส่งงาน")).toBeDisabled();
  expect(submitJob).not.toHaveBeenCalled();
});
it("hides owner login and closed intake while keeping the job list available", async () => {
  jest.mocked(getFeed).mockResolvedValue({
    ...feed,
    owner: false,
    ownerEnabled: false,
    intakeEnabled: false,
  });
  await act(async () => {
    inbox();
  });
  expect(screen.queryByText("สำหรับเจ้าของ")).toBeNull();
  expect(screen.queryByText("แจ้งงาน")).toBeNull();
  expect(screen.getByText("รายการงาน")).toBeVisible();
});
it("uses a single masked personal code field for owner login", async () => {
  jest
    .mocked(getFeed)
    .mockResolvedValue({ ...feed, owner: false, personalCode: true });
  await act(async () => {
    inbox();
  });
  fireEvent.click(screen.getByText("สำหรับเจ้าของ"));
  expect(screen.queryByLabelText("อีเมลเจ้าของ")).toBeNull();
  const code = screen.getByLabelText("รหัสส่วนตัวเจ้าของ");
  expect(code).toHaveAttribute("type", "password");
  fireEvent.change(code, { target: { value: "012345" } });
  await act(async () => {
    fireEvent.click(screen.getByText("ยืนยันตัวตน"));
  });
  expect(ownerLogin).toHaveBeenCalledWith("owner@local.invalid", "012345");
});
it("removes pending confirmation and all actions when decisions are disabled", async () => {
  inbox();
  fireEvent.click(await screen.findByText(job.title));
  fireEvent.click(screen.getByText("อนุมัติตามข้อเสนอ"));
  jest.mocked(getFeed).mockResolvedValue({ ...feed, decisionsEnabled: false });
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(screen.getByText("ข้อเสนอเพื่อพิจารณา")).toBeVisible();
  expect(screen.queryByText("ยืนยันการตัดสินใจ")).toBeNull();
  expect(screen.queryByText("อนุมัติตามข้อเสนอ")).toBeNull();
  expect(decideJob).not.toHaveBeenCalled();
});
it("blocks intake on the direct form route when disabled", async () => {
  jest
    .mocked(getFeed)
    .mockResolvedValue({ ...feed, owner: false, intakeEnabled: false });
  render(
    <WorkProvider token="team">
      <NewJob />
    </WorkProvider>,
  );
  expect(await screen.findByText("ปิดรับงานชั่วคราว")).toBeVisible();
  expect(screen.queryByLabelText("เรื่อง")).toBeNull();
  expect(submitJob).not.toHaveBeenCalled();
});
it("explains manual review before saving and keeps the receipt accurate if refresh fails", async () => {
  Object.assign(crypto, { randomUUID: jest.fn(() => "unique") });
  jest
    .mocked(getFeed)
    .mockResolvedValueOnce({ ...feed, owner: false, dispatchEnabled: false })
    .mockRejectedValueOnce(new Error("offline"));
  jest.mocked(submitJob).mockResolvedValue({ id: 5 });
  render(
    <WorkProvider token="team">
      <NewJob />
    </WorkProvider>,
  );
  expect(await screen.findByText(/ไม่ส่งงานให้ AI/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("เรื่อง"), {
    target: { value: job.title },
  });
  fireEvent.change(screen.getByLabelText("รายละเอียด"), {
    target: { value: "แนบรูป" },
  });
  fireEvent.click(screen.getByText("บันทึกเรื่อง"));
  expect(await screen.findByText("บันทึกเรื่องแล้ว")).toBeVisible();
  expect(screen.getByText("JT-00005")).toBeVisible();
  expect(screen.getByText(/ไม่ส่งงานให้ AI/)).toBeVisible();
  expect(screen.queryByText("รับงานแล้ว")).toBeNull();
});
it("offers the matching PR to the owner without approval, retry, or deployment controls", async () => {
  const url = "https://github.com/mojisejr/jaothui-dashboard/pull/234";
  jest.mocked(getFeed).mockResolvedValue({
    ...feed,
    jobs: [
      {
        ...job,
        state: "paused",
        proposal: undefined,
        checkpoint: url + "\n" + "a".repeat(40),
        summary: "รอรีวิว PR #234 · ยังไม่ได้รวมโค้ด",
      },
    ],
  });
  inbox();
  fireEvent.click(await screen.findByText(job.title));
  expect(
    screen.getByRole("link", { name: "เปิด PR #234 บน GitHub" }),
  ).toHaveAttribute("href", url);
  expect(screen.queryByText("ทำต่อ")).toBeNull();
  expect(screen.queryByText("อนุมัติตามข้อเสนอ")).toBeNull();
});

it("anchors Discord links after the authorized feed loads without opening a decision", async () => {
  const scroll = jest.fn();
  const original = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  HTMLElement.prototype.scrollIntoView = scroll;
  window.history.replaceState(null, "", "/dashboard/jobs#JT-00042");
  try {
    render(
      <WorkProvider token="team">
        <Jobs />
      </WorkProvider>,
    );
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(document.getElementById("JT-00042")?.textContent).toContain(
      job.title,
    );
    expect(decideJob).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    window.history.replaceState(null, "", "/");
    if (original)
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("shows night work above the queue with trusted PR links only, without expanding the log", async () => {
  const link = "https://github.com/mojisejr/jaothui-mobile/pull/87";
  jest.mocked(getFeed).mockResolvedValue({
    ...feed,
    jobs: [
      {
        ...job,
        system: "mobile",
        source: "oracle",
        state: "paused",
        summary: "รอรีวิว PR #87 · ยังไม่ได้รวมโค้ด",
        checkpoint: link + "\nchecks",
      },
    ],
    notices: [
      {
        id: 200,
        kind: "report",
        read: false,
        created: job.updated,
        text: "กะ 2/3 · 2027-01-03\nตรวจโค้ด 1 รอบ · เปิด PR 1 รายการ · รอตัดสินใจ 0 งาน\nJT-42 · mobile · ค้นหาควาย · รอรีวิว PR #87\nเรียก AI 1 ครั้ง • รวม 7 ครั้ง",
      },
    ],
  });
  inbox();
  const panel = await screen.findByRole("region", { name: "รายงานกะกลางคืน" });
  expect(panel).toHaveTextContent("ตรวจโค้ด 1 รอบ");
  expect(screen.getByRole("link", { name: /ดูโค้ด PR #87/ })).toHaveAttribute(
    "href",
    link + "/files",
  );
  expect(
    panel.compareDocumentPosition(
      screen.getByRole("button", { name: /ส่งมอบแล้ว/ }),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
it("explains the previous pilot result without displaying yesterday's business backlog", async () => {
  jest.mocked(getFeed).mockResolvedValue({
    ...feed,
    notices: [
      {
        id: 901,
        kind: "report",
        created: job.updated,
        read: true,
        text: "กะ 1/3 · 2027-01-02 · ตรวจงานและเปิด PR ให้รีวิว\nกลางวันก่อนหน้า JT-7 รายการเก่า\nJT-8 • รอบขอรับงานใช้เวลา 1707 มิลลิวินาที วัดที่ตัวรับงาน 1 ครั้ง\nเรียก AI 0 ครั้ง • รวม 6 ครั้ง",
      },
    ],
  });
  inbox();
  await screen.findByRole("region", { name: "รายงานกะกลางคืน" });
  expect(
    screen.getByText(/รอบขอรับงานใช้เวลา/, { selector: "li" }),
  ).toBeVisible();
  expect(
    screen.getByText(/เรียก AI 0 ครั้ง/, { selector: "span" }),
  ).toBeVisible();
});
it("never exposes night reports to a team session", async () => {
  jest.mocked(getFeed).mockResolvedValue({
    ...feed,
    owner: false,
    notices: [
      {
        id: 900,
        kind: "report",
        read: false,
        created: job.updated,
        text: "private-night",
      },
    ],
  });
  inbox();
  await screen.findByText("แจ้งงาน");
  expect(screen.queryByText(/private-night/)).toBeNull();
  expect(screen.getByText(/ดูรายงานกะกลางคืน/)).toBeVisible();
});

it("shows the shift digest above intake without owner login or private data", async () => {
  jest
    .mocked(getFeed)
    .mockResolvedValue({
      ...feed,
      owner: false,
      ownerEnabled: false,
      shiftDigest: {
        day: 1,
        latency: 1707,
        created: "2027-01-01T19:40:23Z",
        calls: 0,
        checked: 0,
        passed: 0,
        reserved: false,
        blocked: false,
      },
      notices: [
        {
          id: 40,
          kind: "report",
          text: "private-details",
          created: "2027-01-01T19:40:23Z",
          read: false,
        },
      ],
    });
  inbox();
  const panel = await screen.findByRole("region", { name: "สรุปกะกลางคืน" });
  expect(panel).toHaveTextContent("1.71 วินาที");
  expect(panel).toHaveTextContent("เรียก AI 0 ครั้ง");
  expect(screen.queryByText("private-details")).toBeNull();
  expect(screen.queryByText(/ดูรายงานกะกลางคืน/)).toBeNull();
});
