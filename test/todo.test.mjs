import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, writeFile, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  DEFAULT_SETTINGS,
  DIGEST_MAX_ITEMS,
  dayKey,
  normalizeDueDate,
  normalizeDigestTime,
  normalizeSettings,
  normalizeTodo,
  isOverdue,
  isDueToday,
  overdueDays,
  dueRank,
  sortTodos,
  partitionTodos,
  filterTodos,
  digestDedupeKey,
  isDigestDue,
  digestTargetAt,
  buildDigestTitle,
  buildDigestBody,
  buildDigestPayload,
  alignmentText
} from '../src/shared/todo-model.js';
import { TodoStore, atomicWriteJson, normalizeState, STORE_VERSION } from '../src/shared/todo-store.js';
import { buildTodoTools, TOOL_NAMES } from '../src/shared/todo-tools.js';
import { resolveTodoDataDir, canonicalTodoDir } from '../src/shared/paths.js';
import { summarizeTaskLedger, readTaskAlignment, taskLedgerPath, ACTIVE_STATUSES } from '../src/shared/task-ledger.js';
import { TodoController } from '../src/main/controller.js';

// 固定一个本地时间做测试基准：2026-12-19 10:00 本地时间
const NOW = new Date(2026, 11, 19, 10, 0, 0).getTime();
const TODAY = '2026-12-19';
const YESTERDAY = '2026-12-18';
const TOMORROW = '2026-12-20';

function iso(daysAgo = 0) {
  return new Date(NOW - daysAgo * 24 * 60 * 60 * 1000).toISOString();
}

