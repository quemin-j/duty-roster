import {
  generateSchedule,
  ROLE_LEADER,
  ROLE_STAFF,
  validateAssignment,
} from "./scheduler.js";
import { parseHistoryRecords } from "./history.js";
import { downloadWorkbook, readFirstWorksheet } from "./xlsx.js";

const STORAGE_KEY = "duty-roster-v1";
const PAGE_TITLES = {
  overview: "值班总览",
  schedule: "值班排期",
  members: "人员管理",
  requests: "请假与换班",
  analytics: "统计分析",
};
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function localDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function monthRange(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const lastDay = new Date(year, date.getMonth() + 1, 0).getDate();
  return [`${year}-${month}-01`, `${year}-${month}-${String(lastDay).padStart(2, "0")}`];
}

function initialState() {
  return {
    people: [], assignments: [], specialPeriods: [], holidays: [], requests: [], notifications: [],
    settings: { leaderWeekMode: "natural", holidaySplitThreshold: 7 },
  };
}

function loadState() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!stored || !Array.isArray(stored.people) || !Array.isArray(stored.assignments)) return initialState();
    const savedSettings = stored.settings && typeof stored.settings === "object" ? stored.settings : {};
    const savedThreshold = Number(savedSettings.holidaySplitThreshold);
    return {
      ...initialState(),
      ...stored,
      people: stored.people,
      assignments: stored.assignments,
      specialPeriods: Array.isArray(stored.specialPeriods) ? stored.specialPeriods : [],
      holidays: Array.isArray(stored.holidays) ? stored.holidays : [],
      settings: {
        ...initialState().settings,
        leaderWeekMode: ["natural", "rolling"].includes(savedSettings.leaderWeekMode)
          ? savedSettings.leaderWeekMode : "natural",
        leaderWeekAnchor: /^\d{4}-\d{2}-\d{2}$/.test(savedSettings.leaderWeekAnchor || "")
          ? savedSettings.leaderWeekAnchor : "",
        holidaySplitThreshold: Number.isInteger(savedThreshold) && savedThreshold >= 1 && savedThreshold <= 30
          ? savedThreshold : 7,
      },
      requests: Array.isArray(stored.requests) ? stored.requests : [],
      notifications: Array.isArray(stored.notifications) ? stored.notifications : [],
    };
  } catch (error) {
    console.error("Could not load saved duty-roster data.", error);
    return initialState();
  }
}

