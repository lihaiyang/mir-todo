/**
 * mir-todo 主进程入口：注册面板 IPC，运行每日待办摘要循环。
 */

import { homedir } from 'node:os';
import { TodoStore } from '../shared/todo-store.js';
import { resolveTodoDataDir } from '../shared/paths.js';
import { TodoController } from './controller.js';

let active = null;

function wrap(fn) {
  return async (...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };
}

/** 数据目录：`<ctx.paths.home>/.mir/mir-todo`（可由 MIR_TODO_DATA_DIR 覆盖，与 MCP 侧同一套解析）。 */
function resolveDataDir(ctx) {
  const home = ctx?.paths?.home || homedir();
  return resolveTodoDataDir({ env: process.env, home });
}

export async function activate(ctx) {
  const home = ctx?.paths?.home || homedir();
  // 任务账本在 ctx.paths.userData 下（assistant-tasks/tasks.json），缺失时对齐信息降级为不可用
  const userData = ctx?.paths?.userData || '';
  const dataDir = resolveDataDir(ctx);
  const store = new TodoStore({ dataDir });
  await store.load();

  const controller = new TodoController({
    store,
    userData,
    emit: (event) => ctx.assistant.emitEvent(event),
    logger: ctx.logger
  });

  active = { store, controller, ctx, dataDir };

  const pushState = async () => {
    try {
      const state = await controller.getState();
      ctx.ipc.send('todo:changed', state);
    } catch {
      // 渲染层可能已销毁
    }
  };

  ctx.ipc.registerHandler(
    'todo:state',
    wrap(async (params = {}) => controller.getState({ force: params?.force === true }))
  );

  ctx.ipc.registerHandler(
    'todo:add',
    wrap(async (input = {}) => {
      const res = await store.add({ text: input.text, dueDate: input.dueDate ?? null, tags: input.tags });
      await pushState();
      return { todo: res.todo, state: await controller.getState() };
    })
  );

  ctx.ipc.registerHandler(
    'todo:toggle',
    wrap(async (input = {}) => {
      const id = typeof input === 'string' ? input : input?.id;
      const done = typeof input === 'string' ? true : input?.done !== false;
      const res = await store.setDone(id, done);
      await pushState();
      return { todo: res.todo, changed: res.changed, state: await controller.getState() };
    })
  );

  ctx.ipc.registerHandler(
    'todo:remove',
    wrap(async (id) => {
      const res = await store.remove(id);
      await pushState();
      return { removed: res.removed, state: await controller.getState() };
    })
  );

  ctx.ipc.registerHandler(
    'todo:settings:save',
    wrap(async (patch = {}) => {
      const settings = await store.saveSettings(patch);
      await controller.tick();
      await pushState();
      return { settings, state: await controller.getState() };
    })
  );

  ctx.ipc.registerHandler(
    'todo:refresh',
    wrap(async () => {
      await controller.tick();
      return controller.getState({ force: true });
    })
  );

  controller.start();

  ctx.onDispose(() => {
    controller.stop();
    active = null;
  });

  ctx.logger?.info?.(`mir-todo main plugin activated (dataDir=${dataDir})`);
}

export async function deactivate() {
  if (active?.controller) active.controller.stop();
  active = null;
}