function mkTodo(over = {}) {
  return {
    id: 't_abc001',
    text: '默认待办',
    done: false,
    doneAt: null,
    dueDate: null,
    createdAt: iso(1),
    tags: [],
    ...over
  };
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-todo-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ 日期归一化

test('normalizeDueDate: YYYY-MM-DD / today / tomorrow / 空值', () => {
  assert.equal(normalizeDueDate('2026-12-25', NOW), '2026-12-25');
  assert.equal(normalizeDueDate('today', NOW), TODAY);
  assert.equal(normalizeDueDate('今天', NOW), TODAY);
  assert.equal(normalizeDueDate('tomorrow', NOW), TOMORROW);
  assert.equal(normalizeDueDate('明天', NOW), TOMORROW);
  assert.equal(normalizeDueDate('yesterday', NOW), YESTERDAY);
  assert.equal(normalizeDueDate(null, NOW), null);
  assert.equal(normalizeDueDate('', NOW), null);
  assert.equal(normalizeDueDate(undefined, NOW), null);
});

test('normalizeDueDate: 非法日期一律抛错（不静默吞脏数据）', () => {
  assert.throws(() => normalizeDueDate('2026-02-31', NOW), /dueDate 不合法/);
  assert.throws(() => normalizeDueDate('2026-13-01', NOW), /dueDate 不合法/);
  assert.throws(() => normalizeDueDate('12/25', NOW), /dueDate 不合法/);
  assert.throws(() => normalizeDueDate('someday', NOW), /dueDate 不合法/);
});

test('normalizeDigestTime: 补零 / 拒绝越界并回退默认 09:00', () => {
  assert.equal(normalizeDigestTime('9:05'), '09:05');
  assert.equal(normalizeDigestTime(' 21:30 '), '21:30');
  assert.equal(normalizeDigestTime('24:00'), '09:00');
  assert.equal(normalizeDigestTime('abc'), '09:00');
  assert.equal(normalizeDigestTime(undefined), '09:00');
  assert.equal(DEFAULT_SETTINGS.digestTime, '09:00');
  assert.deepEqual(normalizeSettings({ digestTime: '8:5' }), { digestEnabled: true, digestTime: '09:00' });
  assert.deepEqual(normalizeSettings({ digestEnabled: false, digestTime: '7:15' }), {
    digestEnabled: false,
    digestTime: '07:15'
  });
});

// ------------------------------------------------------------------ 数据模型

test('normalizeTodo: 文本折叠空白、tags 去重、done/doneAt 联动', () => {
  const todo = normalizeTodo(
    {
      id: 't_abc001',
      text: '  给张三  回邮件  ',
      done: true,
      doneAt: NOW,
      dueDate: 'today',
      createdAt: NOW,
      tags: ['工作', '工作', ' 生活 ']
    },
    { now: NOW }
  );
  assert.equal(todo.text, '给张三 回邮件');
  assert.equal(todo.done, true);
  assert.equal(todo.doneAt, new Date(NOW).toISOString());
  assert.equal(todo.dueDate, TODAY);
  assert.deepEqual(todo.tags, ['工作', '生活']);
});

test('normalizeTodo: 非法 id / 空文本抛错；读盘模式下的脏 dueDate 降级为 null', () => {
  assert.throws(() => normalizeTodo({ id: 'bad id', text: 'x' }, { now: NOW }), /id 不合法/);
  assert.throws(() => normalizeTodo({ id: 't_abc001', text: '   ' }, { now: NOW }), /不能为空/);
  const lenient = normalizeTodo({ id: 't_abc001', text: 'x', dueDate: '2026-02-31' }, { now: NOW });
  assert.equal(lenient.dueDate, null);
  assert.throws(
    () => normalizeTodo({ id: 't_abc001', text: 'x', dueDate: '2026-02-31' }, { now: NOW, strictDue: true }),
    /dueDate 不合法/
  );
});

// ------------------------------------------------------------------ 逾期判定

test('isOverdue / isDueToday / overdueDays', () => {
  const overdue = mkTodo({ dueDate: YESTERDAY });
  const today = mkTodo({ dueDate: TODAY });
  const future = mkTodo({ dueDate: TOMORROW });
  const none = mkTodo({ dueDate: null });
  const donePast = mkTodo({ dueDate: YESTERDAY, done: true, doneAt: iso(0) });

  assert.equal(isOverdue(overdue, NOW), true);
  assert.equal(isOverdue(today, NOW), false);
  assert.equal(isOverdue(future, NOW), false);
  assert.equal(isOverdue(none, NOW), false);
  assert.equal(isOverdue(donePast, NOW), false, '已完成的不算逾期');

  assert.equal(isDueToday(today, NOW), true);
  assert.equal(isDueToday(overdue, NOW), false);
  assert.equal(isDueToday(donePast, NOW), false);

  assert.equal(overdueDays(overdue, NOW), 1);
  assert.equal(overdueDays(mkTodo({ dueDate: '2026-12-09' }), NOW), 10);
  assert.equal(overdueDays(today, NOW), 0);
  assert.equal(overdueDays(future, NOW), 0);
});

test('dueRank: 逾期(0) > 今日(1) > 其余(2) > 已完成(3)', () => {
  assert.equal(dueRank(mkTodo({ dueDate: YESTERDAY }), NOW), 0);
  assert.equal(dueRank(mkTodo({ dueDate: TODAY }), NOW), 1);
  assert.equal(dueRank(mkTodo({ dueDate: TOMORROW }), NOW), 2);
  assert.equal(dueRank(mkTodo({ dueDate: null }), NOW), 2);
  assert.equal(dueRank(mkTodo({ done: true, doneAt: iso(0) }), NOW), 3);
});

// ------------------------------------------------------------------ 排序与分区

test('sortTodos: 逾期 > 今日 > 其余 > 已完成，组内规则确定', () => {
  const todos = [
    mkTodo({ id: 't_done1', text: '已完成', done: true, doneAt: iso(0), createdAt: iso(3) }),
    mkTodo({ id: 't_none1', text: '无到期', dueDate: null, createdAt: iso(1) }),
    mkTodo({ id: 't_fut2', text: '明天', dueDate: TOMORROW, createdAt: iso(2) }),
    mkTodo({ id: 't_today2', text: '今天晚建', dueDate: TODAY, createdAt: iso(0) }),
    mkTodo({ id: 't_over2', text: '逾期1天', dueDate: YESTERDAY, createdAt: iso(2) }),
    mkTodo({ id: 't_over1', text: '逾期3天', dueDate: '2026-12-16', createdAt: iso(2) }),
    mkTodo({ id: 't_today1', text: '今天早建', dueDate: TODAY, createdAt: iso(2) }),
    mkTodo({ id: 't_fut1', text: '后天', dueDate: '2026-12-21', createdAt: iso(2) })
  ];
  const sorted = sortTodos(todos, NOW);
  assert.deepEqual(
    sorted.map((t) => t.id),
    ['t_over1', 't_over2', 't_today1', 't_today2', 't_fut2', 't_fut1', 't_none1', 't_done1']
  );
  // 不改原数组
  assert.equal(todos[0].id, 't_done1');
});

test('partitionTodos: 四个分区 + counts 自洽', () => {
  const todos = [
    mkTodo({ id: 't_over1', text: '逾期', dueDate: YESTERDAY }),
    mkTodo({ id: 't_today1', text: '今日', dueDate: TODAY }),
    mkTodo({ id: 't_open1', text: '未来', dueDate: TOMORROW }),
    mkTodo({ id: 't_open2', text: '无期', dueDate: null }),
    mkTodo({ id: 't_done1', text: '完成', done: true, doneAt: iso(0) }),
    mkTodo({ id: 't_done2', text: '完成2', done: true, doneAt: iso(1), createdAt: iso(4) })
  ];
  const parts = partitionTodos(todos, NOW);
  assert.deepEqual(parts.overdue.map((t) => t.id), ['t_over1']);
  assert.deepEqual(parts.today.map((t) => t.id), ['t_today1']);
  assert.deepEqual(parts.open.map((t) => t.id), ['t_open1', 't_open2']);
  assert.deepEqual(parts.done.map((t) => t.id), ['t_done1', 't_done2'], '已完成按完成时间倒序');
  assert.deepEqual(parts.counts, { overdue: 1, today: 1, open: 2, done: 2, total: 6, pending: 4 });
});

test('filterTodos: open / today / overdue / done / all', () => {
  const todos = [
    mkTodo({ id: 't_over1', text: '逾期', dueDate: YESTERDAY }),
    mkTodo({ id: 't_today1', text: '今日', dueDate: TODAY }),
    mkTodo({ id: 't_open1', text: '未来', dueDate: TOMORROW }),
    mkTodo({ id: 't_done1', text: '完成', done: true, doneAt: iso(0) })
  ];
  assert.deepEqual(filterTodos(todos, 'overdue', NOW).map((t) => t.id), ['t_over1']);
  assert.deepEqual(filterTodos(todos, 'today', NOW).map((t) => t.id), ['t_today1']);
  assert.deepEqual(filterTodos(todos, 'done', NOW).map((t) => t.id), ['t_done1']);
  assert.deepEqual(filterTodos(todos, 'open', NOW).map((t) => t.id), ['t_over1', 't_today1', 't_open1']);
  assert.equal(filterTodos(todos, 'all', NOW).length, 4);
  assert.deepEqual(filterTodos(todos, 'bogus', NOW).map((t) => t.id), ['t_over1', 't_today1', 't_open1']);
});

// ------------------------------------------------------------------ 每日摘要

test('digestDedupeKey: todo:<YYYY-MM-DD>，本地日期', () => {
  assert.equal(digestDedupeKey(new Date(NOW)), `todo:${TODAY}`);
  assert.equal(digestDedupeKey(new Date(2026, 0, 5, 0, 0, 1)), 'todo:2026-01-05');
});

test('isDigestDue: 到点前 / 到点后 / 已发过 / 开关关闭', () => {
  const settings = { digestEnabled: true, digestTime: '09:00' };
  const before = new Date(2026, 11, 19, 8, 59, 0).getTime();
  const after = new Date(2026, 11, 19, 9, 0, 0).getTime();
  assert.equal(isDigestDue(settings, { now: before, reminded: new Set() }), null);
  assert.deepEqual(Object.keys(isDigestDue(settings, { now: after, reminded: new Set() })), ['key', 'target']);
  assert.equal(
    isDigestDue(settings, { now: after, reminded: new Set([`todo:${TODAY}`]) }),
    null,
    '同一天已发过就不再发（幂等）'
  );
  assert.equal(isDigestDue({ digestEnabled: false, digestTime: '09:00' }, { now: after, reminded: new Set() }), null);
  assert.equal(digestTargetAt(settings, NOW).getHours(), 9);
});

test('buildDigestBody: 今日到期 N 条、逾期 M 条 + 明细（逾期在前，最多 8 条）', () => {
  const overdue = [
    mkTodo({ id: 't_over1', text: '交水费', dueDate: YESTERDAY }),
    mkTodo({ id: 't_over2', text: '还书', dueDate: '2026-12-16' })
  ];
  const today = [mkTodo({ id: 't_today1', text: '写周报', dueDate: TODAY })];
  const body = buildDigestBody({ overdue, today, open: [], now: NOW });
  const lines = body.split('\n');
  assert.equal(lines[0], '今日到期 1 条，逾期 2 条。');
  assert.equal(lines[1], '逾期：');
  assert.equal(lines[2], '- 交水费（逾期 1 天）');
  assert.equal(lines[3], '- 还书（逾期 3 天）');
  assert.equal(lines[4], '今日到期：');
  assert.equal(lines[5], '- 写周报');
});

test('buildDigestBody: 超过 8 条截断并提示剩余条数；空清单给兜底文案', () => {
  const overdue = Array.from({ length: 6 }, (_, i) =>
    mkTodo({ id: `t_over${i}`, text: `逾期${i}`, dueDate: YESTERDAY })
  );
  const today = Array.from({ length: 5 }, (_, i) =>
    mkTodo({ id: `t_today${i}`, text: `今日${i}`, dueDate: TODAY })
  );
  const body = buildDigestBody({ overdue, today, open: [], now: NOW });
  const itemLines = body.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(itemLines.length, DIGEST_MAX_ITEMS);
  assert.equal(itemLines.length, 8);
  assert.equal(itemLines.slice(0, 6).filter((l) => l.includes('逾期')).length, 6, '逾期项排在前面且全部保留');
  assert.equal(itemLines.slice(6).filter((l) => l.includes('今日')).length, 2, '剩余名额给今日到期');
  assert.ok(body.includes('… 还有 3 条未列出'));

  assert.equal(buildDigestBody({ overdue: [], today: [], open: [], now: NOW }), '今日到期 0 条，逾期 0 条。\n今天没有到期或逾期的待办。');
  const withOpen = buildDigestBody({ overdue: [], today: [], open: [mkTodo()], now: NOW });
  assert.ok(withOpen.includes('另有 1 条未完成'));
});

test('buildDigestTitle / buildDigestPayload: 字段与优先级符合约定', () => {
  assert.equal(buildDigestTitle({ todayCount: 2, overdueCount: 1 }), '待办摘要：今日到期 2 条 · 逾期 1 条');
  const todos = [
    mkTodo({ id: 't_over1', text: '逾期项', dueDate: YESTERDAY }),
    mkTodo({ id: 't_today1', text: '今日项', dueDate: TODAY }),
    mkTodo({ id: 't_open1', text: '未来项', dueDate: TOMORROW }),
    mkTodo({ id: 't_done1', text: '完成项', done: true, doneAt: iso(0) })
  ];
  const payload = buildDigestPayload({ todos, date: new Date(NOW), now: NOW });
  assert.equal(payload.source, 'plugin:mir-todo');
  assert.equal(payload.eventType, 'todo.digest');
  assert.equal(payload.dedupeKey, `todo:${TODAY}`);
  assert.equal(payload.priority, 'low');
  assert.equal(payload.replyPolicy, 'silent');
  assert.equal(payload.title, '待办摘要：今日到期 1 条 · 逾期 1 条');
  assert.ok(payload.body.includes('- 逾期项（逾期 1 天）'));
  assert.ok(payload.body.includes('- 今日项'));
  assert.equal(payload.payload.date, TODAY);
  assert.equal(payload.payload.todayCount, 1);
  assert.equal(payload.payload.overdueCount, 1);
  assert.equal(payload.payload.openCount, 1);
  assert.equal(payload.payload.doneCount, 1);
  assert.deepEqual(payload.payload.items.map((i) => i.kind), ['overdue', 'today']);
  assert.equal(payload.payload.items[0].overdueDays, 1);
});

// ------------------------------------------------------------------ 存储：原子写 / 串行锁

test('atomicWriteJson: 同目录临时文件 + rename，不留 tmp，权限 0600', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'nested', 'todos.json');
    await atomicWriteJson(file, { version: STORE_VERSION, todos: [] });
    const raw = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(raw, { version: STORE_VERSION, todos: [] });
    const entries = await readdir(join(dir, 'nested'));
    assert.deepEqual(entries, ['todos.json'], '临时文件必须已经 rename 走、不留残骸');
    const info = await stat(file);
    assert.equal(info.mode & 0o777, 0o600, '数据文件权限应为 0600');
  });
});