let state = loadState();

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    showToast("无法保存数据，请检查浏览器存储空间。", "error");
    console.error("Could not persist duty-roster data.", error);
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function showToast(message, type = "") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`.trim();
  toast.textContent = message;
  $("#toast-region").append(toast);
  window.setTimeout(() => toast.remove(), 3600);
}

function notify(message) {
  state.notifications.unshift({ id: makeId(), message, createdAt: new Date().toISOString(), read: false });
  state.notifications = state.notifications.slice(0, 60);
  persist();
}

function syncUpcomingDutyReminders() {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dates = new Set([localDate(), localDate(tomorrow)]);
  let changed = false;
  for (const assignment of state.assignments) {
    if (!dates.has(assignment.date)) continue;
    const key = `duty-${assignment.id}`;
    if (state.notifications.some((item) => item.key === key)) continue;
    const person = personById(assignment.personId);
    state.notifications.unshift({
      id: makeId(),
      key,
      message: `值班提醒：${assignment.date} ${roleName(assignment.role)}，值班人员 ${person?.name || "成员已删除"}。`,
      createdAt: new Date().toISOString(),
      read: false,
    });
    changed = true;
  }
  if (changed) {
    state.notifications = state.notifications.slice(0, 60);
    persist();
  }
}

function personById(id) {
  return state.people.find((person) => person.id === id);
}

function roleName(role) {
  return role === ROLE_LEADER ? "带班领导" : "普通值班";
}

function employmentName(employment) {
  return employment === "specialist" ? "专干" : "在编";
}

function genderName(gender) {
  return gender === "female" ? "女" : gender === "male" ? "男" : "未填写";
}

function assignmentCounts() {
  const counts = Object.fromEntries(state.people.map((person) => [person.id, 0]));
  for (const assignment of state.assignments) counts[assignment.personId] = (counts[assignment.personId] || 0) + 1;
  return counts;
}

function isSpecialDate(date) {
  return state.specialPeriods.some((period) => period.start <= date && date <= period.end);
}

function dateLabel(date, options = { month: "numeric", day: "numeric", weekday: "short" }) {
  return new Intl.DateTimeFormat("zh-CN", options).format(new Date(`${date}T12:00:00`));
}

function navigate(page) {
  if (!PAGE_TITLES[page]) return;
  $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.page === page));
  $$(".page").forEach((item) => item.classList.toggle("active", item.id === `page-${page}`));
  $("#page-title").textContent = PAGE_TITLES[page];
  $("#breadcrumb").textContent = PAGE_TITLES[page].replace("值班", "");
  if (page === "schedule") renderSchedule();
  if (page === "members") renderMembers();
  if (page === "requests") renderRequests();
  if (page === "analytics") renderAnalytics();
}

function assignmentsOn(date) {
  return state.assignments.filter((assignment) => assignment.date === date)
    .sort((a, b) => a.role.localeCompare(b.role));
}

function assignmentChip(assignment) {
  const person = personById(assignment.personId);
  const completed = assignment.completed === true;
  const confirm = !completed && assignment.date <= localDate()
    ? `<button type="button" class="confirm-duty" data-confirm-assignment="${escapeHtml(assignment.id)}">确认已值班</button>`
    : `<small class="completion-status">${completed ? "已完成" : "待值班"}</small>`;
  return `<span class="assignment-chip ${assignment.role}"><i class="person-dot ${assignment.role === ROLE_STAFF ? "staff" : ""}"></i><b>${roleName(assignment.role)}</b>${escapeHtml(person?.name || "成员已删除")}${confirm}<button type="button" title="删除安排" data-delete-assignment="${escapeHtml(assignment.id)}">×</button></span>`;
}

function renderOverview() {
  const [monthStart, monthEnd] = monthRange();
  const active = state.people.filter((person) => person.active !== false);
  const monthlyCount = state.assignments.filter(
    (assignment) => monthStart <= assignment.date && assignment.date <= monthEnd,
  ).length;
  const counts = assignmentCounts();
  const loads = active.map((person) => counts[person.id] || 0);
  $("#metric-shifts").textContent = monthlyCount;
  $("#metric-members").textContent = active.length;
  $("#metric-requests").textContent = state.requests.filter((request) => request.status === "pending").length;
  $("#metric-fairness").textContent = loads.length ? Math.max(...loads) - Math.min(...loads) : "—";

  const futureDates = [...new Set(state.assignments.map((item) => item.date))]
    .filter((date) => date >= localDate())
    .sort()
    .slice(0, 5);
  const upcoming = $("#upcoming-schedule");
  if (!futureDates.length) {
    upcoming.innerHTML = `<div class="empty-inline">暂无近期排班 · <button class="text-button" data-go="schedule">立即安排</button></div>`;
  } else {
    upcoming.innerHTML = `<div class="upcoming-list">${futureDates.map((date) => {
      const assignments = assignmentsOn(date);
      return `<div class="upcoming-row"><div class="date-pill"><b>${date.slice(8)}</b><small>${dateLabel(date, { month: "short" })} · ${dateLabel(date, { weekday: "short" })}</small></div><div class="upcoming-names">${assignments.map((item) => {
        const person = personById(item.personId);
        return `<div class="person-line"><i class="person-dot ${item.role === ROLE_STAFF ? "staff" : ""}"></i>${roleName(item.role)} · ${escapeHtml(person?.name || "成员已删除")}</div>`;
      }).join("")}</div>${isSpecialDate(date) ? '<span class="special-tag">二级戒备</span>' : ""}</div>`;
    }).join("")}</div>`;
  }
  $("#overview-notice").textContent = active.length
    ? `当前启用 ${active.length} 名成员。中高层人员承担带班领导，一般职务人员承担普通值班；二级戒备要求同性搭配 1 名在编人员与 1 名专干。`
    : "先导入或添加成员，再生成排班。中高层人员承担带班领导，一般职务人员承担普通值班。";
  $("#notification-dot").style.display = state.notifications.some((item) => !item.read) ? "block" : "none";
}

function renderSchedule() {
  const start = $("#schedule-start").value;
  const end = $("#schedule-end").value;
  const dates = [];
  if (start && end && start <= end) {
    const cursor = new Date(`${start}T12:00:00`);
    const last = new Date(`${end}T12:00:00`);
    while (cursor <= last) {
      dates.push(localDate(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
  } else {
    dates.push(...new Set(state.assignments.map((item) => item.date).sort()));
  }
  $("#schedule-count").textContent = `${dates.length} 天 · ${state.assignments.length} 个已安排岗位`;
  const list = $("#schedule-list");
  if (!dates.length) {
    list.innerHTML = '<div class="panel empty-inline">选择日期范围自动排班，或先手动添加安排。</div>';
    return;
  }
  list.innerHTML = dates.map((date) => {
    const assignments = assignmentsOn(date);
    const isSpecial = isSpecialDate(date);
    const isHoliday = state.holidays.some((period) => period.start <= date && date <= period.end);
    const expectedStaff = isSpecial ? 2 : 1;
    const leaderMissing = !assignments.some((item) => item.role === ROLE_LEADER);
    const staffMissing = Math.max(0, expectedStaff - assignments.filter((item) => item.role === ROLE_STAFF).length);
    const missingLabels = [
      ...(leaderMissing ? ["带班领导"] : []),
      ...Array.from({ length: staffMissing }, () => "普通值班"),
    ];
    const dayKind = isHoliday ? "节假日" : [0, 6].includes(new Date(`${date}T12:00:00`).getDay()) ? "周末" : "工作日";
    return `<article class="day-card"><div class="day-date"><span class="day-number">${date.slice(8)}</span><span><strong>${dateLabel(date, { month: "numeric", day: "numeric" })}</strong><small>${dateLabel(date, { weekday: "long" })} · ${dayKind}</small></span></div><div class="day-assignments">${assignments.map(assignmentChip).join("")}${missingLabels.map((label) => `<span class="empty-slot">待补：${label}</span>`).join("")}${isSpecial ? '<span class="special-tag">二级戒备</span>' : ""}</div><div class="day-actions"><button class="icon-mini" type="button" data-manual-date="${date}" title="手动添加">＋</button></div></article>`;
  }).join("");
}

function renderMembers() {
  const search = $("#member-search").value.trim().toLocaleLowerCase();
  const counts = assignmentCounts();
  const people = [...state.people].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const visible = people.filter((person) => `${person.name} ${person.department || ""}`.toLocaleLowerCase().includes(search));
  $("#member-count").textContent = state.people.length;
  $("#leader-count").textContent = state.people.filter((person) => person.role === ROLE_LEADER && person.active !== false).length;
  $("#staff-count").textContent = state.people.filter((person) => person.role === ROLE_STAFF && person.active !== false).length;
  $("#member-empty").hidden = state.people.length > 0;
  $("#member-table").innerHTML = visible.map((person) => `
    <tr>
      <td><div class="member-cell"><span class="member-avatar">${escapeHtml(person.name.slice(0, 1))}</span><span><b>${escapeHtml(person.name)}</b><small>${escapeHtml(person.department || "未填写部门")}</small></span></div></td>
      <td><span class="badge ${person.role === ROLE_LEADER ? "badge-leader" : "badge-staff"}">${roleName(person.role)}</span></td>
      <td><span class="badge ${person.employment === "specialist" ? "badge-specialist" : "badge-regular"}">${employmentName(person.employment)}</span></td>
      <td>${genderName(person.gender)}</td><td>${escapeHtml(person.department || "—")}</td><td>${counts[person.id] || 0}</td>
      <td><span class="status ${person.active === false ? "inactive" : ""}">${person.active === false ? "停用" : "启用"}</span></td>
      <td><div class="row-actions"><button type="button" data-edit-member="${escapeHtml(person.id)}">编辑</button><button type="button" data-remove-member="${escapeHtml(person.id)}">删除</button></div></td>
    </tr>`).join("");
  if (!state.people.length) $("#member-table").innerHTML = "";
  else if (!visible.length) $("#member-table").innerHTML = '<tr><td colspan="8" class="empty-inline">没有匹配的成员</td></tr>';
}

function renderRequests(filter = $(".filter-tab.active")?.dataset.requestFilter || "all") {
  const requests = [...state.requests].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((request) => filter === "all" || (filter === "pending" ? request.status === "pending" : request.status !== "pending"));
  if (!requests.length) {
    $("#request-list").innerHTML = '<div class="empty-inline">暂无申请记录</div>';
    return;
  }
  $("#request-list").innerHTML = `<div class="request-list">${requests.map((request) => {
    const person = personById(request.personId);
    const target = personById(request.targetPersonId);
    const isLeave = request.type === "leave";
    const statusName = { pending: "待审批", approved: "已通过", rejected: "已拒绝" }[request.status];
    return `<div class="request-row"><span class="request-type-icon">${isLeave ? "↗" : "⇄"}</span><span class="request-row-main"><b>${isLeave ? "请假申请" : "换班申请"} · ${escapeHtml(person?.name || "成员已删除")}</b><small>${isLeave ? dateLabel(request.date) : `${dateLabel(request.date)} · 与 ${escapeHtml(target?.name || "成员已删除")} 互换`}${request.note ? ` · ${escapeHtml(request.note)}` : ""}</small></span><span class="request-status ${request.status}">${statusName}</span><span class="request-row-actions"><button class="approve" type="button" data-approve-request="${escapeHtml(request.id)}" ${request.status !== "pending" ? "disabled" : ""}>通过</button><button class="reject" type="button" data-reject-request="${escapeHtml(request.id)}" ${request.status !== "pending" ? "disabled" : ""}>拒绝</button></span></div>`;
  }).join("")}</div>`;
}

function renderAnalytics() {
  const counts = assignmentCounts();
  const active = state.people.filter((person) => person.active !== false);
  const values = active.map((person) => counts[person.id] || 0);
  $("#analytics-total").textContent = state.assignments.length;
  $("#analytics-night").textContent = state.assignments.filter((item) => item.night).length;
  $("#analytics-difference").textContent = values.length ? Math.max(...values) - Math.min(...values) : 0;
  $("#analytics-active").textContent = active.length;
  const ranking = [...active].sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0) || a.name.localeCompare(b.name, "zh-CN"));
  const max = Math.max(1, ...ranking.map((person) => counts[person.id] || 0));
  $("#workload-chart").innerHTML = ranking.length ? `<div class="workload-list">${ranking.map((person, index) => `
    <div class="workload-row"><span class="workload-person"><i class="rank-number ${index === 0 && max > 0 ? "top" : ""}">${index + 1}</i><b>${escapeHtml(person.name)}</b></span><span class="workload-track"><i class="workload-fill" style="display:block;width:${Math.max(3, ((counts[person.id] || 0) / max) * 100)}%"></i></span><span class="workload-number">${counts[person.id] || 0} 次</span></div>`).join("")}</div>` : '<div class="empty-inline">添加成员并安排值班后，这里会显示工作量排行。</div>';
}

function renderAll() {
  syncUpcomingDutyReminders();
  renderOverview();
  renderMembers();
  renderRequests();
  renderAnalytics();
  if ($("#page-schedule").classList.contains("active")) renderSchedule();
}

function openDialog(id) {
  const dialog = $(`#${id}`);
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(dialog) {
  if (dialog?.open) dialog.close();
}

