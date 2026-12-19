/**
 * mir-todo 的纯函数层：数据归一化 / 分区 / 排序 / 逾期判定 / 每日摘要文案与调度。
 * 没有任何 IO 与定时器，全部可单测。
 */

export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_DIGEST_TIME = '09:00';

export const DEFAULT_SETTINGS = {
  digestEnabled: true,
  digestTime: DEFAULT_DIGEST_TIME
};

/** 每日摘要正文里最多列出多少条待办（今日到期 + 逾期合计）。 */
export const DIGEST_MAX_ITEMS = 8;

/** 摘要去重键保留天数（超过就自动清理，防止 reminded 无限增长）。 */
export const REMINDED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TEXT_MAX = 500;
const TAGS_MAX = 16;

// ---------------------------------------------------------------- date utils

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 本地 YYYY-MM-DD。 */
export function dayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 本地 HH:MM。 */
export function timeText(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 本地 YYYY-MM-DD HH:MM。 */
export function dateTimeText(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${dayKey(d)} ${timeText(d)}`;
}

/** 合法的本地日期串（YYYY-MM-DD 且真实存在，如 2026-02-31 不合法）。 */
export function isDueDateString(value) {
  const m = DATE_RE.exec(String(value ?? '').trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const probe = new Date(y, mo - 1, d);
  return probe.getFullYear() === y && probe.getMonth() === mo - 1 && probe.getDate() === d;
}

function addDays(dayString, days) {
  const [y, m, d] = dayString.split('-').map((v) => Number(v));
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return dayKey(dt);
}

/**
 * 归一化到期日：接受 null/undefined/''（无到期日）、`today`/`tomorrow`/`明天`/`今天`、
 * 以及 `YYYY-MM-DD`。其它一律抛错，避免静默写进脏数据。
 * @returns {string|null}
 */
export function normalizeDueDate(value, now = Date.now()) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const today = dayKey(now);
  const lower = raw.toLowerCase();
  if (raw === '今天' || lower === 'today') return today;
  if (raw === '明天' || lower === 'tomorrow') return addDays(today, 1);
  if (raw === '昨天' || lower === 'yesterday') return addDays(today, -1);
  if (isDueDateString(raw)) return raw;
  throw new Error(`dueDate 不合法：${raw}（应为 YYYY-MM-DD / today / tomorrow）`);
}

/** 两个本地日期串之间相差的天数（b - a）。 */
export function daysBetween(a, b) {
  const toUtc = (s) => {
    const [y, m, d] = String(s).split('-').map((v) => Number(v));
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
}

/** 本地 HH:MM 归一化。 */
export function normalizeDigestTime(value, fallback = DEFAULT_DIGEST_TIME) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return fallback;
  return `${pad2(h)}:${pad2(mi)}`;
}

export function normalizeSettings(input = {}, base = DEFAULT_SETTINGS) {
  const merged = { ...DEFAULT_SETTINGS, ...(base || {}), ...(input || {}) };
  return {
    digestEnabled: merged.digestEnabled !== false,
    digestTime: normalizeDigestTime(merged.digestTime, DEFAULT_SETTINGS.digestTime)
  };
}

// ---------------------------------------------------------------- todo model

function toText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function toTags(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = toText(item).trim().replace(/\s+/g, ' ');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, TAGS_MAX);
}

/** 把 ISO 时间 / 毫秒时间戳归一化成 ISO 字符串（无法解析则返回 null）。 */
export function normalizeTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  const ts = Date.parse(String(value));
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toISOString();
}

const TODO_ID_RE = /^t_[a-z0-9]{4,32}$/;

export function isTodoId(id) {
  return TODO_ID_RE.test(String(id ?? '').trim());
}

/** 校验并归一化一条待办（落盘与读盘都走这里）。 */
export function normalizeTodo(input = {}, { now = Date.now(), strictDue = false } = {}) {
  const id = String(input.id ?? '').trim();
  if (!isTodoId(id)) throw new Error(`todo id 不合法：${id || '(空)'}`);
  const text = toText(input.text).trim().replace(/\s+/g, ' ').slice(0, TEXT_MAX);
  if (!text) throw new Error('待办文本不能为空');
  let dueDate = null;
  try {
    dueDate = normalizeDueDate(input.dueDate, now);
  } catch (err) {
    if (strictDue) throw err;
    dueDate = null; // 读盘时遇到脏 dueDate 不丢数据，直接视作无到期日
  }
  const done = input.done === true;
  const doneAt = done ? normalizeTimestamp(input.doneAt) : null;
  const createdAt = normalizeTimestamp(input.createdAt) || normalizeTimestamp(now) || new Date().toISOString();
  return {
    id,
    text,
    done,
    doneAt,
    dueDate,
    createdAt,
    tags: toTags(input.tags)
  };
}

// ---------------------------------------------------------------- predicates

/** 是否逾期：未完成 + 有到期日 + 到期日早于今天。 */
export function isOverdue(todo, now = Date.now()) {
  if (!todo || todo.done) return false;
  if (!todo.dueDate) return false;
  return todo.dueDate < dayKey(now);
}

/** 是否今日到期：未完成 + 到期日就是今天。 */
export function isDueToday(todo, now = Date.now()) {
  if (!todo || todo.done) return false;
  return todo.dueDate === dayKey(now);
}

/** 逾期天数（未逾期返回 0）。 */
export function overdueDays(todo, now = Date.now()) {
  if (!isOverdue(todo, now)) return 0;
  return Math.max(1, daysBetween(todo.dueDate, dayKey(now)));
}

/** 排序分组：0=逾期 1=今日到期 2=其余未完成 3=已完成。 */
export function dueRank(todo, now = Date.now()) {
  if (todo.done) return 3;
  if (isOverdue(todo, now)) return 0;
  if (isDueToday(todo, now)) return 1;
  return 2;
}

function tsOf(iso) {
  const ts = Date.parse(iso || '');
  return Number.isNaN(ts) ? 0 : ts;
}

/**
 * 排序：逾期 > 今日到期 > 其余未完成 > 已完成。
 * - 逾期：到期日早的在前（逾期最久优先）
 * - 今日到期：创建早的在前
 * - 其余未完成：有到期日的按到期日升序（近的在前），无到期日的排后面、按创建时间倒序
 * - 已完成：完成时间倒序（最近完成的在前）
 */
export function sortTodos(todos = [], now = Date.now()) {
  const list = Array.isArray(todos) ? [...todos] : [];
  const rank = new Map();
  for (const t of list) rank.set(t, dueRank(t, now));
  list.sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) {
      return a.dueDate.localeCompare(b.dueDate) || tsOf(a.createdAt) - tsOf(b.createdAt) || a.id.localeCompare(b.id);
    }
    if (ra === 1) {
      return tsOf(a.createdAt) - tsOf(b.createdAt) || a.id.localeCompare(b.id);
    }
    if (ra === 2) {
      const da = a.dueDate || '9999-99-99';
      const db = b.dueDate || '9999-99-99';
      if (da !== db) return da.localeCompare(db);
      return tsOf(b.createdAt) - tsOf(a.createdAt) || a.id.localeCompare(b.id);
    }
    return tsOf(b.doneAt) - tsOf(a.doneAt) || tsOf(b.createdAt) - tsOf(a.createdAt) || a.id.localeCompare(b.id);
  });
  return list;
}

/**
 * 分区：逾期 / 今日到期 / 未完成（未来到期或无到期日）/ 已完成。
 * 每个分区内部已按 sortTodos 的规则排好序。
 */
export function partitionTodos(todos = [], now = Date.now()) {
  const sorted = sortTodos(todos, now);
  const overdue = [];
  const today = [];
  const open = [];
  const done = [];
  for (const t of sorted) {
    const r = dueRank(t, now);
    if (r === 0) overdue.push(t);
    else if (r === 1) today.push(t);
    else if (r === 2) open.push(t);
    else done.push(t);
  }
  return {
    overdue,
    today,
    open,
    done,
    counts: {
      overdue: overdue.length,
      today: today.length,
      open: open.length,
      done: done.length,
      total: sorted.length,
      pending: overdue.length + today.length + open.length
    }
  };
}

export const LIST_FILTERS = ['open', 'today', 'overdue', 'done', 'all'];

/** todo_list 的过滤：open（未完成=逾期+今日+其余）/ today / overdue / done / all。 */
export function filterTodos(todos = [], filter = 'open', now = Date.now()) {
  const parts = partitionTodos(todos, now);
  switch (filter) {
    case 'today':
      return parts.today;
    case 'overdue':
      return parts.overdue;
    case 'done':
      return parts.done;
    case 'all':
      return sortTodos(todos, now);
    case 'open':
    default:
      return [...parts.overdue, ...parts.today, ...parts.open];
  }
}

// ---------------------------------------------------------------- daily digest

/** 每个自然日一条摘要的去重键：`todo:<YYYY-MM-DD>`。 */
export function digestDedupeKey(date = new Date()) {
  return `todo:${dayKey(date)}`;
}

/** 当天摘要应触发的本地时刻。 */
export function digestTargetAt(settings, now = Date.now()) {
  const [h, m] = String(settings?.digestTime || DEFAULT_DIGEST_TIME)
    .split(':')
    .map((v) => Number(v));
  const target = new Date(now);
  target.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0, 0, 0);
  return target;
}

/**
 * 今天的摘要此刻是否该发（开关 / 到点 / 未发过）。
 * @returns {{ key: string, target: Date } | null}
 */
export function isDigestDue(settings, options = {}) {
  if (!settings?.digestEnabled) return null;
  const now = new Date(options.now ?? Date.now());
  const reminded = options.reminded instanceof Set ? options.reminded : new Set(options.reminded || []);
  const key = options.dedupeKey || digestDedupeKey(now);
  if (reminded.has(key)) return null;
  const target = digestTargetAt(settings, now.getTime());
  if (now.getTime() < target.getTime()) return null;
  return { key, target };
}

/** 摘要标题：`待办摘要：今日到期 N 条 · 逾期 M 条`。 */
export function buildDigestTitle({ todayCount = 0, overdueCount = 0 } = {}) {
  return `待办摘要：今日到期 ${todayCount} 条 · 逾期 ${overdueCount} 条`;
}

/**
 * 摘要正文（纯文本逐行）：
 *   今日到期 N 条，逾期 M 条。
 *   逾期： - 文本（逾期 K 天）
 *   今日到期： - 文本
 * 具体条目最多列 DIGEST_MAX_ITEMS(8) 条（逾期在前），超出追加「… 还有 K 条未列出」。
 */
export function buildDigestBody({ overdue = [], today = [], open = [], now = Date.now() } = {}) {
  const lines = [`今日到期 ${today.length} 条，逾期 ${overdue.length} 条。`];
  const entries = [];
  for (const t of overdue) entries.push({ text: t.text, note: `逾期 ${overdueDays(t, now)} 天`, kind: 'overdue' });
  for (const t of today) entries.push({ text: t.text, note: '今日到期', kind: 'today' });
  const shown = entries.slice(0, DIGEST_MAX_ITEMS);
  const hidden = entries.length - shown.length;

  const overdueShown = shown.filter((e) => e.kind === 'overdue');
  const todayShown = shown.filter((e) => e.kind === 'today');
  if (overdueShown.length) {
    lines.push('逾期：');
    for (const e of overdueShown) lines.push(`- ${e.text}（${e.note}）`);
  }
  if (todayShown.length) {
    lines.push('今日到期：');
    for (const e of todayShown) lines.push(`- ${e.text}`);
  }
  if (hidden > 0) lines.push(`… 还有 ${hidden} 条未列出`);
  if (!entries.length) {
    lines.push(open.length ? `另有 ${open.length} 条未完成（不在今日/逾期范围内）。` : '今天没有到期或逾期的待办。');
  }
  return lines.join('\n');
}

/**
 * `ctx.assistant.emitEvent` 的 payload（eventType: todo.digest）。
 * priority=low / replyPolicy=silent：只作为低优先级提醒入队，不打断本体。
 */
export function buildDigestPayload({ todos = [], date = new Date(), now } = {}) {
  const at = date instanceof Date ? date : new Date(date);
  const nowMs = now ?? at.getTime();
  const parts = partitionTodos(todos, nowMs);
  return {
    source: 'plugin:mir-todo',
    eventType: 'todo.digest',
    title: buildDigestTitle({ todayCount: parts.today.length, overdueCount: parts.overdue.length }),
    body: buildDigestBody({
      overdue: parts.overdue,
      today: parts.today,
      open: parts.open,
      now: nowMs
    }),
    dedupeKey: digestDedupeKey(at),
    priority: 'low',
    replyPolicy: 'silent',
    payload: {
      date: dayKey(at),
      todayCount: parts.today.length,
      overdueCount: parts.overdue.length,
      openCount: parts.open.length,
      doneCount: parts.done.length,
      items: [
        ...parts.overdue.map((t) => ({
          id: t.id,
          text: t.text,
          dueDate: t.dueDate,
          overdueDays: overdueDays(t, nowMs),
          kind: 'overdue'
        })),
        ...parts.today.map((t) => ({ id: t.id, text: t.text, dueDate: t.dueDate, overdueDays: 0, kind: 'today' }))
      ].slice(0, DIGEST_MAX_ITEMS)
    }
  };
}

/** 汇总一行对齐文案：MIR 任务账本的只读信息。 */
export function alignmentText(alignment) {
  if (!alignment || alignment.ok === false) {
    return alignment?.error ? `MIR 任务账本不可用：${alignment.error}` : 'MIR 任务账本不可用';
  }
  const parts = [`MIR 正在进行 ${alignment.activeCount} 个任务`];
  if (alignment.workingCount) parts.push(`执行中 ${alignment.workingCount}`);
  parts.push(`今日完成 ${alignment.doneToday} 个`);
  return parts.join(' · ');
}