test('atomicWriteJson: 写入抛错时清理临时文件（不污染目录）', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'todos.json');
    await mkdir(file, { recursive: true }); // 让 rename 到目录/文件冲突失败
    await assert.rejects(() => atomicWriteJson(file, { a: 1 }));
    const entries = await readdir(dir);
    assert.ok(!entries.some((n) => n.endsWith('.tmp')), `不应残留临时文件：${entries.join(',')}`);
  });
});

test('normalizeState: 容忍裸数组 / 丢字段 / 重复 id / 过期 reminded', () => {
  const state = normalizeState(
    {
      todos: [
        { id: 't_aa01', text: '第一条', createdAt: NOW },
        { id: 't_aa01', text: '重复 id', createdAt: NOW },
        { id: 'bad id', text: '坏 id' },
        { id: 't_aa02', text: '', createdAt: NOW },
        { id: 't_aa03', text: '脏 dueDate', dueDate: '2026-02-31', createdAt: NOW, done: true, doneAt: NOW }
      ],
      settings: { digestTime: 'bad' },
      reminded: {
        'todo:2026-12-18': NOW - 1000,
        'todo:2020-01-01': NOW - 60 * 24 * 60 * 60 * 1000,
        'other:key': NOW
      }
    },
    { now: NOW }
  );
  assert.deepEqual(state.todos.map((t) => t.id), ['t_aa01', 't_aa03']);
  assert.equal(state.todos[1].dueDate, null);
  assert.equal(state.todos[1].done, true);
  assert.deepEqual(state.settings, { digestEnabled: true, digestTime: '09:00' });
  assert.deepEqual(Object.keys(state.reminded), ['todo:2026-12-18'], '非 todo: 前缀与过期键被清理');
  assert.deepEqual(
    normalizeState([{ id: 't_bb01', text: '裸数组' }], { now: NOW }).todos.map((t) => t.id),
    ['t_bb01']
  );
});

