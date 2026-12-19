import TodoPanel from './components/TodoPanel.vue';
import { setPluginContext } from './api';
import './styles.css';

export function activate(ctx) {
  setPluginContext(ctx);

  ctx.panels.registerGlobal({
    id: 'mir-todo',
    label: '待办',
    subtitle: 'Todo',
    icon: '✅',
    order: 48,
    component: TodoPanel
  });

  if (ctx.commands?.register) {
    ctx.commands.register({
      id: 'mir-todo:open',
      label: '待办: 打开待办面板',
      run: () => {
        ctx.panels.activateGlobal('mir-todo');
      }
    });
  }

  ctx.logger?.info?.('mir-todo renderer plugin activated');
}

export function deactivate() {
  setPluginContext(null);
}
