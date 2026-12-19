# MIR Todo Plugin Rules

你当前已启用 `mir-todo` 插件及其内置 MCP Server（`plugin:mir-todo:todo`，工具：`todo_add` / `todo_list` / `todo_done` / `todo_remove`）。

它维护用户的**个人待办清单**（`~/.mir/mir-todo/todos.json`，一个文件全量 JSON）。用户在 MIR 侧栏「待办」面板里直接看、勾选、删除。

## 1. 什么时候用

- 用户说「记个待办 / 加一条 todo / 提醒我明天做 X / 别忘了 X」→ `todo_add(text, dueDate?)`。
- 用户问「我还有哪些待办 / 今天要做什么 / 有没有逾期的」→ `todo_list(filter)`（`open` 默认全部未完成 / `today` 今日到期 / `overdue` 逾期 / `done` 已完成 / `all` 全部）。
- 用户说「X 做完了 / 把 X 划掉」→ 先 `todo_list` 找到对应 id，再 `todo_done(id)`。
- 用户说「删掉 X 这条待办」→ `todo_remove(id)`（**真删除、不可恢复**；只是做完了请用 `todo_done`，不要用 remove）。

## 2. 用法约定

1. **dueDate 只写日期**：`YYYY-MM-DD`，或 `today` / `tomorrow`（也认「今天 / 明天 / 昨天」）。用户没说截止时间就**不要瞎填**，传空即无到期日。
2. **先查再改**：`todo_done` / `todo_remove` 都需要 id，**不要凭印象编 id**，一律先 `todo_list` 拿。
3. **一条一件事**：`text` 用一句话说清（「给张三回邮件」而不是「邮件」）；不要把整段计划塞进一条。
4. **区分去处**：
   - 用户可见、要打勾/删除的**待办事项** → 本插件（`todo_*`）。
   - 用户可见的**成篇资料/结论/备忘** → `mir-note`（`note_*`）。
   - 对 Mirai 长期成立的**偏好/约定/环境事实** → `mir_remember`。
   - **跨会话的执行任务**（要派 Worker、有验收标准的）→ MIR 任务账本（`mir_task`），不是这里的待办。
5. **每日摘要**：插件每天在 `digestTime`（默认 09:00，可在面板底部改）自己 `emitEvent` 一条 `todo.digest`（`dedupeKey = todo:<YYYY-MM-DD>`，`priority: low`，`replyPolicy: silent`，每自然日仅一条）。你在会话里已经看到当天摘要时**不要**再重复播报同样的数字。

## 3. 任务账本对齐（只读）

面板顶部会显示「MIR 正在进行 N 个任务 · 今日完成 M 个」，数据来自 MIR 自己的任务账本（`<userData>/assistant-tasks/tasks.json`）。**本插件只读它、绝不写它**；要改任务状态请用 `mir_task`，不要试图通过本插件改账本。

## 4. 绝不记录的内容

- 密码、密钥、token、授权码、私钥、带凭证的连接串。
- 用户没有同意公开的私人敏感信息。