test('TodoStore: 串行锁——20 个并发写入全部落盘、id 不冲突', async () => {
  await withTempDir(async (dir) => {
    const store = new TodoStore({ dataDir: dir, now: () => NOW });
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.add({ text: `并发任务 ${i}` })));
    const state = await store.load();
    assert.equal(state.todos.length, 20);
    assert.equal(new Set(state.todos.map((t) => t.id)).size, 20, 'id 必须唯一');
    const raw = JSON.parse(await readFile(join(dir, 'todos.json'), 'utf8'));
    assert.equal(raw.todos.length, 20, '磁盘文件与内存一致（无并发覆盖）');
  });
});

test('TodoStore: add / list / setDone / remove / saveSettings 全流程', async () => {
  await withTempDir(async (dir) => {
    const store = new TodoStore({ dataDir: dir, now: () => NOW });
    const a = await store.add({ text: '交水费', dueDate: YESTERDAY });
    const b = await store.add({ text: '写周报', dueDate: 'today' });
    const c = await store.add({ text: '看文档' });
    assert.match(a.todo.id, /^t_[a-z0-9]+$/);
    assert.equal(a.todo.dueDate, YESTERDAY);
    assert.equal(b.todo.dueDate, TODAY);
    assert.equal(c.todo.dueDate, null);
    await assert.rejects(() => store.add({ text: '  ' }), /不能为空/);
    await assert.rejects(() => store.add({ text: 'x', dueDate: '2026-02-31' }), /dueDate 不合法/);

    const open = await store.list('open');
    assert.deepEqual(open.todos.map((t) => t.text), ['交水费', '写周报', '看文档']);
    assert.deepEqual(open.counts, { overdue: 1, today: 1, open: 1, done: 0, total: 3, pending: 3 });
    assert.deepEqual((await store.list('overdue')).todos.map((t) => t.text), ['交水费']);
    assert.deepEqual((await store.list('today')).todos.map((t) => t.text), ['写周报']);

    const doneRes = await store.setDone(b.todo.id, true);
    assert.equal(doneRes.changed, true);
    assert.equal(doneRes.todo.done, true);
    assert.equal(doneRes.todo.doneAt, new Date(NOW).toISOString());
    const again = await store.setDone(b.todo.id, true);
    assert.equal(again.changed, false, '重复标记完成是幂等的');
    assert.deepEqual((await store.list('done')).todos.map((t) => t.text), ['写周报']);

    const un = await store.setDone(b.todo.id, false);
    assert.equal(un.todo.done, false);
    assert.equal(un.todo.doneAt, null);

    const rm = await store.remove(c.todo.id);
    assert.equal(rm.removed.text, '看文档');
    await assert.rejects(() => store.remove('t_missing'), /未找到待办/);
    await assert.rejects(() => store.setDone('t_missing'), /未找到待办/);

    const settings = await store.saveSettings({ digestTime: '8:30', digestEnabled: false });
    assert.deepEqual(settings, { digestEnabled: false, digestTime: '08:30' });
    const reread = await store.load();
    assert.equal(reread.settings.digestTime, '08:30');
    assert.equal(reread.settings.digestEnabled, false);
  });
});

