/**
 * TodoStore：`<dataDir>/todos.json` 的读写。
 *
 * 文件结构：
 *   {
 *     "version": 1,
 *     "todos": [ { id, text, done, doneAt, dueDate, createdAt, tags } ],
 *     "settings": { digestEnabled, digestTime },
 *     "reminded": { "todo:<YYYY-MM-DD>": <ms 时间戳> }
 *   }
 *
 * 并发安全：
 *   1) 进程内**串行锁**（promise 链，`_run`）：所有读写都排队执行，绝不并发改写；
 *   2) 每次写都是「锁内重新读盘 → 改 → 原子写」，所以主进程与 MCP Server 两个进程
 *      交替写也不会用旧内存快照覆盖对方的改动；
 *   3) 原子写 = 同目录临时文件 + `rename`（外加 mode 0600）。
 */

import { dirname, join, resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, chmod, unlink } from 'node:fs/promises';
import {
  DEFAULT_SETTINGS,
  REMINDED_MAX_AGE_MS,
  normalizeSettings,
  normalizeTodo,
  normalizeTimestamp,
  filterTodos,
  partitionTodos
} from './todo-model.js';

export const STORE_VERSION = 1;
export const TODO_FILE = 'todos.json';

function defaultState() {
  return {
    version: STORE_VERSION,
    todos: [],
    settings: { ...DEFAULT_SETTINGS },
    reminded: {}
  };
}

/** 归一化从磁盘读出的任意形状（容忍裸数组与缺字段）。 */
export function normalizeState(raw, { now = Date.now() } = {}) {
  const state = defaultState();
  const source = Array.isArray(raw) ? { todos: raw } : raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(source.todos) ? source.todos : [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    try {
      const todo = normalizeTodo(item, { now });
      if (seen.has(todo.id)) continue;
      seen.add(todo.id);
      state.todos.push(todo);
    } catch {
      // 单条损坏不影响整个文件
    }
  }
  state.settings = normalizeSettings(source.settings);
  const reminded = source.reminded && typeof source.reminded === 'object' ? source.reminded : {};
  const nowMs = Number(now);
  for (const [key, value] of Object.entries(reminded)) {
    if (!String(key).startsWith('todo:')) continue;
    const ts = Number(value);
    if (Number.isFinite(ts) && nowMs - ts > REMINDED_MAX_AGE_MS) continue;
    state.reminded[key] = Number.isFinite(ts) ? ts : nowMs;
  }
  return state;
}

