import test from "node:test";
import assert from "node:assert/strict";
import { generateSchedule, validateAssignment } from "./scheduler.js";

const people = [
  { id: "l1", name: "Leader 1", role: "leader", active: true },
  { id: "l2", name: "Leader 2", role: "leader", active: true },
  { id: "r1", name: "Regular F", role: "staff", employment: "regular", gender: "female", active: true },
  { id: "s1", name: "Specialist F", role: "staff", employment: "specialist", gender: "female", active: true },
  { id: "r2", name: "Regular M", role: "staff", employment: "regular", gender: "male", active: true },
  { id: "s2", name: "Specialist M", role: "staff", employment: "specialist", gender: "male", active: true },
];

test("fills normal and special dates with eligible, non-duplicated members", () => {
  const { assignments, warnings } = generateSchedule({
    start: "2026-01-01",
    end: "2026-01-02",
    people,
    assignments: [],
    specialPeriods: [{ start: "2026-01-02", end: "2026-01-02" }],
  });
  assert.deepEqual(warnings, []);
  assert.equal(assignments.filter((item) => item.date === "2026-01-01").length, 2);
  const special = assignments.filter((item) => item.date === "2026-01-02");
  assert.equal(special.length, 3);
  const dutyPeople = special.filter((item) => item.role === "staff").map(
    (item) => people.find((person) => person.id === item.personId),
  );
  assert.equal(dutyPeople[0].gender, dutyPeople[1].gender);
  assert.deepEqual(new Set(dutyPeople.map((person) => person.employment)), new Set(["regular", "specialist"]));
  assert.equal(new Set(special.map((item) => item.personId)).size, special.length);
});

test("preserves existing assignments and reports unmet special-duty constraints", () => {
  const existing = [{ id: "fixed", date: "2026-01-01", personId: "l1", role: "leader" }];
  const { assignments, warnings } = generateSchedule({
    start: "2026-01-01",
    end: "2026-01-01",
    people: people.filter((person) => person.id !== "s1" && person.id !== "s2"),
    assignments: existing,
    specialPeriods: [{ start: "2026-01-01", end: "2026-01-01" }],
  });
  assert.equal(assignments[0], existing[0]);
  assert.equal(assignments.filter((item) => item.role === "staff").length, 0);
  assert.equal(warnings.length, 1);
});

test("distributes assignments to members with lower workloads first", () => {
  const { assignments } = generateSchedule({
    start: "2026-01-01",
    end: "2026-01-03",
    people,
    assignments: [{ id: "old", date: "2025-12-01", personId: "r1", role: "staff" }],
  });
  const dayOneStaff = assignments.find((item) => item.date === "2026-01-01" && item.role === "staff");
  assert.notEqual(dayOneStaff.personId, "r1");
});

test("fills only the missing member of an existing special-duty pair", () => {
  const existing = [
    { id: "lead", date: "2026-01-03", personId: "l1", role: "leader" },
    { id: "regular", date: "2026-01-03", personId: "r1", role: "staff" },
  ];
  const { assignments, warnings } = generateSchedule({
    start: "2026-01-03",
    end: "2026-01-03",
    people,
    assignments: existing,
    specialPeriods: [{ start: "2026-01-03", end: "2026-01-03" }],
  });
  const staff = assignments.filter((item) => item.date === "2026-01-03" && item.role === "staff");
  assert.equal(staff.length, 2);
  assert.equal(staff.filter((item) => item.personId === "r1").length, 1);
  assert.deepEqual(warnings, []);
});

test("validates special-duty gender and employment pairing", () => {
  const assignments = [{ id: "first", date: "2026-01-04", personId: "r1", role: "staff" }];
  const specialPeriods = [{ start: "2026-01-04", end: "2026-01-04" }];
  assert.match(validateAssignment({
    date: "2026-01-04",
    person: people.find((person) => person.id === "r2"),
    role: "staff",
    assignments,
    specialPeriods,
    people,
  }), /same gender/);
  assert.match(validateAssignment({
    date: "2026-01-04",
    person: { ...people.find((person) => person.id === "r1"), id: "r3" },
    role: "staff",
    assignments,
    specialPeriods,
    people: [...people, { ...people.find((person) => person.id === "r1"), id: "r3" }],
  }), /one regular employee and one specialist/);
});