function fillPersonOptions(select, { role, excludeId, includeInactive = false } = {}) {
  const candidates = state.people.filter((person) =>
    (includeInactive || person.active !== false)
    && (!role || person.role === role)
    && person.id !== excludeId,
  );
  select.innerHTML = candidates.map((person) =>
    `<option value="${escapeHtml(person.id)}">${escapeHtml(person.name)} · ${roleName(person.role)} · ${employmentName(person.employment)}</option>`
  ).join("");
  if (!candidates.length) select.innerHTML = '<option value="">暂无符合条件的成员</option>';
}

function openMemberEditor(person) {
  $("#member-form").reset();
  $("#member-id").value = person?.id || "";
  $("#member-dialog-title").textContent = person ? "编辑成员" : "添加成员";
  $("#member-name").value = person?.name || "";
  $("#member-department").value = person?.department || "";
  $("#member-role").value = person?.role || ROLE_STAFF;
  $("#member-employment").value = person?.employment || "regular";
  $("#member-gender").value = person?.gender || "";
  $("#member-active").value = String(person?.active !== false);
  openDialog("member-dialog");
}

function addNotificationAndRefresh(message) {
  notify(message);
  renderAll();
}

function assignmentRowsForExport() {
  const peopleById = new Map(state.people.map((person) => [person.id, person]));
  return [
    ["日期", "星期", "岗位", "姓名", "部门", "职务类型", "性别", "夜班"],
    ...[...state.assignments].sort((a, b) => a.date.localeCompare(b.date) || a.role.localeCompare(b.role))
      .map((assignment) => {
        const person = peopleById.get(assignment.personId);
        return [assignment.date, dateLabel(assignment.date, { weekday: "long" }), roleName(assignment.role),
          person?.name || "成员已删除", person?.department || "", employmentName(person?.employment),
          genderName(person?.gender), assignment.night ? "是" : "否"];
      }),
  ];
}

