---
name: todo
description: 通过 mir-todo 插件的 MCP 工具（todo_add / todo_list / todo_done / todo_remove）管理用户的个人待办清单（~/.mir/mir-todo/todos.json）：新增、按 未完成/今日到期/逾期/已完成 列出、标记完成、删除。当用户提到待办、todo、要做的事、今日到期、逾期、提醒我做某事时使用。
---

# 待办（mir-todo）

维护用户的**个人待办清单**（`~/.mir/mir-todo/todos.json`）。用户在 MIR 侧栏「待办」面板里能直接看到、勾选、删除你写的内容。

## 工具

| 工具 | 参数 | 说明 |
|---|---|---|
| `todo_add` | `{ text, dueDate?, tags? }` | 新增一条待办。`dueDate`：`YYYY-MM-DD` 或 `today` / `tomorrow`，缺省无到期日 |
| `todo_list` | `{ filter? }` | `open`（默认，全部未完成）\| `today`（今日到期）\| `overdue`（逾期）\| `done`（已完成）\| `all`（全部）。返回 `counts` + 已排序的 `todos` |
| `todo_done` | `{ id }` | 标记完成（写 `doneAt`） |
| `todo_remove` | `{ id }` | 删除（真删除，不可恢复） |

排序：逾期 > 今日到期 > 其余未完成 > 已完成。返回的每条形如
`{ id, text, done, doneAt, dueDate, createdAt, tags }`。

## 使用要点

1. 用户说「记个待办 / 提醒我明天 X」→ `todo_add`；没说日期就别瞎填 `dueDate`。
2. 改状态/删除**必须先 `todo_list` 拿到真实 id**，不要编。
3. 只是做完了 → `todo_done`；用户明确要删掉才用 `todo_remove`。
4. 与其它去处分工：成篇资料/备忘 → `mir-note`；对 Mirai 长期成立的偏好 → `mir_remember`；要派 Worker 执行的跨会话任务 → MIR 任务账本（`mir_task`）。
5. 每日摘要由插件自己在 `digestTime`（默认 09:00）投递 `todo.digest`（`dedupeKey = todo:<YYYY-MM-DD>`，`priority: low`，`replyPolicy: silent`）；当天已播报过的数字不要重复念。