test('TodoStore: 损坏的 todos.json 不抛错、备份原文件并按空库继续', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'todos.json');
    await writeFile(file, '{ 这不是合法 JSON', 'utf8');
    const store = new TodoStore({ dataDir: dir, now: () => NOW });
    const state = await store.load();
    assert.deepEqual(state.todos, []);
    const entries = await readdir(dir);
    assert.ok(entries.some((n) => n.startsWith('todos.json.corrupt-')), '应备份损坏文件');
    const added = await store.add({ text: '恢复正常' });
    assert.equal(added.todo.text, '恢复正常');
  });
});

test('TodoStore: 两个实例（主进程 / MCP 两个进程）交替写不互相覆盖', async () => {
  await withTempDir(async (dir) => {
    const mainStore = new TodoStore({ dataDir: dir, now: () => NOW });
    const mcpStore = new TodoStore({ dataDir: dir, now: () => NOW });
    await mainStore.add({ text: '面板加的' });
    await mcpStore.add({ text: 'Mirai 加的' });
    const state = await mainStore.load();
    assert.deepEqual(state.todos.map((t) => t.text).sort(), ['Mirai 加的', '面板加的']);
  });
});

// ------------------------------------------------------------------ 每日摘要控制器

test('TodoController.tick: 每天只发一条，payload 合规，幂等', async () => {
  await withTempDir(async (dir) => {
    let nowMs = new Date(2026, 11, 19, 8, 58, 0).getTime();
    const store = new TodoStore({ dataDir: dir, now: () => nowMs });
    const sent = [];
    const controller = new TodoController({
      store,
      now: () => nowMs,
      emit: async (event) => {
        sent.push(event);
        return { ok: true, accepted: true, decision: 'queued' };
      },
      logger: { info() {}, warn() {} },
      userData: ''
    });
    await store.add({ text: '交水费', dueDate: YESTERDAY });
    await store.add({ text: '写周报', dueDate: 'today' });

    assert.equal((await controller.tick()).digestCount, 0, '09:00 之前不发');
    assert.equal(sent.length, 0);

    nowMs = new Date(2026, 11, 19, 9, 0, 0).getTime();
    const first = await controller.tick();
    assert.equal(first.digestCount, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].dedupeKey, `todo:${TODAY}`);
    assert.equal(sent[0].priority, 'low');
    assert.equal(sent[0].replyPolicy, 'silent');
    assert.equal(sent[0].eventType, 'todo.digest');
    assert.ok(sent[0].body.startsWith('今日到期 1 条，逾期 1 条。'));

    const second = await controller.tick();
    assert.equal(second.digestCount, 0, '同一天再次 tick 不再发');
    assert.equal(sent.length, 1);

    // 第二天同一时间又可以发一条新的
    nowMs = new Date(2026, 11, 20, 9, 0, 0).getTime();
    const nextDay = await controller.tick();
    assert.equal(nextDay.digestCount, 1);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].dedupeKey, 'todo:2026-12-20');
  });
});

