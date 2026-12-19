/**
 * 只读对齐 MIR 任务账本（`ctx.paths.userData/assistant-tasks/tasks.json`）。
 *
 * 真实文件结构（已核实，2026-12 实测本机 tasks.json）：
 *   { "version": 1, "tasks": [ {
 *       taskId, goal, acceptance, kind: 'requirement'|'step', stage,
 *       parentTaskId, targetFiles, status, waitingOn,
 *       executorAgentId, executorSessionId, executorCwd, dependsOn,
 *       checklist, blockedReason, attention, attempt, lastTurn, resolution,
 *       failure, recoveryCount, revision, history,
 *       createdAt: <ms 数字>, updatedAt: <ms 数字>, closedAt: <ms 数字|null>,
 *       relatedTaskIds
 *   } ] }
 *
 * 本插件**只读**它，绝不写回。字段缺失 / 文件不存在都不得抛错。
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dayKey } from './todo-model.js';

/** 账本里仍在进行中的状态（done / failed / cancelled 之外）。 */
export const ACTIVE_STATUSES = ['working', 'open', 'blocked', 'paused'];
/** 「执行中」的状态。 */
export const WORKING_STATUS = 'working';
/** 账本里表示关闭的状态。 */
export const CLOSED_STATUSES = ['done', 'failed', 'cancelled'];

const ACTIVE_PREVIEW_MAX = 5;
const GOAL_PREVIEW_MAX = 120;

export function taskLedgerPath(userData) {
  return join(String(userData || ''), 'assistant-tasks', 'tasks.json');
}

function toMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const n = Number(value);
  if (Number.isFinite(n)) return n;
  const ts = Date.parse(String(value));
  return Number.isNaN(ts) ? null : ts;
}

function goalPreview(goal) {
  const flat = String(goal ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= GOAL_PREVIEW_MAX) return flat;
  return `${flat.slice(0, GOAL_PREVIEW_MAX - 1)}…`;
}

/**
 * 纯函数：把 tasks.json 的原始对象汇总成面板 / 摘要要用的对齐信息。
 * @returns {{ ok: boolean, total: number, activeCount: number, workingCount: number,
 *             openCount: number, doneToday: number, activeTasks: Array<object>,
 *             date: string, error?: string }}
 */
export function summarizeTaskLedger(raw, now = Date.now()) {
  const today = dayKey(now);
  const list = Array.isArray(raw?.tasks) ? raw.tasks : Array.isArray(raw) ? raw : null;
  if (!list) {
    return {
      ok: false,
      total: 0,
      activeCount: 0,
      workingCount: 0,
      openCount: 0,
      doneToday: 0,
      activeTasks: [],
      date: today,
      error: '任务账本格式不认识（缺少 tasks 数组）'
    };
  }

  let activeCount = 0;
  let workingCount = 0;
  let openCount = 0;
  let doneToday = 0;
  const active = [];

  for (const task of list) {
    if (!task || typeof task !== 'object') continue;
    const status = String(task.status ?? '').trim();
    if (!CLOSED_STATUSES.includes(status)) {
      activeCount += 1;
      if (status === WORKING_STATUS) workingCount += 1;
      if (status === 'open') openCount += 1;
      active.push({
        taskId: String(task.taskId ?? ''),
        goal: goalPreview(task.goal),
        status,
        stage: String(task.stage ?? ''),
        updatedAt: toMs(task.updatedAt)
      });
    } else if (status === 'done') {
      const closedAt = toMs(task.closedAt);
      if (closedAt !== null && dayKey(closedAt) === today) doneToday += 1;
    }
  }

  // 最近更新的进行中任务排前面
  active.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.taskId.localeCompare(b.taskId));

  return {
    ok: true,
    total: list.length,
    activeCount,
    workingCount,
    openCount,
    doneToday,
    activeTasks: active.slice(0, ACTIVE_PREVIEW_MAX),
    date: today
  };
}

function emptyAlignment(now, error) {
  return {
    ok: false,
    total: 0,
    activeCount: 0,
    workingCount: 0,
    openCount: 0,
    doneToday: 0,
    activeTasks: [],
    date: dayKey(now),
    error
  };
}

/**
 * 读账本并对齐（只读；文件缺失/损坏都返回 `{ ok:false, error }`，绝不抛）。
 * @param {{ userData: string, now?: number }} opts
 */
export async function readTaskAlignment({ userData, now = Date.now() } = {}) {
  if (!userData) return emptyAlignment(now, '缺少 userData 路径');
  const file = taskLedgerPath(userData);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return emptyAlignment(now, '还没有任务账本');
    return emptyAlignment(now, err?.message || String(err));
  }
  try {
    return summarizeTaskLedger(JSON.parse(text), now);
  } catch (err) {
    return emptyAlignment(now, `任务账本解析失败：${err?.message || String(err)}`);
  }
}
