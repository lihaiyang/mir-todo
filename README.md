# mir-todo

**个人待办清单**（MIR 插件）：一个 `todos.json` 存全部待办，侧栏「待办」面板给用户看和勾，4 个 MCP 工具给 Mirai 读写，每天定时投递一条**待办摘要**，并在面板上**只读对齐** MIR 自己的任务账本。

## 功能特性

- **存储：单文件 JSON，原子写 + 串行锁**
  - `~/.mir/mir-todo/todos.json`（可用 `MIR_TODO_DATA_DIR` 覆盖；主进程走 `ctx.paths.home`，不硬编码 home）。
  - 数据模型：`{ id, text, done, doneAt, dueDate, createdAt, tags }`
    - `id` = `t_<base36 时间>` + 2 位随机后缀（唯一性在锁内校验）
    - `dueDate` = 本地 `YYYY-MM-DD` 或 `null`；`doneAt` = ISO 时间或 `null`
  - 文件结构：`{ version, todos: [...], settings: { digestEnabled, digestTime }, reminded: { "todo:<日期>": ms } }`
  - **原子写**：同目录临时文件 `.<pid>-<ts>-<rand>.todos.tmp` → `rename`，权限 `0600`；失败清理临时文件。
  - **串行锁**：进程内 promise 链把所有「读-改-写」排队；每次写都在**锁内重新读盘**再改，所以主进程（面板）与 MCP Server（两个进程）交替写也不会用旧快照覆盖对方。
  - 容忍坏文件：JSON 解析失败时备份成 `todos.json.corrupt-<ts>` 并按空库继续（不抛错、不瘫痪插件）。
- **MCP 工具（4 个）**
  
  | 工具 | 参数 | 行为 |
  |---|---|---|
  | `todo_add` | `{ text, dueDate?, tags? }` | 新增一条待办；`dueDate` 接受 `YYYY-MM-DD` / `today` / `tomorrow`（也认「今天/明天/昨天」），非法日期报错不静默吞 |
  | `todo_list` | `{ filter? }` | `open`（默认，全部未完成）/ `today`（今日到期）/ `overdue`（逾期）/ `done`（已完成）/ `all`；返回 `counts` + 已排序 `todos` |
  | `todo_done` | `{ id }` | 标记完成（写 `doneAt`；重复标记幂等） |
  | `todo_remove` | `{ id }` | 删除（真删除，不可恢复） |

  命名与返回风格对齐 `mir-note` 的 `note_*` 工具（`{ ok: true, ... }`，出错 `{ ok:false, error }`）。
- **每日摘要（主功能）**
  - 每天在 `digestTime`（默认 **09:00**，本地时区，可在面板底部改）调
    `ctx.assistant.emitEvent({ eventType: 'todo.digest', title, body, dedupeKey, priority: 'low', replyPolicy: 'silent', payload })`。
  - 正文：`今日到期 N 条，逾期 M 条。` + 明细（**逾期在前**，每条逾期标注「逾期 K 天」，**最多 8 条**，超出追加 `… 还有 K 条未列出`）。
  - `dedupeKey = todo:<YYYY-MM-DD>`，**每自然日一条**；去重集合持久化在 `todos.json` 的 `reminded`（保留 14 天），重启后不重复。
  - **投递失败重试一次**：同一次 tick 内立即重试 1 次，仍失败不写 dedupe、下个 tick 再补发。
  - 插件自己的定时器每 30s 检查一次是否到点，不依赖 MIR 的 schedule。
- **与 MIR 任务账本对齐（只读）**
  - 读 `ctx.paths.userData/assistant-tasks/tasks.json`，**绝不写回**。
  - 真实字段（已核实）：`{ version, tasks: [{ taskId, goal, status, stage, createdAt, updatedAt, closedAt, ... }] }`
    - 「正在进行」= `status` 不属于 `done / failed / cancelled`（即 `working / open / blocked / paused`）
    - 「今日完成」= `status === 'done'` 且 `closedAt` 落在本地今天
  - 面板顶部一行：`MIR 正在进行 N 个任务 · 执行中 W · 今日完成 M 个`（账本缺失/损坏只降级成「不可用」，不影响待办本身）。
- **面板 UI（纯文字、紧凑）**
  - 全局侧栏入口：`panels.registerGlobal({ id: 'mir-todo', label: '待办', subtitle: 'Todo', icon: '✅', order: 48 })`；命令 `mir-todo:open`。
  - 顶部：快速添加输入框（**回车提交**）+ 可选到期日（date 输入）+ 添加。
  - 三个分区：**今日到期**（含逾期，逾期项标红「逾期 K 天」）/ **未完成** / **已完成**（默认折叠，点标题展开）。
  - 每条：勾选框 + 文本 + 到期标记（今天 / 明天 / MM-DD / 逾期 K 天）+ 删除（悬停才显形）。
  - 底部设置：每日摘要开关 + 提醒时间（改动即存）。
  - 无卡片、无胶囊、无笨重按钮，CSS 极简并适配 MIR 明暗主题变量。

## 存储位置

```
~/.mir/mir-todo/
└── todos.json          # 全部待办 + settings + reminded（mode 0600，原子写）
```

数据目录解析（`src/shared/paths.js`，主进程与 MCP 共用）：

- 规范目录 `~/.mir/mir-todo` **优先**；
- `MIR_TODO_DATA_DIR`（MIR 拉起 MCP 时注入 `${pluginDataDir}`）只在「规范目录还没初始化、而它已经有 `todos.json`」时才生效；
- 所以面板与 MCP 永远落在同一个文件上。

