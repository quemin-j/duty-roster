import test from "node:test";
import assert from "node:assert/strict";
import { parseHistoryRecords } from "./history.js";

const people = [
  { id: "l1", name: "张三", role: "leader" },
  { id: "s1", name: "李四", role: "staff" },
];

test("imports CSV and JSON history by member name or id", () => {
  const csv = parseHistoryRecords(
    "日期,姓名,岗位\n2025-12-01,张三,带班领导\n2025-12-02,李四,普通值班人员\n",
    people,
  );
  assert.deepEqual(csv.map(({ date, personId, role, completed }) => [
    date, personId, role, completed,
  ]), [
    ["2025-12-01", "l1", "leader", true],
    ["2025-12-02", "s1", "staff", true],
  ]);
  const json = parseHistoryRecords(
    JSON.stringify([{ date: "2025-12-03", personId: "s1", role: "staff" }]),
    people,
  );
  assert.equal(json[0].personId, "s1");
  assert.equal(json[0].completed, true);
});

test("rejects malformed, unmatched, and role-mismatched history rows", () => {
  assert.throws(() => parseHistoryRecords("日期,姓名\n无效日期,张三\n", people), /日期无效/);
  assert.throws(() => parseHistoryRecords(
    JSON.stringify([{ date: "2025-12-01", name: "未知成员", role: "staff" }]), people,
  ), /找不到对应成员/);
  assert.throws(() => parseHistoryRecords(
    JSON.stringify([{ date: "2025-12-01", personId: "l1", role: "staff" }]), people,
  ), /岗位与成员资格不匹配/);
});
