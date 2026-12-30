const TABS = [
  ['project', '项目与执行'],
  ['appearance', '外观与布局'],
  ['roles', '角色与技能'],
  ['shortcuts', '快捷键'],
];

const THEMES = [
  ['system', '跟随系统'],
  ['light', '浅色'],
  ['dark', '深色'],
];

const ROLE_ACTIONS = [
  ['library', '角色库', '查看角色职责、技能与工具', '打开'],
  ['plugins', '开发模式与插件', '选择默认工作流、导入或恢复模板', '管理'],
  ['recipe', '流程编排', '仅设置新需求的复核顺序', '管理'],
];

const SHORTCUTS = [
  ['导航', [
    ...(window.teamShortcuts || []).map(([title,key]) => [title, ['⌘',key]]),
    ['随手问', ['⌘','⇧','J']],
  ]],
  ['输入', [['发送消息',['Enter']], ['换行',['Shift','Enter']], ['提及成员',['@']], ['选择技能',['/']]]],
  ['评审', [['切换文档',['←','→']], ['关闭弹窗或取消',['Esc']]]],
];

let activeDialog = null;

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (
        k === 'className' ||
        k === 'checked' ||
        k === 'disabled' ||
        k === 'hidden' ||
        k === 'value' ||
        k === 'tabIndex'
      ) {
        node[k] = v;
      } else if (k === 'text') {
        node.textContent = v;
      } else if (k === 'dataset') {
        Object.assign(node.dataset, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, '');
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  for (const child of children.flat()) {
    if (child != null && child !== false) {
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
}

const normTheme = (v) => (v === 'light' || v === 'dark' || v === 'system' ? v : 'system');

const clampSplit = (v) => {
  const n = typeof v === 'number' ? v : Number(v);
  return v != null && v !== '' && Number.isFinite(n) ? Math.min(70, Math.max(45, Math.round(n))) : 55;
};

function row(title, desc, control) {
  return el(
    'div',
    { className: 'cp-row' },
    el(
      'div',
      { className: 'cp-row-copy' },
      el('div', { className: 'cp-row-title', text: title }),
      desc ? el('p', { className: 'cp-row-desc', text: desc }) : null,
    ),
    el('div', { className: 'cp-row-ctrl' }, control),
  );
}

// Build a support snapshot from a strict allowlist. State also contains project
// paths, private messages, session handles and untrusted tool output.
const stages = new Set(['lead', 'pm', 'design', 'approve', 'tech', 'core', 'handoff', 'ui',
  'integrate', 'qa', 'review', 'release', 'chat', 'impact', 'art']);
const tools = ['claude', 'codex', 'agy'];
const numberOrNull = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
function diagnosticJSON(data) {
  const issues = data.runs.filter(r => ['failed', 'unknown', 'stale'].includes(r.status));
  return JSON.stringify({
    format: 'relaycomb.diagnostics.v1',
    capturedAt: new Date().toISOString(),
    executionEnabled: data.execute === true,
    available: tools.filter(tool => data.available?.includes(tool)),
    waiting: numberOrNull(data.queued),
    issues: issues.map(r => ({
      // Match the seven-character reference in runInfo without sharing session IDs.
      run: typeof r.id === 'string' && /^[0-9a-f]{32}$/.test(r.id) ? r.id.slice(0, 7) : null,
      task: typeof r.task === 'string' && /^(T-[0-9]{1,10}|@team)$/.test(r.task) ? r.task : null,
      revision: numberOrNull(r.rev),
      stage: stages.has(r.stage) ? r.stage : 'custom',
      tool: tools.includes(r.tool) ? r.tool : 'unknown',
      status: r.status,
      queuedAt: numberOrNull(r.queued),
      startedAt: numberOrNull(r.started),
      endedAt: numberOrNull(r.ended),
    })),
  }, null, 2);
}

function diagnostics(getData) {
  const preview = el('pre', {
    role: 'region', 'aria-label': '诊断内容', tabIndex: 0,
    style: 'margin:0;padding:12px;max-height:30dvh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere',
  });
  const status = el('p', {className: 'cp-row-desc', role: 'status'});
  let frozen = '';
  const download = el('button', {
    type: 'button', className: 'cp-btn cp-btn-accent', text: '导出 JSON',
    onClick() {
      if (!frozen || !allowed()) return;
      const link = el('a', {download: 'relaycomb-diagnostics.json'});
      const url = URL.createObjectURL(new Blob([frozen], {type: 'application/json'}));
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  });
  const result = el('div', {hidden: true, id: 'cp-diagnostic-result'}, preview,
    row('仅保存到本机', '导出内容与上方快照一致', download));
  function allowed() {
    const data = getData();
    if (data?.writable && !data.remote && Array.isArray(data.runs)) return data;
    result.hidden = true;
    frozen = preview.textContent = '';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '预览诊断';
    status.textContent = '请回到可写的主机项目再试。';
    return null;
  }
  const toggle = el('button', {
    type: 'button', className: 'cp-btn', text: '预览诊断',
    'aria-expanded': 'false', 'aria-controls': result.id,
    onClick() {
      const data = allowed();
      if (!data) return;
      const opening = result.hidden;
      result.hidden = !opening;
      frozen = preview.textContent = opening ? diagnosticJSON(data) : '';
      toggle.setAttribute('aria-expanded', String(opening));
      toggle.textContent = opening ? '收起预览' : '预览诊断';
      status.textContent = '';
      if (opening) preview.focus();
    },
  });
  return el('div', {className: 'cp-card'},
    row('脱敏诊断', '近期异常与排队数，不含项目路径、对话及文件', toggle), status, result);
}

export function openPreferences({
  project = '',
  access = '',
  writable = false,
  canSetup = false,
  getDiagnostics,
  prefs = {},
  onChange,
  onAction,
} = {}) {
  if (activeDialog) {
    activeDialog.close();
    activeDialog.remove();
    activeDialog = null;
  }

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const isWritable = Boolean(writable);
  const projectLabel = String(project || '未选择项目');
  const accessLabel = String(access || '默认权限');

  const state = {
    theme: normTheme(prefs?.theme),
    motion: prefs?.motion !== false,
    overview: Boolean(prefs?.overview),
    split: clampSplit(prefs?.split),
  };

  let pendingAction = null;
  let closed = false;

  const dialog = el('dialog', {
    className: 'cp-dialog',
    'aria-labelledby': 'cp-title',
    dataset: { theme: state.theme, motion: state.motion ? 'on' : 'off' },
  });

  const commit = (patch) => {
    Object.assign(state, patch);
    state.theme = normTheme(state.theme);
    state.motion = Boolean(state.motion);
    state.overview = Boolean(state.overview);
    state.split = clampSplit(state.split);
    dialog.dataset.theme = state.theme;
    dialog.dataset.motion = state.motion ? 'on' : 'off';
    onChange?.({ ...state });
  };

  const triggerAction = (action) => {
    if (action === 'initialize' && !canSetup) return;
    pendingAction = action;
    dialog.close();
  };

  const tabBtns = [];
  const panels = new Map();

  const selectTab = (id, moveFocus = false) => {
    tabBtns.forEach((btn) => {
      const active = btn.dataset.tab === id;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active && moveFocus) btn.focus();
    });
    panels.forEach((panel, key) => {
      panel.hidden = key !== id;
    });
  };

  const onTabKeydown = (e) => {
    const keys = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const cur = tabBtns.indexOf(e.currentTarget);
    let next = cur;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (cur + 1) % tabBtns.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (cur - 1 + tabBtns.length) % tabBtns.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabBtns.length - 1;
    selectTab(tabBtns[next].dataset.tab, true);
  };

  const nav = el(
    'nav',
    { className: 'cp-nav', role: 'tablist', 'aria-label': '设置分类' },
    TABS.map(([id, label], i) => {
      const btn = el('button', {
        type: 'button',
        className: 'cp-tab',
        id: `cp-tab-${id}`,
        role: 'tab',
        'aria-controls': `cp-panel-${id}`,
        'aria-selected': String(i === 0),
        tabIndex: i === 0 ? 0 : -1,
        dataset: { tab: id },
        text: label,
        onClick: () => selectTab(id),
        onKeydown: onTabKeydown,
      });
      tabBtns.push(btn);
      return btn;
    }),
  );

  // 1. 项目与执行
  const projectPanel = el(
    'section',
    { className: 'cp-panel', id: 'cp-panel-project', role: 'tabpanel', 'aria-labelledby': 'cp-tab-project' },
    el('h3', { className: 'cp-heading', text: '项目与执行' }),
    el(
      'div',
      { className: 'cp-card' },
      row(
        '当前项目',
        '当前会话绑定的工作区路径或名称',
        el('span', { className: 'cp-value', title: projectLabel, text: projectLabel }),
      ),
      row(
        '执行权限',
        '当前工作区访问策略与写入状态',
        el(
          'div',
          { className: 'cp-inline' },
          el('span', { className: 'cp-value', title: accessLabel, text: accessLabel }),
          el('span', {
            className: 'cp-badge',
            dataset: { tone: isWritable ? 'ok' : 'muted' },
            text: isWritable ? '可写' : '只读',
          }),
        ),
      ),
    ),
    el('p', { className: 'cp-note', text: '本机项目可点播放键开启调用，远程权限由主机授权' }),
    el(
      'div',
      { className: 'cp-card' },
      row(
        '项目初始化检查',
        canSetup ? '检查本地仓库与可选发布服务' : '请在可写的主机项目中检查',
        el('button', {
          type: 'button',
          className: 'cp-btn cp-btn-accent',
          disabled: !canSetup,
          text: '运行检查',
          onClick: () => triggerAction('initialize'),
        }),
      ),
    ),
    canSetup && getDiagnostics ? diagnostics(getDiagnostics) : null,
  );

  // 2. 外观与布局
  const splitOut = el('output', { className: 'cp-range-val', text: `${state.split}%` });
  const splitInput = el('input', {
    type: 'range',
    className: 'cp-range',
    min: 45,
    max: 70,
    step: 1,
    value: state.split,
    'aria-label': '分栏宽度比例',
    onInput: (e) => {
      const val = clampSplit(e.target.value);
      splitOut.textContent = `${val}%`;
      commit({ split: val });
    },
  });

  const themeSeg = el(
    'div',
    { className: 'cp-seg', role: 'radiogroup', 'aria-label': '外观主题' },
    THEMES.map(([val, label]) =>
      el(
        'label',
        { className: 'cp-seg-item' },
        el('input', {
          type: 'radio',
          name: 'cp-theme',
          value: val,
          checked: state.theme === val,
          onChange: () => commit({ theme: val }),
        }),
        el('span', { text: label }),
      ),
    ),
  );

  const appearancePanel = el(
    'section',
    {
      className: 'cp-panel',
      id: 'cp-panel-appearance',
      role: 'tabpanel',
      'aria-labelledby': 'cp-tab-appearance',
      hidden: true,
    },
    el('h3', { className: 'cp-heading', text: '外观与布局' }),
    el(
      'div',
      { className: 'cp-card' },
      row('主题外观', '切换浅色、深色或跟随系统', themeSeg),
      row(
        '界面动效',
        '开启窗口与状态切换的平滑过渡',
        el('input', {
          type: 'checkbox',
          role: 'switch',
          className: 'cp-switch',
          'aria-label': '界面动效',
          checked: state.motion,
          onChange: (e) => commit({ motion: e.target.checked }),
        }),
      ),
    ),
    el(
      'div',
      { className: 'cp-card' },
      row(
        '显示任务概览',
        '显示任务概览，底部动态栏始终保留',
        el('input', {
          type: 'checkbox',
          role: 'switch',
          className: 'cp-switch',
          'aria-label': '显示任务概览',
          checked: state.overview,
          onChange: (e) => commit({ overview: e.target.checked }),
        }),
      ),
      row(
        '主副分栏比例',
        '调节主内容区占比（45%–70%）',
        el('div', { className: 'cp-range-wrap' }, splitInput, splitOut),
      ),
    ),
  );

  // 3. 角色与技能
  const rolesPanel = el(
    'section',
    {
      className: 'cp-panel',
      id: 'cp-panel-roles',
      role: 'tabpanel',
      'aria-labelledby': 'cp-tab-roles',
      hidden: true,
    },
    el('h3', { className: 'cp-heading', text: '角色与技能' }),
    el(
      'div',
      { className: 'cp-card' },
      ROLE_ACTIONS.filter(([act]) => act !== 'plugins' || (writable && Array.isArray(getDiagnostics?.().projectModes))).map(([act, title, desc, btnText]) =>
        row(
          title,
          desc,
          el('button', {
            type: 'button',
            className: 'cp-btn',
            text: btnText,
            onClick: () => triggerAction(act),
          }),
        ),
      ),
    ),
  );

  // 4. 快捷键
  const shortcutsPanel = el(
    'section',
    {
      className: 'cp-panel',
      id: 'cp-panel-shortcuts',
      role: 'tabpanel',
      'aria-labelledby': 'cp-tab-shortcuts',
      hidden: true,
    },
    el('h3', { className: 'cp-heading', text: '快捷键' }),
    SHORTCUTS.flatMap(([title, commands]) => [
      el('h4', { text:title }),
      el('div', { className: 'cp-card' }, commands.map(([label, keys]) =>
        row(
          label,
          '',
          el(
            'span',
            { className: 'cp-keys' },
            keys.flatMap((k, idx) =>
              idx
                ? [el('span', { className: 'cp-key-sep', text: '+' }), el('kbd', { text: k })]
                : [el('kbd', { text: k })],
            ),
          ),
        ),
      )),
    ]),
  );

  panels.set('project', projectPanel);
  panels.set('appearance', appearancePanel);
  panels.set('roles', rolesPanel);
  panels.set('shortcuts', shortcutsPanel);

  const shell = el(
    'div',
    { className: 'cp-shell' },
    el(
      'aside',
      { className: 'cp-sidebar' },
      el('h2', { className: 'cp-title', id: 'cp-title', text: '设置' }),
      nav,
    ),
    el(
      'div',
      { className: 'cp-main' },
      el(
        'header',
        { className: 'cp-header' },
        el('span', { className: 'cp-header-project', title: projectLabel, text: projectLabel }),
        el('button', {
          type: 'button',
          className: 'cp-close',
          'aria-label': '关闭设置',
          text: '×',
          onClick: () => dialog.close(),
        }),
      ),
      el('div', { className: 'cp-body' }, projectPanel, appearancePanel, rolesPanel, shortcutsPanel),
    ),
  );

  dialog.append(shell);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  dialog.addEventListener('close', () => {
    if (closed) return;
    closed = true;
    dialog.remove();
    if (activeDialog === dialog) activeDialog = null;
    if (pendingAction) {
      const act = pendingAction;
      pendingAction = null;
      onAction?.(act);
    } else if (prevFocus?.isConnected) {
      prevFocus.focus();
    }
  });

  document.body.append(dialog);
  activeDialog = dialog;
  dialog.showModal();
  return { close: () => dialog.close() };
}
