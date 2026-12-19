/**
 * TodoController：每日摘要调度（幂等、失败重试）+ 任务账本对齐信息缓存。
 * 不依赖 Electron，emit / now / readAlignment 全部可注入，方便单测。
 */

import { isDigestDue, digestDedupeKey, buildDigestPayload, alignmentText } from '../shared/todo-model.js';
import { readTaskAlignment } from '../shared/task-ledger.js';

const TICK_MS = 30 * 1000;
/** 同一次 tick 内投递失败立即重试 1 次。 */
const EMIT_MAX_ATTEMPTS = 2;
/** 账本对齐信息缓存时长（tasks.json 可能几百 KB，不每个 tick 都读）。 */
const ALIGNMENT_TTL_MS = 15 * 1000;

export class TodoController {
  constructor({ store, emit, logger, now, userData, readAlignment } = {}) {
    this.store = store;
    this.emit = typeof emit === 'function' ? emit : async () => ({ ok: true });
    this.logger = logger || console;
    this.nowFn = typeof now === 'function' ? now : () => Date.now();
    this.userData = userData || '';
    this.readAlignment =
      typeof readAlignment === 'function'
        ? readAlignment
        : (nowMs) => readTaskAlignment({ userData: this.userData, now: nowMs });

    this.tickTimer = null;
    this.alignmentCache = null;
    this.alignmentAt = 0;
    this.lastDigestAt = null;
    this.lastDigestKey = null;
    this.lastError = null;
  }

  nowMs() {
    const value = this.nowFn();
    return value instanceof Date ? value.getTime() : Number(value);
  }

  start() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    this.tickTimer.unref?.();
    void this.tick();
  }

  stop() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  /** 单次投递 + 失败立即重试 1 次（共 EMIT_MAX_ATTEMPTS 次）。 */
  async emitWithRetry(payload) {
    let lastError = null;
    for (let attempt = 1; attempt <= EMIT_MAX_ATTEMPTS; attempt += 1) {
      try {
        const res = await this.emit(payload);
        if (!res || res.ok !== false) return { ok: true, attempts: attempt, res };
        lastError = res.error || res.reason || res.decision || '投递被拒绝';
      } catch (err) {
        lastError = err?.message || String(err);
      }
    }
    return { ok: false, attempts: EMIT_MAX_ATTEMPTS, error: lastError };
  }

  /**
   * 每日摘要：每天一条（dedupeKey = todo:<YYYY-MM-DD>），成功才写 dedupe。
   * 幂等：同一天第二次调用不会再发。
   */
  async tick() {
    const now = this.nowMs();
    const state = await this.store.load();
    const key = digestDedupeKey(new Date(now));
    const due = isDigestDue(state.settings, {
      now,
      reminded: new Set(Object.keys(state.reminded || {})),
      dedupeKey: key
    });
    if (!due) return { fired: [], digestCount: 0, error: null };

    const payload = buildDigestPayload({ todos: state.todos, date: new Date(now), now });
    const result = await this.emitWithRetry(payload);
    if (!result.ok) {
      this.lastError = `摘要投递失败 ${payload.dedupeKey}: ${result.error}`;
      this.logger?.warn?.(`[mir-todo] ${this.lastError}（已重试 ${result.attempts} 次）`);
      return { fired: [], digestCount: 0, error: this.lastError };
    }
    await this.store.markReminded([payload.dedupeKey]);
    this.lastDigestAt = now;
    this.lastDigestKey = payload.dedupeKey;
    this.lastError = null;
    return { fired: [payload.dedupeKey], digestCount: 1, payload, error: null };
  }

  /** 账本对齐（带 TTL 缓存；force 强制重读）。 */
  async getAlignment({ force = false } = {}) {
    const now = this.nowMs();
    if (!force && this.alignmentCache && now - this.alignmentAt < ALIGNMENT_TTL_MS) {
      return { ...this.alignmentCache, text: alignmentText(this.alignmentCache) };
    }
    let alignment;
    try {
      alignment = await this.readAlignment(now);
    } catch (err) {
      alignment = { ok: false, error: err?.message || String(err) };
    }
    this.alignmentCache = alignment;
    this.alignmentAt = now;
    return { ...alignment, text: alignmentText(alignment) };
  }

  /** 面板消费的状态快照。 */
  async getState({ force = false } = {}) {
    const now = this.nowMs();
    const [state, alignment] = await Promise.all([this.store.getState(), this.getAlignment({ force })]);
    const { partitions, ...rest } = state;
    return {
      todos: rest.todos,
      settings: rest.settings,
      counts: rest.counts,
      partitions: {
        overdue: partitions.overdue,
        today: partitions.today,
        open: partitions.open,
        done: partitions.done
      },
      alignment,
      lastDigestAt: this.lastDigestAt,
      lastDigestKey: this.lastDigestKey,
      error: this.lastError,
      now
    };
  }
}