test('TodoController.tick: 投递失败重试 1 次且不写 dedupe，下次 tick 继续补发', async () => {
  await withTempDir(async (dir) => {
    const nowMs = new Date(2026, 11, 19, 9, 30, 0).getTime();
    const store = new TodoStore({ dataDir: dir, now: () => nowMs });
    await store.add({ text: '交水费', dueDate: YESTERDAY });

    let attempts = 0;
    let fail = true;
    const controller = new TodoController({
      store,
      now: () => nowMs,
      emit: async () => {
        attempts += 1;
        return fail ? { ok: false, error: '本体忙' } : { ok: true };
      },
      logger: { info() {}, warn() {} },
      userData: ''
    });

    const failed = await controller.tick();
    assert.equal(failed.digestCount, 0);
    assert.equal(attempts, 2, '同一次 tick 内立即重试 1 次');
    assert.ok(failed.error.includes('本体忙'));
    assert.equal((await store.remindedSet()).size, 0, '失败不能写 dedupe');

    fail = false;
    const retried = await controller.tick();
    assert.equal(retried.digestCount, 1);
    assert.equal(attempts, 3);
    assert.equal((await store.remindedSet()).size, 1);
  });
});

test('TodoController.tick: 关闭每日摘要后不发', async () => {
  await withTempDir(async (dir) => {
    const nowMs = new Date(2026, 11, 19, 23, 0, 0).getTime();
    const store = new TodoStore({ dataDir: dir, now: () => nowMs });
    await store.saveSettings({ digestEnabled: false });
    await store.add({ text: '交水费', dueDate: YESTERDAY });
    let emitted = 0;
    const controller = new TodoController({
      store,
      now: () => nowMs,
      emit: async () => {
        emitted += 1;
        return { ok: true };
      },
      logger: { info() {}, warn() {} },
      userData: ''
    });
    assert.equal((await controller.tick()).digestCount, 0);
    assert.equal(emitted, 0);
  });
});

