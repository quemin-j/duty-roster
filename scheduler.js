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

function daysBetween(date, earlierDate) {
  const [year, month, day] = date.split("-").map(Number);
  const [earlierYear, earlierMonth, earlierDay] = earlierDate.split("-").map(Number);
  return (Date.UTC(year, month - 1, day) - Date.UTC(earlierYear, earlierMonth - 1, earlierDay)) / 86400000;
}

function isEligible(person, role) {
  return person.active !== false && person.role === role;
}

export function dateCategory(date, holidays = []) {
  if (holidays.some((period) => period.start <= date && date <= period.end)) return "holiday";
  const weekday = new Date(`${date}T12:00:00`).getDay();
  return weekday === 0 || weekday === 6 ? "weekend" : "workday";
}

function countsByPerson(people, assignments, role, category, holidays) {
  const counts = Object.fromEntries(people.map((person) => [person.id, 0]));
  for (const assignment of assignments) {
    if (assignment.role !== role || dateCategory(assignment.date, holidays) !== category) continue;
    counts[assignment.personId] = (counts[assignment.personId] || 0) + 1;
  }
  return counts;
}

function sortedCandidates(candidates, counts, lastAssigned, rotation = false) {
  return [...candidates].sort((a, b) =>
    (rotation
      ? (lastAssigned[a.id] || "").localeCompare(lastAssigned[b.id] || "")
        || (counts[a.id] || 0) - (counts[b.id] || 0)
      : (counts[a.id] || 0) - (counts[b.id] || 0)
        || (lastAssigned[a.id] || "").localeCompare(lastAssigned[b.id] || ""))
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

function assignOne(date, role, people, assignments, excludedIds, category, holidays, rotation = false) {
  const counts = countsByPerson(people, assignments, role, category, holidays);
  const lastAssigned = {};
  for (const assignment of assignments) {
    if (assignment.date >= date
      || assignment.role !== role
      || dateCategory(assignment.date, holidays) !== category) continue;
    if (!lastAssigned[assignment.personId] || assignment.date > lastAssigned[assignment.personId]) {
      lastAssigned[assignment.personId] = assignment.date;
    }
  }
  const candidates = sortedCandidates(
    people.filter((person) => isEligible(person, role) && !excludedIds.has(person.id)),
    counts,
    lastAssigned,
    rotation,
  );
  const person = candidates[0];
  if (!person) return null;
  return makeAssignment(date, person, role);
}

function assignSpecialPair(date, people, assignments, existingStaff, excludedIds, category, holidays) {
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
  const counts = countsByPerson(people, assignments, ROLE_STAFF, category, holidays);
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
  holidays = [],
  leaderWeekMode = "natural",
  leaderWeekAnchor = start,
  holidaySplitThreshold = 7,
}) {
  if (!start || !end || start > end) {
    throw new Error("Please choose a valid date range.");
  }
  if (!["natural", "rolling"].includes(leaderWeekMode)) {
    throw new Error("Please choose a valid leader rotation mode.");
  }
  if (!Number.isInteger(holidaySplitThreshold) || holidaySplitThreshold < 1 || holidaySplitThreshold > 30) {
    throw new Error("Holiday split threshold must be between 1 and 30 days.");
  }
  const result = [...assignments];
  const warnings = [];
  const dates = enumerateDates(start, end);
  const holidayLengths = new Map(holidays.map((period) => [
    `${period.start}:${period.end}`,
    enumerateDates(period.start, period.end).length,
  ]));
  const holidayForDate = (date) => holidays.find((period) => period.start <= date && date <= period.end);
  const leaderPeriodForDate = (date) => {
    const holiday = holidayForDate(date);
    if (holiday) {
      const length = holidayLengths.get(`${holiday.start}:${holiday.end}`);
      if (length <= holidaySplitThreshold) return `holiday:${holiday.start}:${holiday.end}`;
      const offset = daysBetween(date, holiday.start);
      return `holiday:${holiday.start}:${holiday.end}:${Math.floor(offset / holidaySplitThreshold)}`;
    }
    if (leaderWeekMode === "rolling") {
      const offset = daysBetween(date, leaderWeekAnchor);
      return `rolling:${leaderWeekAnchor}:${Math.floor(offset / 7)}`;
    }
    const weekday = new Date(`${date}T12:00:00`).getDay();
    const monday = new Date(`${date}T12:00:00`);
    monday.setDate(monday.getDate() - ((weekday + 6) % 7));
    return `natural:${dateKey(monday)}`;
  };
  const previousDate = (date) => {
    const prior = new Date(`${date}T12:00:00`);
    prior.setDate(prior.getDate() - 1);
    return dateKey(prior);
  };

  for (const date of dates) {
    const dayAssignments = result.filter((assignment) => assignment.date === date);
    const assignedIds = new Set(dayAssignments.map((assignment) => assignment.personId));
    const isSpecial = specialPeriods.some((period) => period.start <= date && date <= period.end);
    const category = dateCategory(date, holidays);
    const leaderCategory = category === "holiday" ? "holiday" : "workday";
    const staffExcludedIds = new Set(assignedIds);
    for (const assignment of result) {
      if (assignment.date === previousDate(date)) staffExcludedIds.add(assignment.personId);
    }

    const leaderPeriodKey = leaderPeriodForDate(date);
    const currentLeader = dayAssignments.find((assignment) => assignment.role === ROLE_LEADER);
    const leaderForPeriod = currentLeader
      || result.find((assignment) => assignment.role === ROLE_LEADER
        && (assignment.leaderPeriodKey === leaderPeriodKey
          || (!assignment.leaderPeriodKey
            && leaderPeriodForDate(assignment.date) === leaderPeriodKey)));
    if (!currentLeader) {
      const periodPerson = leaderForPeriod
        && people.find((person) => person.id === leaderForPeriod.personId);
      const leader = leaderForPeriod
        && periodPerson
        && isEligible(periodPerson, ROLE_LEADER)
        ? { ...makeAssignment(date, periodPerson, ROLE_LEADER),
          leaderPeriodKey }
        : assignOne(
          date, ROLE_LEADER, people, result, assignedIds, leaderCategory, holidays, true,
        );
      if (leader) {
        leader.leaderPeriodKey = leaderPeriodKey;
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
        const additions = assignSpecialPair(
          date, people, result, currentStaff, staffExcludedIds, category, holidays,
        );
        if (additions.length === 2 - currentStaff.length) {
          result.push(...additions);
        } else {
          warnings.push(`${date}: not enough same-gender regular and specialist staff for special duty.`);
        }
      }
    } else if (!dayAssignments.some((assignment) => assignment.role === ROLE_STAFF)) {
      const staff = assignOne(
        date, ROLE_STAFF, people, result, staffExcludedIds, category, holidays,
      );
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