## 目录结构

```
mir-todo/
├── plugin.json / package.json / .gitignore
├── scripts/build.mjs                 vite 构建渲染层 + esbuild 打 main-main.js / mcp-server.js
├── rules/AGENTS.md                   给 Mirai 的使用规则
├── skills/todo/SKILL.md              Skill 说明
├── src/
│   ├── shared/
│   │   ├── todo-model.js             纯函数：归一化/逾期/排序/分区/摘要文案与调度
│   │   ├── todo-store.js             TodoStore：原子写 + 串行锁 + 读改写
│   │   ├── todo-tools.js             4 个工具（MCP 与单测共用）
│   │   ├── task-ledger.js            只读任务账本对齐（纯函数 summarizeTaskLedger）
│   │   └── paths.js                  数据目录解析
│   ├── main/index.js                 主进程：IPC + 调度启动
│   ├── main/controller.js            TodoController：每日摘要 tick / 对齐缓存
│   ├── mcp/server.js                 MCP Server（stdio）
│   └── renderer/                     index.js / api.js / styles.css / components/TodoPanel.vue
└── test/todo.test.mjs                node --test（30 条）
```

## 安装与构建

```bash
git clone <this-repo> mir-todo
cd mir-todo
npm install
npm run check   # node --check 全量语法检查
npm test        # node --test（30 条：分区/排序/逾期/摘要/原子写/串行锁/账本对齐/MCP 工具）
npm run build   # 产出 main.js / mir.css / main-main.js / mcp-server.js
```

构建产物（`main.js`、`main-main.js`、`mcp-server.js`、`mir.css` 及 `*.map`）与 `node_modules/` 都在 `.gitignore` 里，**不入库**，装完 `npm run build` 即可。

在 MIR 里用「插件管理 → 从本地目录 / Git 仓库安装」指向本仓库；插件 id `mir-todo`，MCP Server 名 `todo`（工具前缀 `todo_`）。

## 面板说明

| 区域 | 内容 |
|---|---|
| 顶栏 | 快速添加输入框（回车提交）+ 到期日选择 + 添加 |
| 对齐行 | `MIR 正在进行 N 个任务 · 执行中 W · 今日完成 M 个` + 计数（今日 / 逾期 / 未完成 / 已完成）+ 刷新 |
| 今日到期 | 逾期项（红字「逾期 K 天」）在前，然后是今日到期项 |
| 未完成 | 未来到期或无到期日的未完成项 |
| 已完成 | 默认折叠，点「已完成 N ▸」展开，按完成时间倒序，可取消勾选恢复 |
| 底栏 | 每日摘要开关 + 提醒时间（`time` 输入），改动即存并立即重算是否该发摘要 |

## IPC 通道（主进程）

| 通道 | 说明 |
|---|---|
| `todo:state` | 取面板状态快照（todos / settings / counts / partitions / alignment） |
| `todo:add` | 新增：`{ text, dueDate? }` |
| `todo:toggle` | `{ id, done }`：标记完成 / 取消完成 |
| `todo:remove` | 删除：`id` |
| `todo:settings:save` | 保存设置 `{ digestEnabled?, digestTime? }`（保存后立即跑一次摘要 tick） |
| `todo:refresh` | 立即 tick + 强制重读账本 |
| `todo:changed` | 主进程 → 渲染层的推送事件 |

## 踩坑记录

1. **`tasks.json` 的字段必须核实而不是猜**：它是 `{ version, tasks: [...] }`（**不是裸数组**），任务主键叫 `taskId`（不是 `id`），完成时间叫 `closedAt`（毫秒时间戳或 `null`），`kind` 也有缺失的旧记录。猜成 `id` / `completedAt` 会静默统计出 0，所以先读真实文件再写代码，并把 `summarizeTaskLedger` 写成纯函数单测。
2. **两个进程写同一个 JSON**：主进程（面板）与 MCP Server（Mirai）各自 hold 一份内存快照必然互相覆盖。解法是**锁内重新读盘 → 改 → 原子写**，进程内再加 promise 链串行锁；单测里用两个 `TodoStore` 实例交替写来验证。
3. **`Array.prototype.sort` 不能用 `rank.get(t)` 之外的稳定比较**：`partitionTodos` 里先算一次 rank 再排序（避免比较函数里反复 `dayKey()` 计算，也保证同一组内 tie-break 完全确定——否则单测会 flaky）。
4. **Vite lib 模式把样式命名成 `<package>.css`**：构建脚本里要把 `mir-todo.css` 重命名成 `mir.css`（MIR 面板加载约定），沿用 `mir-note` 的做法。
5. **MCP 工具的日期不要只认 `YYYY-MM-DD`**：Mirai 会传 `today` / `tomorrow`，归一化时把「今天 / 明天 / 昨天」也认上；非法日期直接抛错（`strictDue`），但**读盘**时遇到脏值只降级成 `null`，不丢整条待办。
6. **摘要截断优先级**：逾期比今日到期更急，8 条名额先给逾期，再给今日；被截掉的条数要明确写出来（`… 还有 K 条未列出`），否则用户会以为没事。
7. **`ctx.paths.userData` 在面板侧拿得到，在 MCP Server 侧拿不到**：账本对齐只放在主进程做，MCP 侧不碰 `tasks.json`。

## 隐私

仓库内不含任何本机绝对路径、真实用户名、邮箱、内网关键词或凭证字面量；示例路径统一写成 `~/.mir/mir-todo`。提交前请自行做一次全量扫描（本机路径前缀、用户名、邮箱域名、内网关键词、常见密钥前缀）。