// ------------------------------------------------------------------ 任务账本对齐

function sampleLedger() {
  return {
    version: 1,
    tasks: [
      // 进行中（working）
      { taskId: 'task_a', goal: '做 A', status: 'working', stage: 'implement', createdAt: NOW - 5000, updatedAt: NOW - 1000, closedAt: null },
      // 进行中（open）
      { taskId: 'task_b', goal: '做 B', status: 'open', stage: 'research', createdAt: NOW - 9000, updatedAt: NOW - 2000, closedAt: null },
      // 阻塞中（仍算进行中）
      { taskId: 'task_c', goal: '做 C', status: 'blocked', stage: 'verify', createdAt: NOW - 9000, updatedAt: NOW - 3000, closedAt: null },
      // 今日完成 ×2
      { taskId: 'task_d', goal: '做 D', status: 'done', stage: 'release', createdAt: NOW - 9000, updatedAt: NOW - 4000, closedAt: NOW - 100 },
      { taskId: 'task_e', goal: '做 E', status: 'done', stage: 'release', createdAt: NOW - 9000, updatedAt: NOW - 5000, closedAt: NOW - 50 },
      // 昨天完成的
      { taskId: 'task_f', goal: '做 F', status: 'done', stage: 'release', createdAt: NOW - 9000000, updatedAt: NOW - 9000000, closedAt: NOW - 24 * 60 * 60 * 1000 },
      // 已取消/失败不算进行中也不算今日完成
      { taskId: 'task_g', goal: '做 G', status: 'cancelled', stage: 'implement', createdAt: NOW - 9000, updatedAt: NOW - 10, closedAt: NOW - 10 },
      { taskId: 'task_h', goal: '做 H', status: 'failed', stage: 'verify', createdAt: NOW - 9000, updatedAt: NOW - 10, closedAt: NOW - 10 }
    ]
  };
}

test('summarizeTaskLedger: 用真实 tasks.json 字段（taskId/goal/status/updatedAt/closedAt）统计', () => {
  assert.deepEqual(ACTIVE_STATUSES, ['working', 'open', 'blocked', 'paused']);
  const summary = summarizeTaskLedger(sampleLedger(), NOW);
  assert.equal(summary.ok, true);
  assert.equal(summary.total, 8);
  assert.equal(summary.activeCount, 3, 'working + open + blocked = 进行中');
  assert.equal(summary.workingCount, 1);
  assert.equal(summary.openCount, 1);
  assert.equal(summary.doneToday, 2, '只有 closedAt 落在本地今天的 done 才算今日完成');
  assert.deepEqual(summary.activeTasks.map((t) => t.taskId), ['task_a', 'task_b', 'task_c'], '按 updatedAt 倒序');
  assert.equal(summary.date, TODAY);
  assert.equal(alignmentText(summary), 'MIR 正在进行 3 个任务 · 执行中 1 · 今日完成 2 个');
});

test('summarizeTaskLedger: 空 / 格式不认识时不抛错并给出降级信息', () => {
  const empty = summarizeTaskLedger({ version: 1, tasks: [] }, NOW);
  assert.equal(empty.ok, true);
  assert.equal(empty.activeCount, 0);
  assert.equal(empty.doneToday, 0);
  assert.equal(alignmentText(empty), 'MIR 正在进行 0 个任务 · 今日完成 0 个');

  const bogus = summarizeTaskLedger({ nope: true }, NOW);
  assert.equal(bogus.ok, false);
  assert.ok(bogus.error.includes('tasks'));
  assert.ok(alignmentText(bogus).includes('任务账本不可用'));
  assert.equal(alignmentText(null), 'MIR 任务账本不可用');
});

test('readTaskAlignment: 只读 userData/assistant-tasks/tasks.json；文件缺失降级不抛', async () => {
  await withTempDir(async (dir) => {
    const missing = await readTaskAlignment({ userData: dir, now: NOW });
    assert.equal(missing.ok, false);
    assert.equal(missing.activeCount, 0);
    assert.ok(missing.error.includes('还没有任务账本'));
    assert.equal(taskLedgerPath(dir), join(dir, 'assistant-tasks', 'tasks.json'));

    await mkdir(join(dir, 'assistant-tasks'), { recursive: true });
    await writeFile(join(dir, 'assistant-tasks', 'tasks.json'), JSON.stringify(sampleLedger()), 'utf8');
    const ok = await readTaskAlignment({ userData: dir, now: NOW });
    assert.equal(ok.ok, true);
    assert.equal(ok.activeCount, 3);
    assert.equal(ok.doneToday, 2);

    await writeFile(join(dir, 'assistant-tasks', 'tasks.json'), 'not json', 'utf8');
    const broken = await readTaskAlignment({ userData: dir, now: NOW });
    assert.equal(broken.ok, false);
    assert.ok(broken.error.includes('解析失败'));
  });
});

