<template>
  <div class="mt-root">
    <header class="mt-bar">
      <input
        ref="addEl"
        v-model="draftText"
        class="mt-field mt-add"
        type="text"
        placeholder="添加待办…（回车提交）"
        @keydown.enter="addTodo"
      />
      <input v-model="draftDue" class="mt-field mt-date" type="date" title="到期日（可选）" />
      <button class="mt-link" type="button" :disabled="adding || !draftText.trim()" @click="addTodo">添加</button>
    </header>

    <div class="mt-align">
      <span class="mt-align-text">{{ alignLine }}</span>
      <span class="mt-spacer"></span>
      <span v-if="counts.total" class="mt-dim">今日 {{ counts.today }} · 逾期 {{ counts.overdue }} · 未完成 {{ counts.pending }} · 已完成 {{ counts.done }}</span>
      <button class="mt-link" type="button" @click="refresh">刷新</button>
    </div>

    <div class="mt-body">
      <section class="mt-sec">
        <div class="mt-sec-head">今日到期</div>
        <div v-for="t in todaySection" :key="t.id" class="mt-row">
          <input class="mt-check" type="checkbox" :checked="false" :disabled="busyId === t.id" @change="toggle(t)" />
          <span class="mt-text">{{ t.text }}</span>
          <span class="mt-due" :class="t._overdue ? 'mt-due-overdue' : 'mt-due-today'">{{ dueMark(t) }}</span>
          <button class="mt-del" type="button" @click="remove(t)">删除</button>
        </div>
        <div v-if="!todaySection.length" class="mt-empty">今天没有到期或逾期的待办。</div>
      </section>

      <section class="mt-sec">
        <div class="mt-sec-head">未完成</div>
        <div v-for="t in openSection" :key="t.id" class="mt-row">
          <input class="mt-check" type="checkbox" :checked="false" :disabled="busyId === t.id" @change="toggle(t)" />
          <span class="mt-text">{{ t.text }}</span>
          <span v-if="t.dueDate" class="mt-due">{{ dueMark(t) }}</span>
          <button class="mt-del" type="button" @click="remove(t)">删除</button>
        </div>
        <div v-if="!openSection.length" class="mt-empty">没有其它未完成待办。</div>
      </section>

      <section class="mt-sec">
        <div class="mt-sec-head">
          <button class="mt-fold" type="button" @click="showDone = !showDone">
            已完成 {{ doneSection.length }} {{ showDone ? '▾' : '▸' }}
          </button>
        </div>
        <template v-if="showDone">
          <div v-for="t in doneSection" :key="t.id" class="mt-row mt-row-done">
            <input class="mt-check" type="checkbox" :checked="true" :disabled="busyId === t.id" @change="toggle(t, false)" />
            <span class="mt-text">{{ t.text }}</span>
            <span class="mt-due">{{ doneMark(t) }}</span>
            <button class="mt-del" type="button" @click="remove(t)">删除</button>
          </div>
          <div v-if="!doneSection.length" class="mt-empty">还没有完成的待办。</div>
        </template>
      </section>
    </div>

    <footer class="mt-foot">
      <label class="mt-opt">
        <input type="checkbox" v-model="form.digestEnabled" @change="saveSettings" />
        每日摘要
      </label>
      <input
        v-model="form.digestTime"
        class="mt-field mt-time"
        type="time"
        :disabled="!form.digestEnabled"
        @change="saveSettings"
      />
      <span class="mt-dim">{{ digestHint }}</span>
    </footer>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { invoke, notify, onChannel } from '../api';
import { overdueDays, isOverdue, dayKey } from '../../shared/todo-model.js';

const state = ref({
  todos: [],
  settings: { digestEnabled: true, digestTime: '09:00' },
  counts: { overdue: 0, today: 0, open: 0, done: 0, total: 0, pending: 0 },
  partitions: { overdue: [], today: [], open: [], done: [] },
  alignment: { ok: false, text: '' },
  lastDigestAt: null,
  lastDigestKey: null,
  error: null,
  now: Date.now()
});

