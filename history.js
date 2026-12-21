function normalizeHeader(value) {
  return String(value || "").trim().replace(/^\uFEFF/, "").replace(/[\s_\-（）()【】]/g, "").toLowerCase();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      quoted = true;
    } else if (character === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error("CSV 文件包含未闭合的引号。");
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function lookup(record, names) {
  const keys = new Map(Object.keys(record).map((key) => [normalizeHeader(key), key]));
  for (const name of names) {
    const key = keys.get(normalizeHeader(name));
    if (key !== undefined && String(record[key] ?? "").trim()) return String(record[key]).trim();
  }
  return "";
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return !Number.isNaN(date.getTime())
    && `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` === value;
}

export function parseHistoryRecords(text, people) {
  text = text.replace(/^\uFEFF/, "");
  let records;
  if (/^\s*[\[{]/.test(text)) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`JSON 解析失败：${error.message}`);
    }
    records = Array.isArray(parsed) ? parsed : parsed?.assignments;
    if (!Array.isArray(records)) throw new Error("JSON 须为记录数组，或包含 assignments 数组。");
  } else {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error("CSV 中没有可导入的历史值班记录。");
    const headers = rows[0].map(normalizeHeader);
    records = rows.slice(1).map((row) => Object.fromEntries(
      headers.map((header, index) => [header, row[index] || ""]),
    ));
  }
  if (!records.length) throw new Error("没有可导入的历史值班记录。");

  const peopleById = new Map(people.map((person) => [person.id, person]));
  const peopleByName = new Map(people.map((person) => [person.name.trim().toLocaleLowerCase(), person]));
  return records.map((record, index) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error(`第 ${index + 1} 条记录格式无效。`);
    }
    const date = lookup(record, ["date", "日期", "值班日期"]);
    if (!validDate(date)) throw new Error(`第 ${index + 1} 条记录日期无效：请使用 YYYY-MM-DD。`);
    const personId = lookup(record, ["personId", "人员ID", "成员ID", "id"]);
    const name = lookup(record, ["name", "personName", "姓名", "值班人员"]);
    const person = (personId && peopleById.get(personId))
      || (name && peopleByName.get(name.toLocaleLowerCase()));
    if (!person) {
      throw new Error(`第 ${index + 1} 条记录找不到对应成员：${name || personId || "未提供姓名或人员ID"}。`);
    }
    const roleText = lookup(record, ["role", "岗位", "岗位类型"]);
    const role = /^(leader|带班领导|领导)$/.test(roleText) ? "leader"
      : /^(staff|普通值班|普通值班人员|一般值班)$/.test(roleText) ? "staff"
        : roleText ? "" : person.role;
    if (!role || role !== person.role) {
      throw new Error(`第 ${index + 1} 条记录的岗位与成员资格不匹配。`);
    }
    return {
      id: `${date}-${role}-${person.id}`,
      date,
      personId: person.id,
      role,
      night: /^(true|yes|是|1)$/i.test(lookup(record, ["night", "夜班", "计入夜班"])),
      completed: true,
      completedAt: new Date().toISOString(),
      source: "history",
    };
  });
}
