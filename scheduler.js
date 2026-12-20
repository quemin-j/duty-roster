export const ROLE_LEADER = "leader";
export const ROLE_STAFF = "staff";

export function dateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function enumerateDates(start, end) {
  const dates = [];
  const cursor = new Date(`${start}T12:00:00`);
  const last = new Date(`${end}T12:00:00`);
  while (cursor <= last) {
    dates.push(dateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

function isEligible(person, role) {
  return person.active !== false && person.role === role;
}

function countsByPerson(people, assignments) {
  const counts = Object.fromEntries(people.map((person) => [person.id, 0]));
  for (const assignment of assignments) {
    counts[assignment.personId] = (counts[assignment.personId] || 0) + 1;
  }
  return counts;
}

function sortedCandidates(candidates, counts, lastAssigned) {
  return [...candidates].sort((a, b) =>
    (counts[a.id] || 0) - (counts[b.id] || 0)
    || (lastAssigned[a.id] || "").localeCompare(lastAssigned[b.id] || "")
    || `${a.name}:${a.id}`.localeCompare(`${b.name}:${b.id}`)
  );
}

function makeAssignment(date, person, role) {
  return {
    id: `${date}-${role}-${person.id}`,
    date,
    personId: person.id,
    role,
    night: true,
  };
}

function assignOne(date, role, people, assignments, excludedIds) {
  const counts = countsByPerson(people, assignments);
  const lastAssigned = {};
  for (const assignment of assignments) {
    if (!lastAssigned[assignment.personId] || assignment.date > lastAssigned[assignment.personId]) {
      lastAssigned[assignment.personId] = assignment.date;
    }
  }
  const candidates = sortedCandidates(
    people.filter((person) => isEligible(person, role) && !excludedIds.has(person.id)),
    counts,
    lastAssigned,
  );
  const person = candidates[0];
  if (!person) return null;
  return makeAssignment(date, person, role);
}

function assignSpecialPair(date, people, assignments, existingStaff, excludedIds) {
  const regular = people.filter(
    (person) => isEligible(person, ROLE_STAFF)
      && person.employment === "regular"
      && !excludedIds.has(person.id),
  );
  const specialists = people.filter(
    (person) => isEligible(person, ROLE_STAFF)
      && person.employment === "specialist"
      && !excludedIds.has(person.id),
  );
  const counts = countsByPerson(people, assignments);
  let candidates = [];
  if (existingStaff.length === 0) {
    for (const employed of regular) {
      for (const specialist of specialists) {
        if (employed.gender !== specialist.gender) continue;
        const maxLoad = Math.max(counts[employed.id] || 0, counts[specialist.id] || 0);
        const totalLoad = (counts[employed.id] || 0) + (counts[specialist.id] || 0);
        candidates.push({ members: [employed, specialist], maxLoad, totalLoad });
      }
    }
  } else if (existingStaff.length === 1) {
    const assigned = people.find((person) => person.id === existingStaff[0].personId);
    if (!assigned || !["regular", "specialist"].includes(assigned.employment)) return [];
    const needsEmployment = assigned.employment === "regular" ? "specialist" : "regular";
    const eligible = needsEmployment === "regular" ? regular : specialists;
    candidates = eligible
      .filter((person) => person.gender === assigned.gender)
      .map((person) => ({
        members: [person],
        maxLoad: Math.max(counts[person.id] || 0, counts[assigned.id] || 0),
        totalLoad: (counts[person.id] || 0) + (counts[assigned.id] || 0),
      }));
  } else {
    return [];
  }
  candidates.sort((a, b) =>
    a.maxLoad - b.maxLoad
    || a.totalLoad - b.totalLoad
    || a.members.map((person) => person.name).join(":").localeCompare(
      b.members.map((person) => person.name).join(":"),
    )
  );
  const pair = candidates[0];
  if (!pair) return [];
  return pair.members.map((person) => makeAssignment(date, person, ROLE_STAFF));
}

export function generateSchedule({
  start,
  end,
  people,
  assignments,
  specialPeriods = [],
}) {
  if (!start || !end || start > end) {
    throw new Error("Please choose a valid date range.");
  }
  const result = [...assignments];
  const warnings = [];
  const dates = enumerateDates(start, end);

  for (const date of dates) {
    const dayAssignments = result.filter((assignment) => assignment.date === date);
    const assignedIds = new Set(dayAssignments.map((assignment) => assignment.personId));
    const isSpecial = specialPeriods.some((period) => period.start <= date && date <= period.end);

    if (!dayAssignments.some((assignment) => assignment.role === ROLE_LEADER)) {
      const leader = assignOne(date, ROLE_LEADER, people, result, assignedIds);
      if (leader) {
        result.push(leader);
        assignedIds.add(leader.personId);
      } else {
        warnings.push(`${date}: no eligible leader available.`);
      }
    }

    if (isSpecial) {
      const currentStaff = result.filter(
        (assignment) => assignment.date === date && assignment.role === ROLE_STAFF,
      );
      if (currentStaff.length < 2) {
        const additions = assignSpecialPair(date, people, result, currentStaff, assignedIds);
        if (additions.length === 2 - currentStaff.length) {
          result.push(...additions);
        } else {
          warnings.push(`${date}: not enough same-gender regular and specialist staff for special duty.`);
        }
      }
    } else if (!dayAssignments.some((assignment) => assignment.role === ROLE_STAFF)) {
      const staff = assignOne(date, ROLE_STAFF, people, result, assignedIds);
      if (staff) {
        result.push(staff);
      } else {
        warnings.push(`${date}: no eligible staff available.`);
      }
    }
  }
  return { assignments: result, warnings };
}

export function validateAssignment({ date, person, role, assignments, specialPeriods, people }) {
  if (!person || !isEligible(person, role)) {
    return "This member is not eligible for the selected role.";
  }
  if (assignments.some((assignment) => assignment.date === date && assignment.personId === person.id)) {
    return "A member cannot hold two assignments on the same day.";
  }
  if (role === ROLE_STAFF && specialPeriods.some((period) => period.start <= date && date <= period.end)) {
    const sameDayStaff = assignments.filter(
      (assignment) => assignment.date === date && assignment.role === ROLE_STAFF,
    );
    if (sameDayStaff.length >= 2) return "Special duty already has two staff members.";
    const other = sameDayStaff[0];
    if (other) {
      const otherPerson = people.find((member) => member.id === other.personId);
      if (!otherPerson || otherPerson.gender !== person.gender) {
        return "Special-duty staff members must be the same gender.";
      }
      if (otherPerson.employment === person.employment) {
        return "Special duty requires one regular employee and one specialist.";
      }
    }
  }
  return null;
}