function analyticsRowsForExport() {
  const counts = assignmentCounts();
  return [
    ["排名", "姓名", "岗位资格", "职务类型", "累计排班", "夜班人次"],
    ...[...state.people].sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))
      .map((person, index) => [
        index + 1, person.name, roleName(person.role), employmentName(person.employment),
        counts[person.id] || 0,
        state.assignments.filter((item) => item.personId === person.id && item.night).length,
      ]),
  ];
}

function exportSchedule() {
  downloadWorkbook([["值班表", assignmentRowsForExport()]], `值班表-${localDate()}.xlsx`);
}

function normalizeHeader(value) {
  return String(value || "").trim().replace(/[\s_\-（）()【】]/g, "").toLowerCase();
}

function lookup(row, headers, names) {
  for (const name of names) {
    const index = headers.findIndex((header) => header === normalizeHeader(name));
    if (index >= 0) return String(row[index] ?? "").trim();
  }
  return "";
}

function inferMember(row, headers) {
  const name = lookup(row, headers, ["姓名", "成员姓名", "名字"]);
  if (!name) return null;
  const roleText = lookup(row, headers, ["职务", "岗位", "岗位类型", "职务级别", "岗位资格"]);
  const employmentText = lookup(row, headers, ["编制", "编制类型", "人员类型", "用工类型"]);
  const genderText = lookup(row, headers, ["性别"]);
  const activeText = lookup(row, headers, ["状态", "是否启用"]);
  const role = /领导|中高层|负责人|带班/.test(roleText) ? ROLE_LEADER : ROLE_STAFF;
  const employment = /专干|聘用|临聘|合同/.test(employmentText) ? "specialist" : "regular";
  const gender = /女/.test(genderText) ? "female" : /男/.test(genderText) ? "male" : "";
  return {
    id: makeId(),
    name,
    department: lookup(row, headers, ["部门", "单位", "科室"]),
    role,
    employment,
    gender,
    active: !/停用|否|禁用/.test(activeText),
  };
}