// ------------------------------------------------------------------ MCP 工具层

test('buildTodoTools: todo_add / todo_list / todo_done / todo_remove 与 note_* 风格一致', async () => {
  assert.deepEqual(TOOL_NAMES, ['todo_add', 'todo_list', 'todo_done', 'todo_remove']);
  await withTempDir(async (dir) => {
    const store = new TodoStore({ dataDir: dir, now: () => NOW });
    const tools = buildTodoTools({ store });

    const added = await tools.todo_add({ text: '交水费', dueDate: 'yesterday' });
    assert.equal(added.ok, true);
    assert.equal(added.todo.dueDate, YESTERDAY);
    assert.equal(added.todo.done, false);
    assert.deepEqual(Object.keys(added.todo).sort(), ['createdAt', 'done', 'doneAt', 'dueDate', 'id', 'tags', 'text']);
    await tools.todo_add({ text: '写周报', dueDate: 'today' });
    await tools.todo_add({ text: '看文档' });

    const open = await tools.todo_list({});
    assert.equal(open.ok, true);
    assert.equal(open.filter, 'open');
    assert.equal(open.count, 3);
    assert.deepEqual(open.todos.map((t) => t.text), ['交水费', '写周报', '看文档']);
    assert.deepEqual(open.counts, { overdue: 1, today: 1, open: 1, done: 0, total: 3, pending: 3 });
    assert.equal((await tools.todo_list({ filter: 'overdue' })).count, 1);
    assert.equal((await tools.todo_list({ filter: 'today' })).count, 1);
    assert.equal((await tools.todo_list({ filter: 'bogus' })).filter, 'open');

    const done = await tools.todo_done({ id: added.todo.id });
    assert.equal(done.ok, true);
    assert.equal(done.todo.done, true);
    assert.equal(done.changed, true);
    assert.equal((await tools.todo_list({ filter: 'done' })).count, 1);

    const removed = await tools.todo_remove({ id: added.todo.id });
    assert.equal(removed.ok, true);
    assert.equal(removed.removed.id, added.todo.id);
    assert.equal((await tools.todo_list({ filter: 'all' })).count, 2);

    await assert.rejects(() => tools.todo_add({ text: '  ' }), /需要 text/);
    await assert.rejects(() => tools.todo_done({}), /需要 id/);
    await assert.rejects(() => tools.todo_remove({ id: 't_missing' }), /未找到待办/);
  });
});

// ------------------------------------------------------------------ 数据目录

test('resolveTodoDataDir: 规范目录 ~/.mir/mir-todo 优先，未初始化时才用已初始化的显式目录', async () => {
  await withTempDir(async (home) => {
    assert.equal(canonicalTodoDir(home), join(home, '.mir', 'mir-todo'));
    assert.equal(resolveTodoDataDir({ env: {}, home }), join(home, '.mir', 'mir-todo'));

    const pluginData = join(home, 'plugin-data', 'mir-todo');
    // 两边都没初始化 → 仍然落规范目录
    assert.equal(
      resolveTodoDataDir({ env: { MIR_TODO_DATA_DIR: pluginData }, home }),
      join(home, '.mir', 'mir-todo')
    );

    // 显式目录已有 todos.json、规范目录没有 → 用显式目录
    await mkdir(pluginData, { recursive: true });
    await writeFile(join(pluginData, 'todos.json'), '{"todos":[]}', 'utf8');
    assert.equal(resolveTodoDataDir({ env: { MIR_TODO_DATA_DIR: pluginData }, home }), pluginData);

    // 规范目录也初始化了 → 规范目录优先（面板与 MCP 永不错位）
    await mkdir(canonicalTodoDir(home), { recursive: true });
    await writeFile(join(canonicalTodoDir(home), 'todos.json'), '{"todos":[]}', 'utf8');
    assert.equal(resolveTodoDataDir({ env: { MIR_TODO_DATA_DIR: pluginData }, home }), join(home, '.mir', 'mir-todo'));

    // 支持 ~ 展开
    assert.equal(
      resolveTodoDataDir({ env: { MIR_TODO_DATA_DIR: '~/.mir/mir-todo' }, home }),
      join(home, '.mir', 'mir-todo')
    );
  });
});
