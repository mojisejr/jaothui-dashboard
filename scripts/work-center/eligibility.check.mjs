import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { classify } from "./eligibility.mjs";
import { authorizePatrol, patrolSpec } from "./night.mjs";

const job = { id: 71, source: "team", system: "dashboard" };
const file = "src/components/Welcome.tsx";
const copy = "<p>อัพเดทข่าวสาร</p>";
const fixed = "<p>อัปเดตข่าวสาร</p>";
function tier(before, after, task = job, path = file, scope) {
  const wrap = (source) => "export const Card = () => " + source + ";";
  return classify(
    task,
    new Map([[path, wrap(before)]]),
    [{ path, content: wrap(after) }],
    ts,
    scope,
  );
}

test("green is a single approved editorial change or bounded token adjustment", () => {
  for (const [a, b] of [
    [copy, fixed],
    ["<h2>ข่าว</h2>", "<h2>ข่าวสาร</h2>"],
    [
      '<p className="md:px-2 text-base">ข่าว</p>',
      '<p className="md:px-3 text-base">ข่าว</p>',
    ],
    [
      '<p className="text-text-muted">ข่าว</p>',
      '<p className="text-text-main">ข่าว</p>',
    ],
  ])
    assert.equal(tier(a, b), "green");
  assert.equal(
    tier(copy, fixed, { ...job, source: "owner", system: "web" }),
    "green",
  );
});

test("blue keeps empty, pending and image copy in the same category, or makes text wrap", () => {
  for (const [a, b] of [
    [
      '<p role="status">กำลังโหลด...</p>',
      '<p role="status">กำลังโหลดข้อมูล…</p>',
    ],
    ["<p>ไม่มีข้อมูล</p>", "<p>ยังไม่มีข้อมูล</p>"],
    ['<img src={photo} alt="รูปควาย" />', '<img src={photo} alt="ภาพควาย" />'],
    [
      '<h3 className="text-lg">{event.name}</h3>',
      '<h3 className="text-lg break-words">{event.name}</h3>',
    ],
    [
      '<p className="whitespace-nowrap">ข่าว</p>',
      '<p className="whitespace-normal">ข่าว</p>',
    ],
  ])
    assert.equal(tier(a, b, { ...job, system: "event" }), "blue");
});

test("no promotion for untrusted origins, forged or out-of-scope patrols", () => {
  for (const extra of [
    { source: "oracle" },
    { system: "mobile" },
    { recovering: true },
    { approval: {} },
    { source: "staff" },
  ])
    assert.equal(tier(copy, fixed, { ...job, ...extra }), null);
  const start = "2027-01-02";
  const task = {
    ...job,
    ...patrolSpec(start, 1, 2),
    source: "oracle",
    version: 2,
  };
  const scope = authorizePatrol(task, start, 1, [1, 2, task.id]);
  const path = scope.paths[0];
  assert.equal(tier(copy, fixed, task, path, scope), "green");
  assert.equal(tier(copy, fixed, task, file, scope), null);
  assert.equal(tier(copy, fixed, { ...task }, path, scope), null);
  assert.equal(tier(copy, fixed, task, path, { ...scope }), null);
  assert.equal(tier(copy, fixed, job, path, scope), null);
});