function importMembers(rows) {
  if (rows.length < 2) throw new Error("表格中没有可导入的成员数据。");
  const headers = rows[0].map(normalizeHeader);
  if (!headers.some((header) => ["姓名", "成员姓名", "名字"].includes(header))) {
    throw new Error("未找到“姓名”列，请使用系统提供的 Excel 模板。");
  }
  const existing = new Set(state.people.map((person) => person.name.trim().toLocaleLowerCase()));
  let added = 0;
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const person = inferMember(row, headers);
    if (!person || existing.has(person.name.toLocaleLowerCase())) {
      skipped += 1;
      continue;
    }
    if (!person.gender) {
      skipped += 1;
      continue;
    }
    state.people.push(person);
    existing.add(person.name.toLocaleLowerCase());
    added += 1;
  }
  if (!added) throw new Error("没有导入新成员。请检查姓名、性别和重复数据。");
  persist();
  renderAll();
  showToast(`导入完成：新增 ${added} 人${skipped ? `，跳过 ${skipped} 行` : ""}。`);
}

function openRequest(type) {
  $("#request-form").reset();
  $("#request-type").value = type;
  $("#request-dialog-title").textContent = type === "leave" ? "登记请假申请" : "登记换班申请";
  $("#request-date-label").innerHTML = `${type === "leave" ? "请假日期" : "换班日期"}<input type="date" id="request-date" required>`;
  $("#request-date").value = localDate();
  $("#swap-target-wrap").hidden = type === "leave";
  fillPersonOptions($("#request-person"));
  if (type === "swap") fillPersonOptions($("#swap-target"));
  openDialog("request-dialog");
}

function getAssignmentError(date, person, role, assignments, excludedId) {
  const withoutExcluded = excludedId
    ? assignments.filter((assignment) => assignment.id !== excludedId)
    : assignments;
  return validateAssignment({
    date,
    person,
    role,
    assignments: withoutExcluded,
    specialPeriods: state.specialPeriods,
    people: state.people,
  });
}

function updateRequestStatus(request, status, note = "") {
  request.status = status;
  request.reviewedAt = new Date().toISOString();
  request.reviewNote = note;
}

function approveRequest(id) {
  const request = state.requests.find((item) => item.id === id);
  if (!request || request.status !== "pending") return;
  if (request.type === "leave") {
    const removed = state.assignments.filter(
      (assignment) => assignment.personId === request.personId && assignment.date === request.date,
    );
    state.assignments = state.assignments.filter((assignment) => !removed.includes(assignment));
    updateRequestStatus(request, "approved", removed.length ? `释放 ${removed.length} 个值班岗位` : "该日期没有冲突排班");
    addNotificationAndRefresh(`请假申请已通过：${personById(request.personId)?.name || "成员"}，${request.date}。`);
    showToast(removed.length ? "请假已通过，相关值班岗位已释放，可重新补排。" : "请假已通过，该日期没有冲突排班。");
    return;
  }
  const assignment = state.assignments.find(
    (item) => item.personId === request.personId && item.date === request.date,
  );
  const target = personById(request.targetPersonId);
  if (!assignment || !target) {
    showToast("换班无法通过：原排班或换班对象已不存在。", "error");
    return;
  }
  const error = getAssignmentError(request.date, target, assignment.role, state.assignments, assignment.id);
  if (error) {
    showToast(`换班无法通过：${error}`, "error");
    return;
  }
  assignment.personId = target.id;
  assignment.id = `${assignment.date}-${assignment.role}-${target.id}`;
  updateRequestStatus(request, "approved");
  addNotificationAndRefresh(`换班申请已通过：${personById(request.personId)?.name || "成员"} → ${target.name}，${request.date}。`);
  showToast("换班已通过，排班人员已更新。");
}

function rejectRequest(id) {
  const request = state.requests.find((item) => item.id === id);
  if (!request || request.status !== "pending") return;
  updateRequestStatus(request, "rejected");
  addNotificationAndRefresh(`${request.type === "leave" ? "请假" : "换班"}申请已拒绝：${personById(request.personId)?.name || "成员"}。`);
  showToast("申请已拒绝。");
}

function openManual(date = localDate()) {
  $("#manual-form").reset();
  $("#manual-date").value = date;
  const role = $("#manual-role").value;
  fillPersonOptions($("#manual-person"), { role });
  openDialog("manual-dialog");
}

function setScheduleDateRange(start, end) {
  $("#schedule-start").value = start;
  $("#schedule-end").value = end;
}

function renderSpecialPeriods() {
  const list = $("#special-periods");
  list.innerHTML = state.specialPeriods.length ? state.specialPeriods.map((period) =>
    `<div class="period-item"><b>${escapeHtml(period.label || "二级戒备")}</b><span>${period.start} 至 ${period.end}</span><button type="button" title="删除戒备时期" data-remove-period="${escapeHtml(period.id)}">×</button></div>`
  ).join("") : '<div class="empty-inline">尚未设置特殊戒备时期</div>';
}

