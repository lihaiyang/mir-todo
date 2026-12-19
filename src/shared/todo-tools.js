/**
 * 4 个 todo 工具，写成纯函数，MCP Server 与单测共用同一套行为。
 * 命名 / 参数风格与 mir-note 的 note_* 工具保持一致。
 */

import { LIST_FILTERS } from './todo-model.js';

export const TOOL_NAMES = ['todo_add', 'todo_list', 'todo_done', 'todo_remove'];

function briefTodo(todo) {
  return {
    id: todo.id,
    text: todo.text,
    done: todo.done,
    doneAt: todo.doneAt,
    dueDate: todo.dueDate,
    createdAt: todo.createdAt,
    tags: todo.tags
  };
}

export function buildTodoTools({ store } = {}) {
  if (!store) throw new Error('buildTodoTools requires a store');

  return {
    /** 新增一条待办；dueDate 可选（YYYY-MM-DD / today / tomorrow）。 */
    async todo_add({ text, dueDate, tags } = {}) {
      const clean = String(text ?? '').trim();
      if (!clean) throw new Error('todo_add 需要 text');
      const res = await store.add({ text: clean, dueDate: dueDate ?? null, tags });
      return { ok: true, todo: briefTodo(res.todo), counts: res.counts };
    },

    /** 列出待办（filter: open 默认 | today | overdue | done | all），已按 逾期>今日>其余 排序。 */
    async todo_list({ filter = 'open' } = {}) {
      const key = LIST_FILTERS.includes(filter) ? filter : 'open';
      const res = await store.list(key);
      return {
        ok: true,
        filter: key,
        count: res.todos.length,
        counts: res.counts,
        todos: res.todos.map(briefTodo)
      };
    },

    /** 标记完成。 */
    async todo_done({ id } = {}) {
      if (!id) throw new Error('todo_done 需要 id');
      const res = await store.setDone(String(id), true);
      return { ok: true, changed: res.changed, todo: briefTodo(res.todo), counts: res.counts };
    },

    /** 删除待办。 */
    async todo_remove({ id } = {}) {
      if (!id) throw new Error('todo_remove 需要 id');
      const res = await store.remove(String(id));
      return { ok: true, removed: briefTodo(res.removed), counts: res.counts };
    }
  };
}