const draftText = ref('');
const draftDue = ref('');
const adding = ref(false);
const busyId = ref(null);
const showDone = ref(false);
const addEl = ref(null);
const form = reactive({ digestEnabled: true, digestTime: '09:00' });

let offChanged = null;

const counts = computed(() => state.value.counts || { overdue: 0, today: 0, open: 0, done: 0, total: 0, pending: 0 });

const todaySection = computed(() => {
  const now = state.value.now || Date.now();
  const { overdue = [], today = [] } = state.value.partitions || {};
  return [...overdue.map((t) => ({ ...t, _overdue: true })), ...today.map((t) => ({ ...t, _overdue: false }))];
});

const openSection = computed(() => (state.value.partitions || {}).open || []);
const doneSection = computed(() => (state.value.partitions || {}).done || []);

const alignLine = computed(() => {
  const a = state.value.alignment;
  if (!a) return '';
  return a.text || (a.ok === false ? `MIR 任务账本不可用：${a.error || '未知原因'}` : '');
});

const digestHint = computed(() => {
  if (!state.value.settings?.digestEnabled) return '每日摘要已关闭';
  if (state.value.lastDigestKey) return `上次投递 ${state.value.lastDigestKey.replace('todo:', '')}`;
  return `每天 ${state.value.settings?.digestTime || '09:00'} 投递`;
});

function dueMark(t) {
  const now = state.value.now || Date.now();
  if (isOverdue(t, now)) return `逾期 ${overdueDays(t, now)} 天`;
  if (t.dueDate === dayKey(now)) return '今天';
  if (!t.dueDate) return '';
  const today = dayKey(now);
  const tomorrow = dayKey(now + 24 * 60 * 60 * 1000);
  if (t.dueDate === tomorrow) return '明天';
  return t.dueDate.slice(5);
}

function doneMark(t) {
  const iso = t.doneAt || '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} 完成`;
}

function applyState(next) {
  if (!next) return;
  state.value = next;
  if (next.settings) {
    form.digestEnabled = next.settings.digestEnabled !== false;
    form.digestTime = next.settings.digestTime || '09:00';
  }
}

async function refresh() {
  try {
    applyState(await invoke('todo:refresh'));
  } catch (err) {
    notify(`待办刷新失败：${err?.message || err}`, 'error');
  }
}

async function addTodo() {
  const text = draftText.value.trim();
  if (!text || adding.value) return;
  adding.value = true;
  try {
    const res = await invoke('todo:add', { text, dueDate: draftDue.value || null });
    draftText.value = '';
    draftDue.value = '';
    applyState(res?.state);
  } catch (err) {
    notify(`添加失败：${err?.message || err}`, 'error');
  } finally {
    adding.value = false;
    addEl.value?.focus?.();
  }
}

async function toggle(t, done = true) {
  if (busyId.value) return;
  busyId.value = t.id;
  try {
    const res = await invoke('todo:toggle', { id: t.id, done });
    applyState(res?.state);
  } catch (err) {
    notify(`更新失败：${err?.message || err}`, 'error');
  } finally {
    busyId.value = null;
  }
}

async function remove(t) {
  if (busyId.value) return;
  busyId.value = t.id;
  try {
    const res = await invoke('todo:remove', t.id);
    applyState(res?.state);
  } catch (err) {
    notify(`删除失败：${err?.message || err}`, 'error');
  } finally {
    busyId.value = null;
  }
}

async function saveSettings() {
  try {
    const res = await invoke('todo:settings:save', {
      digestEnabled: form.digestEnabled,
      digestTime: form.digestTime
    });
    applyState(res?.state);
  } catch (err) {
    notify(`保存设置失败：${err?.message || err}`, 'error');
  }
}

onMounted(async () => {
  try {
    applyState(await invoke('todo:state'));
  } catch (err) {
    notify(`加载待办失败：${err?.message || err}`, 'error');
  }
  offChanged = onChannel('todo:changed', (next) => applyState(next));
});

onUnmounted(() => {
  try {
    offChanged?.();
  } catch {
    // ignore
  }
});
</script>