function renderHolidays() {
  const list = $("#holiday-periods");
  list.innerHTML = state.holidays.length ? state.holidays.map((period) =>
    `<div class="period-item"><b>${escapeHtml(period.label || "节假日")}</b><span>${period.start} 至 ${period.end}</span><button type="button" title="删除节假日" data-remove-holiday="${escapeHtml(period.id)}">×</button></div>`
  ).join("") : '<div class="empty-inline">尚未设置节假日</div>';
}

function autoConfirmPastDuties() {
  const today = localDate();
  let changed = false;
  for (const assignment of state.assignments) {
    if (assignment.date < today && assignment.completed !== true) {
      assignment.completed = true;
      assignment.completedAt = new Date().toISOString();
      changed = true;
    }
  }
  if (changed) {
    persist();
    if ($("#page-schedule").classList.contains("active")) renderSchedule();
  }
}

function importHistory(text) {
  const imported = parseHistoryRecords(text, state.people);
  const existing = new Set(state.assignments.map(
    (assignment) => `${assignment.date}:${assignment.personId}:${assignment.role}`,
  ));
  const additions = imported.filter((assignment) => {
    const key = `${assignment.date}:${assignment.personId}:${assignment.role}`;
    if (existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  if (!additions.length) throw new Error("没有新增历史记录：所有记录都已存在。");
  state.assignments.push(...additions);
  persist();
  renderAll();
  showToast(`历史记录导入完成：新增 ${additions.length} 条${additions.length < imported.length ? `，跳过 ${imported.length - additions.length} 条重复记录` : ""}。`);
}

function bindEvents() {
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.page)));
  document.addEventListener("click", (event) => {
    const go = event.target.closest("[data-go]");
    if (go) navigate(go.dataset.go);
    const close = event.target.closest("[data-close]");
    if (close) closeDialog(close.closest("dialog"));
    const removeAssignment = event.target.closest("[data-delete-assignment]");
    if (removeAssignment) {
      const assignment = state.assignments.find((item) => item.id === removeAssignment.dataset.deleteAssignment);
      state.assignments = state.assignments.filter((item) => item.id !== removeAssignment.dataset.deleteAssignment);
      persist();
      renderAll();
      if (assignment) showToast(`${assignment.date} 的${roleName(assignment.role)}安排已删除；可使用自动补排重新安排。`);
    }
    const confirmAssignment = event.target.closest("[data-confirm-assignment]");
    if (confirmAssignment) {
      const assignment = state.assignments.find((item) => item.id === confirmAssignment.dataset.confirmAssignment);
      if (assignment && assignment.date <= localDate() && assignment.completed !== true) {
        assignment.completed = true;
        assignment.completedAt = new Date().toISOString();
        persist();
        renderAll();
        showToast(`${assignment.date} 的${roleName(assignment.role)}已确认完成。`);
      }
    }
    const manualDate = event.target.closest("[data-manual-date]");
    if (manualDate) openManual(manualDate.dataset.manualDate);
    const edit = event.target.closest("[data-edit-member]");
    if (edit) openMemberEditor(personById(edit.dataset.editMember));
    const remove = event.target.closest("[data-remove-member]");
    if (remove) {
      const person = personById(remove.dataset.removeMember);
      if (!person) return;
      if (state.assignments.some((assignment) => assignment.personId === person.id)) {
        showToast("该成员仍有排班记录，请先调整或删除其排班后再删除。", "error");
        return;
      }
      state.people = state.people.filter((item) => item.id !== person.id);
      persist();
      renderAll();
      showToast(`${person.name} 已删除。`);
    }
    const approve = event.target.closest("[data-approve-request]");
    if (approve) approveRequest(approve.dataset.approveRequest);
    const reject = event.target.closest("[data-reject-request]");
    if (reject) rejectRequest(reject.dataset.rejectRequest);
    const removePeriod = event.target.closest("[data-remove-period]");
    if (removePeriod) {
      state.specialPeriods = state.specialPeriods.filter((period) => period.id !== removePeriod.dataset.removePeriod);
      persist();
      renderSpecialPeriods();
      renderSchedule();
      renderOverview();
      showToast("二级戒备时期已删除，原排班未更改。");
    }
    const removeHoliday = event.target.closest("[data-remove-holiday]");
    if (removeHoliday) {
      state.holidays = state.holidays.filter((period) => period.id !== removeHoliday.dataset.removeHoliday);
      persist();
      renderHolidays();
      renderSchedule();
      renderOverview();
      showToast("节假日规则已删除，原排班未更改。");
    }
  });

  $("#today-label").textContent = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "long", day: "numeric", weekday: "long",
  }).format(new Date());
  $("#notification-button").addEventListener("click", () => {
    const unread = state.notifications.filter((item) => !item.read);
    if (!unread.length) {
      showToast("暂无新消息。");
      return;
    }
    state.notifications.forEach((item) => { item.read = true; });
    persist();
    renderOverview();
    showToast(unread[0].message);
  });

  $("#generate-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!state.people.length) {
      showToast("请先添加或导入成员，再进行自动排班。", "error");
      navigate("members");
      return;
    }
    try {
      const result = generateSchedule({
        start: $("#schedule-start").value,
        end: $("#schedule-end").value,
        people: state.people,
        assignments: state.assignments,
        specialPeriods: state.specialPeriods,
        holidays: state.holidays,
        leaderWeekMode: state.settings.leaderWeekMode,
        leaderWeekAnchor: state.settings.leaderWeekAnchor || $("#schedule-start").value,
        holidaySplitThreshold: Number(state.settings.holidaySplitThreshold),
      });
      if (state.settings.leaderWeekMode === "rolling" && !state.settings.leaderWeekAnchor) {
        state.settings.leaderWeekAnchor = $("#schedule-start").value;
      }
      const before = state.assignments.length;
      state.assignments = result.assignments;
      autoConfirmPastDuties();
      persist();
      renderAll();
      $("#schedule-warnings").hidden = result.warnings.length === 0;
      $("#schedule-warnings").innerHTML = result.warnings.map(escapeHtml).join("<br>");
      const added = state.assignments.length - before;
      const message = `自动排班完成，新增 ${added} 个岗位${result.warnings.length ? `，有 ${result.warnings.length} 项缺员提示` : ""}。`;
      notify(message);
      renderOverview();
      showToast(message, result.warnings.length ? "error" : "");
    } catch (error) {
      showToast(error.message, "error");
    }
  });
  $("#schedule-start").addEventListener("change", renderSchedule);
  $("#schedule-end").addEventListener("change", renderSchedule);
  $("#leader-week-mode").value = state.settings.leaderWeekMode;
  $("#holiday-split-threshold").value = state.settings.holidaySplitThreshold;
  $("#leader-week-mode").addEventListener("change", () => {
    state.settings.leaderWeekMode = $("#leader-week-mode").value;
    persist();
    showToast("带班领导轮换周期已保存。");
  });
  $("#holiday-split-threshold").addEventListener("change", () => {
    const threshold = Number($("#holiday-split-threshold").value);
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 30) {
      showToast("节假日拆分阈值须为 1 至 30 天。", "error");
      $("#holiday-split-threshold").value = state.settings.holidaySplitThreshold;
      return;
    }
    state.settings.holidaySplitThreshold = threshold;
    persist();
    showToast("节假日带班领导拆分阈值已保存。");
  });
  $("#open-holidays").addEventListener("click", () => {
    $("#holiday-form").reset();
    $("#holiday-start").value = $("#schedule-start").value || localDate();
    $("#holiday-end").value = $("#schedule-end").value || localDate();
    renderHolidays();
    openDialog("holiday-dialog");
  });
  $("#holiday-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const start = $("#holiday-start").value;
    const end = $("#holiday-end").value;
    if (start > end) {
      showToast("节假日结束日期不能早于开始日期。", "error");
      return;
    }
    if (state.holidays.some((period) => period.start <= end && start <= period.end)) {
      showToast("节假日期间不能重叠，请先调整已有日期范围。", "error");
      return;
    }
    state.holidays.push({
      id: makeId(), start, end, label: $("#holiday-label").value.trim() || "节假日",
    });
    persist();
    renderHolidays();
    renderSchedule();
    renderOverview();
    closeDialog($("#holiday-dialog"));
    showToast("节假日规则已保存，请运行自动补排。");
  });
  $("#open-special").addEventListener("click", () => {
    $("#special-form").reset();
    $("#special-start").value = $("#schedule-start").value || localDate();
    $("#special-end").value = $("#schedule-end").value || localDate();
    renderSpecialPeriods();
    openDialog("special-dialog");
  });
  $("#special-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const start = $("#special-start").value;
    const end = $("#special-end").value;
    if (start > end) {
      showToast("结束日期不能早于开始日期。", "error");
      return;
    }
    state.specialPeriods.push({ id: makeId(), start, end, label: $("#special-label").value.trim() || "二级戒备" });
    persist();
    renderSpecialPeriods();
    renderSchedule();
    renderOverview();
    closeDialog($("#special-dialog"));
    showToast("二级戒备规则已保存，请运行自动补排生成值班人员。");
  });
  $("#open-manual").addEventListener("click", () => openManual($("#schedule-start").value || localDate()));
  $("#manual-role").addEventListener("change", () => fillPersonOptions($("#manual-person"), { role: $("#manual-role").value }));
  $("#manual-date").addEventListener("change", () => fillPersonOptions($("#manual-person"), { role: $("#manual-role").value }));
  $("#manual-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const date = $("#manual-date").value;
    const person = personById($("#manual-person").value);
    const role = $("#manual-role").value;
    const error = getAssignmentError(date, person, role, state.assignments);
    if (error) {
      showToast(error, "error");
      return;
    }
    state.assignments.push({
      id: `${date}-${role}-${person.id}`,
      date,
      personId: person.id,
      role,
      night: $("#manual-night").checked,
    });
    persist();
    renderAll();
    closeDialog($("#manual-dialog"));
    showToast(`${date} 的${roleName(role)}已安排给 ${person.name}。`);
  });

  $("#open-member").addEventListener("click", () => openMemberEditor());
  $("#empty-add-member").addEventListener("click", () => openMemberEditor());
  $("#member-search").addEventListener("input", renderMembers);
  $("#member-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const id = $("#member-id").value;
    const name = $("#member-name").value.trim();
    const duplicate = state.people.some((person) => person.id !== id && person.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (duplicate) {
      showToast("成员姓名已存在，请检查重复资料。", "error");
      return;
    }
    const person = {
      id: id || makeId(),
      name,
      department: $("#member-department").value.trim(),
      role: $("#member-role").value,
      employment: $("#member-employment").value,
      gender: $("#member-gender").value,
      active: $("#member-active").value === "true",
    };
    const existing = state.people.findIndex((item) => item.id === person.id);
    if (existing >= 0) {
      const previous = state.people[existing];
      const hasAssignments = state.assignments.some((assignment) => assignment.personId === person.id);
      if (hasAssignments && (
        previous.role !== person.role
        || previous.employment !== person.employment
        || previous.gender !== person.gender
      )) {
        showToast("该成员仍有值班记录，不能修改影响排班资格的岗位、编制或性别。", "error");
        return;
      }
    }
    if (existing >= 0) state.people[existing] = person;
    else state.people.push(person);
    persist();
    renderAll();
    closeDialog($("#member-dialog"));
    showToast(existing >= 0 ? `${name} 的资料已更新。` : `已添加成员 ${name}。`);
  });
  $("#import-members").addEventListener("change", async (event) => {
    const [file] = event.target.files || [];
    if (!file) return;
    try {
      importMembers(await readFirstWorksheet(file));
    } catch (error) {
      showToast(error.message || "无法读取 Excel 文件。", "error");
    } finally {
      event.target.value = "";
    }
  });
  $("#import-history").addEventListener("change", async (event) => {
    const [file] = event.target.files || [];
    if (!file) return;
    try {
      importHistory(await file.text());
    } catch (error) {
      showToast(error.message || "无法读取历史值班记录。", "error");
    } finally {
      event.target.value = "";
    }
  });
  $("#download-template").addEventListener("click", () => {
    downloadWorkbook([["成员导入模板", [
      ["姓名", "部门", "职务", "编制类型", "性别", "状态"],
      ["张三", "综合办公室", "中高层职务", "在编工作人员", "男", "启用"],
      ["李四", "综合办公室", "一般职务", "专干", "女", "启用"],
    ]]], "成员导入模板.xlsx");
  });

  $("#open-leave").addEventListener("click", () => openRequest("leave"));
  $("#open-swap").addEventListener("click", () => openRequest("swap"));
  $("#request-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const type = $("#request-type").value;
    const personId = $("#request-person").value;
    const targetPersonId = type === "swap" ? $("#swap-target").value : "";
    if (!personById(personId) || (type === "swap" && (!targetPersonId || targetPersonId === personId))) {
      showToast("请选择有效的申请成员和换班对象。", "error");
      return;
    }
    state.requests.push({
      id: makeId(),
      type,
      personId,
      targetPersonId,
      date: $("#request-date").value,
      note: $("#request-note").value.trim(),
      status: "pending",
      createdAt: new Date().toISOString(),
    });
    addNotificationAndRefresh(`收到新的${type === "leave" ? "请假" : "换班"}申请：${personById(personId).name}。`);
    closeDialog($("#request-dialog"));
    showToast("申请已登记，等待管理员审批。");
  });
  $$(".filter-tab").forEach((button) => button.addEventListener("click", () => {
    $$(".filter-tab").forEach((tab) => tab.classList.toggle("active", tab === button));
    renderRequests(button.dataset.requestFilter);
  }));
  $("#export-schedule").addEventListener("click", exportSchedule);
  $("#export-quick").addEventListener("click", exportSchedule);
  $("#export-analytics").addEventListener("click", () => {
    downloadWorkbook([["工作量统计", analyticsRowsForExport()], ["值班明细", assignmentRowsForExport()]], `值班统计-${localDate()}.xlsx`);
  });
}

function boot() {
  const [start, end] = monthRange();
  setScheduleDateRange(start, end);
  bindEvents();
  autoConfirmPastDuties();
  renderAll();
  window.setInterval(autoConfirmPastDuties, 60_000);
}

boot();
