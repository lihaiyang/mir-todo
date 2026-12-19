/**
 * 数据目录解析：主进程与 MCP Server 共用同一份 todos.json。
 *
 * 规范目录：`~/.mir/mir-todo`（纯 JSON，用户可读可备份可 git）。
 * 可用 `MIR_TODO_DATA_DIR` 覆盖（MIR 拉起 MCP Server 时会注入 `${pluginDataDir}`），
 * 规则与 mir-note 一致：**规范目录优先**——只有「规范目录还没初始化、而传入目录已经有
 * todos.json」时才用传入的那个，这样面板（主进程）与 MCP 永远落在同一个文件上。
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';

export const TODO_FILE_NAME = 'todos.json';

export function expandHome(targetPath, home = homedir()) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) return '';
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return raw;
}

/** `~/.mir/mir-todo` */
export function canonicalTodoDir(home = homedir()) {
  return join(home, '.mir', 'mir-todo');
}

/** 该目录里是否已经有 todos.json（即已经初始化过）。 */
export function looksInitialized(dir) {
  if (!dir) return false;
  try {
    return existsSync(join(dir, TODO_FILE_NAME));
  } catch {
    return false;
  }
}

/**
 * Resolve the todo data directory.
 * @param {{ env?: Record<string, string|undefined>, home?: string, explicitDir?: string }} [opts]
 */
export function resolveTodoDataDir({ env = process.env, home = homedir(), explicitDir } = {}) {
  const canonical = canonicalTodoDir(home);
  const explicit = expandHome(explicitDir || env?.MIR_TODO_DATA_DIR, home);
  if (!explicit) return canonical;
  if (resolve(explicit) === resolve(canonical)) return canonical;
  if (looksInitialized(canonical)) return canonical;
  if (looksInitialized(explicit)) return resolve(explicit);
  return canonical;
}