/** 临时文件 + 原子 rename（同目录），mode 0600。失败时清理临时文件。 */
export async function atomicWriteJson(filePath, data, { mode = 0o600 } = {}) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${process.pid}-${Date.now()}-${randomInt(0, 1e9)}.todos.tmp`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  try {
    await writeFile(tmp, payload, { encoding: 'utf8', mode });
    try {
      await chmod(tmp, mode);
    } catch {
      // 某些奇怪文件系统不支持 chmod，忽略
    }
    await rename(tmp, filePath);
    return filePath;
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export class TodoStore {
  constructor({ dataDir, now = () => Date.now() } = {}) {
    if (!dataDir) throw new Error('TodoStore requires dataDir');
    this.dataDir = resolve(dataDir);
    this.now = now;
    this._chain = Promise.resolve();
  }

  get filePath() {
    return join(this.dataDir, TODO_FILE);
  }

  nowMs() {
    const v = this.now();
    return v instanceof Date ? v.getTime() : Number(v);
  }

  /** 串行锁：把一次「读-改-写」排到队列末尾，前一个失败也不影响后面的排队。 */
  _run(fn) {
    const next = this._chain.then(fn, fn);
    this._chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async _readFromDisk() {
    let raw;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return defaultState();
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // 文件被写坏：不抛错（否则插件直接瘫），退化成空库；备份一份便于排查
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      await writeFile(backup, raw, { mode: 0o600 }).catch(() => {});
      return defaultState();
    }
    return normalizeState(parsed, { now: this.nowMs() });
  }

  async _writeToDisk(state) {
    state.version = STORE_VERSION;
    await atomicWriteJson(this.filePath, state);
    return state;
  }

  /** 锁内读盘（不写）。 */
  async load() {
    return this._run(async () => this._readFromDisk());
  }

  /** 每次调用都重新读盘，所以主进程与 MCP 进程看到的是同一份。 */
  async getState() {
    const state = await this.load();
    const parts = partitionTodos(state.todos, this.nowMs());
    return {
      todos: state.todos,
      settings: { ...state.settings },
      counts: parts.counts,
      partitions: parts,
      now: this.nowMs()
    };
  }

  generateId(taken) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const id = `t_${this.nowMs().toString(36)}${randomInt(0, 36 ** 2)
        .toString(36)
        .padStart(2, '0')}`;
      if (!taken.has(id)) return id;
    }
    return `t_${Date.now().toString(36)}${randomInt(0, 1e9).toString(36)}`;
  }

  /** 新增待办。dueDate 非法时抛错（不静默吞掉）。 */
  async add(input = {}) {
    const now = this.nowMs();
    const rawText = typeof input === 'string' ? input : input.text;
    const text = String(rawText ?? '').trim().replace(/\s+/g, ' ');
    if (!text) throw new Error('待办文本不能为空');
    return this._run(async () => {
      const state = await this._readFromDisk();
      const taken = new Set(state.todos.map((t) => t.id));
      const todo = normalizeTodo(
        {
          id: this.generateId(taken),
          text,
          done: false,
          dueDate: input.dueDate ?? null,
          createdAt: new Date(now).toISOString(),
          tags: input.tags
        },
        { now, strictDue: true }
      );
      state.todos.push(todo);
      await this._writeToDisk(state);
      const parts = partitionTodos(state.todos, now);
      return { todo, counts: parts.counts, settings: { ...state.settings } };
    });
  }

  /** 列出（filter: open|today|overdue|done|all）。 */
  async list(filter = 'open') {
    const now = this.nowMs();
    const state = await this.load();
    const todos = filterTodos(state.todos, filter, now);
    const parts = partitionTodos(state.todos, now);
    return { filter, todos, counts: parts.counts };
  }

  /** 标记完成 / 取消完成。 */
  async setDone(id, done = true) {
    const target = String(id ?? '').trim();
    if (!target) throw new Error('缺少 id');
    const now = this.nowMs();
    return this._run(async () => {
      const state = await this._readFromDisk();
      const todo = state.todos.find((t) => t.id === target);
      if (!todo) throw new Error(`未找到待办：${target}`);
      const next = done === true;
      const changed = todo.done !== next;
      if (changed) {
        todo.done = next;
        todo.doneAt = next ? new Date(now).toISOString() : null;
        await this._writeToDisk(state);
      }
      const parts = partitionTodos(state.todos, now);
      return { todo: { ...todo }, changed, counts: parts.counts };
    });
  }

  /** 删除待办（真删除，返回被删的那条）。 */
  async remove(id) {
    const target = String(id ?? '').trim();
    if (!target) throw new Error('缺少 id');
    const now = this.nowMs();
    return this._run(async () => {
      const state = await this._readFromDisk();
      const index = state.todos.findIndex((t) => t.id === target);
      if (index < 0) throw new Error(`未找到待办：${target}`);
      const [removed] = state.todos.splice(index, 1);
      await this._writeToDisk(state);
      const parts = partitionTodos(state.todos, now);
      return { removed, id: target, counts: parts.counts };
    });
  }

  async saveSettings(patch = {}) {
    return this._run(async () => {
      const state = await this._readFromDisk();
      state.settings = normalizeSettings(patch, state.settings);
      await this._writeToDisk(state);
      return { ...state.settings };
    });
  }

  /** 记录已投递的摘要去重键（幂等）。 */
  async markReminded(keys = []) {
    const list = (Array.isArray(keys) ? keys : [keys]).map((k) => String(k || '').trim()).filter(Boolean);
    if (!list.length) return {};
    const now = this.nowMs();
    return this._run(async () => {
      const state = await this._readFromDisk();
      for (const key of list) state.reminded[key] = now;
      for (const [key, ts] of Object.entries(state.reminded)) {
        if (now - Number(ts || 0) > REMINDED_MAX_AGE_MS) delete state.reminded[key];
      }
      await this._writeToDisk(state);
      return { ...state.reminded };
    });
  }

  async remindedSet() {
    const state = await this.load();
    return new Set(Object.keys(state.reminded || {}));
  }
}

export { normalizeTimestamp };