test("reject sensitive paths, ambiguous ancestry and hidden behavior changes", () => {
  for (const name of [
    "work-center/Job",
    "../Secret",
    "Settings",
    "Payment",
    "Auth",
    "Wallet",
    "Policy",
    "Admin",
    "Register",
    "Login",
    "Contract",
    "api/Test",
    "Header.test",
  ])
    assert.equal(
      tier(copy, fixed, job, "src/components/" + name + ".tsx"),
      null,
    );
  for (const tag of [
    "button",
    "label",
    "form",
    "a",
    "Link",
    "script",
    "style",
    "textarea",
    "Dialog",
    "select",
    "ButtonGroup",
  ])
    assert.equal(
      tier(
        "<" + tag + ">" + copy + "</" + tag + ">",
        "<" + tag + ">" + fixed + "</" + tag + ">",
      ),
      null,
    );
  for (const attr of [
    "{...props}",
    "tabIndex={0}",
    'role="button"',
    "onClick={act}",
    'aria-hidden="true"',
    "contentEditable",
    "ref={el}",
  ])
    assert.equal(
      tier(
        "<div " + attr + ">" + copy + "</div>",
        "<div " + attr + ">" + fixed + "</div>",
      ),
      null,
    );
  for (const after of [
    copy,
    fixed + "; alert(1)",
    fixed + "\n",
    fixed + "<",
    fixed.replace("ข่าวสาร", "ราคา"),
    "<p>ยืนยันชำระเงินแล้ว</p>",
    "<p>อัปเดตข่าวสาร{run()}</p>",
    "<p>อัปเดตข่าวสาร\u202e</p>",
  ])
    assert.equal(tier(copy, after), null);
  assert.equal(
    tier("<>" + copy + copy + "</>", "<>" + fixed + fixed + "</>"),
    null,
  );
  assert.equal(tier("<p>กำลังโหลด</p>", "<p>ไม่มีข้อมูล</p>"), null);
  assert.equal(
    tier('<img alt="" src={x} />', '<img alt="รูปควาย" src={x} />'),
    null,
  );
  assert.equal(
    tier("loading ? " + copy + " : null", "!loading ? " + fixed + " : null"),
    null,
  );
  assert.equal(tier("submit(" + copy + ")", "submit(" + fixed + ")"), null);
  assert.equal(
    classify(
      job,
      new Map([[file, copy]]),
      Array(2).fill({ path: file, content: fixed }),
      ts,
    ),
    null,
  );
});

test("styles cannot hide controls, inject CSS, switch breakpoints, or encode secrets", () => {
  const p = (classes) => '<p className="' + classes + '">ข่าวสาร</p>';
  for (const bad of [
    "hidden",
    "p-96",
    "overflow-hidden",
    "sr-only",
    "opacity-0",
    "md:p-3",
    "p-3 break-words",
    "bg-[url(https://test)]",
    "p-3 !hidden",
    'p-3" onClick={act} id="x',
  ])
    assert.equal(tier(p("p-2"), p(bad)), null);
  assert.equal(
    tier(
      '<div className="p-2"><button>OK</button></div>',
      '<div className="p-3"><button>OK</button></div>',
    ),
    null,
  );
});
test("formatting must not expose a secret or change hidden or conditional content", () => {
  for (const text of [
    "{user.token}",
    "{account.cardNumber}",
    "{wallet.balance}",
    "เบอร์โทร 0999999999",
    "{props.children}",
  ]) {
    const before = '<p className="truncate">' + text + "</p>";
    assert.equal(tier(before, before.replace("truncate", "break-words")), null);
  }
  for (const attrs of [
    'className="hidden"',
    'className={editing ? "hidden" : ""}',
  ]) {
    const before = "<p " + attrs + ">อัพเดทข่าวสาร</p>";
    assert.equal(tier(before, before.replace("อัพเดท", "อัปเดต")), null);
  }
});

test("only restore the whole static photo frame, never replace its source or alter controls", () => {
  const photo =
    '<img className="w-full h-44 object-cover" src={photo} alt="ภาพควาย" />';
  const fit = photo.replace("object-cover", "object-contain");
  assert.equal(tier(photo, fit), "blue");
  assert.equal(tier(photo, fit.replace("{photo}", "{different}")), null);
  for (const x of [
    "<button>" + photo + "</button>",
    photo.replace("src=", "onClick={open} src="),
    photo.replace("h-44", "opacity-0"),
  ]) {
    assert.equal(tier(x, x.replace("object-cover", "object-contain")), null);
  }
});
