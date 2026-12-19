import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { homedir } from 'node:os';
import { TodoStore } from '../shared/todo-store.js';
import { buildTodoTools } from '../shared/todo-tools.js';
import { resolveTodoDataDir } from '../shared/paths.js';
import { LIST_FILTERS } from '../shared/todo-model.js';

function textResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(err) {
  const msg = err?.message || String(err);
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: msg }, null, 2) }] };
}

export function createTodoMcpServer({ dataDir, home = homedir(), store: customStore } = {}) {
  const resolvedDataDir = dataDir || resolveTodoDataDir({ env: process.env, home });
  const store = customStore || new TodoStore({ dataDir: resolvedDataDir });
  const tools = buildTodoTools({ store });

  const server = new McpServer({ name: 'mir-todo', version: '0.1.0' });

  server.tool(
    'todo_add',
    '新增一条个人待办（写入 ~/.mir/mir-todo/todos.json）。dueDate 可选：YYYY-MM-DD，或 today / tomorrow（缺省无到期日）。',
    {
      text: z.string().describe('待办文本（必填，一句话）'),
      dueDate: z.string().optional().describe('可选：到期日 YYYY-MM-DD，或 today / tomorrow'),
      tags: z.array(z.string()).optional().describe('可选：标签数组')
    },
    async ({ text, dueDate, tags }) => {
      try {
        return textResult(await tools.todo_add({ text, dueDate, tags }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'todo_list',
    '列出待办，按「逾期 > 今日到期 > 其余未完成 > 已完成」排序。filter 可选：open（默认，全部未完成）/ today（今日到期）/ overdue（逾期）/ done（已完成）/ all（全部）。返回 counts（overdue/today/open/done/total/pending）。',
    {
      filter: z.enum(LIST_FILTERS).default('open').describe('过滤：open(默认) | today | overdue | done | all')
    },
    async ({ filter }) => {
      try {
        return textResult(await tools.todo_list({ filter }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'todo_done',
    '把一条待办标记为已完成（记录 doneAt）。id 从 todo_list / todo_add 的返回里取。',
    {
      id: z.string().describe('待办 id，形如 t_mxt4xxab12')
    },
    async ({ id }) => {
      try {
        return textResult(await tools.todo_done({ id }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'todo_remove',
    '删除一条待办（真删除，不可恢复；只是做完了请用 todo_done）。',
    {
      id: z.string().describe('要删除的待办 id')
    },
    async ({ id }) => {
      try {
        return textResult(await tools.todo_remove({ id }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return { server, store, dataDir: resolvedDataDir };
}

async function main() {
  const argDir = process.argv.find((arg) => arg.startsWith('--data-dir='))?.slice('--data-dir='.length);
  const { server } = createTodoMcpServer(argDir ? { dataDir: argDir } : {});
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntry = (() => {
  try {
    const argv1 = process.argv[1] || '';
    return argv1.endsWith('mcp-server.js') || argv1.endsWith('server.js');
  } catch {
    return false;
  }
})();

if (isEntry) {
  main().catch((err) => {
    console.error('[mir-todo-mcp] Fatal error:', err);
    process.exit(1);
  });
}
