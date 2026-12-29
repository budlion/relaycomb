import { laneEvidence } from './lanes.js';
import { createViewer } from './viewer.js';
import { openPreferences } from './preferences.js';
import { bindDelivery } from './delivery.js';
const $ = (s) => document.querySelector(s);
const examples = [
  ['requirement.md', '需求说明', 'Markdown', 'md'],
  ['review.pdf', '评审稿', 'PDF', 'pdf'],
  ['shelf.png', '书架设计', 'PNG', 'image'],
  ['page.html', '书架原型', '交互页面', 'page'],
  ['report.html', '验收报告', 'HTML', 'html'],
];
const storeKey = 'relaycomb.team.preferences.v1';
function readPrefs() {
  let p = {};
  try {
    p = window.teamPreferences || JSON.parse(localStorage.getItem(storeKey) || '{}');
  } catch {}
  return {
    theme: ['light', 'dark'].includes(p?.theme) ? p.theme : 'system',
    split: Math.min(70, Math.max(45, Number(p?.split) || 65)),
    motion: p?.motion !== false,
    overview: p?.overview !== false,
  };
}
export function createWorkspace({
  ic,
  svg,
  esc,
  btn,
  tiny,
  titles,
  statuses,
  task,
  active,
  who,
  focus,
  flash,
  explain,
  stepNow,
  taskProgress,
  peopleFor,
  memberStatus,
  getData,
  getTab,
  navigate,
  openSetup,
  openLibrary,
  localOwner,
  quickAsk,
  importSuggestion,
}) {
  const shell = $('.shell'),
    log = $('#conversation'),
    panel = $('#overview'),
    lens = $('#lens'),
    divider = $('#divider');
  let prefs = readPrefs(),
    scope,
    access = '',
    artifacts = [],
    lastLog = '',
    lastPanel = '',
    legacy = false;
  try {
    legacy = localStorage.getItem('team.layout') === 'classic';
  } catch {}
  function apply(p, save = false) {
    prefs = { ...p };
    document.documentElement.style.colorScheme = p.theme === 'system' ? 'light dark' : p.theme;
    document.documentElement.classList.toggle('quiet', !p.motion);
    shell.style.setProperty('--talk', p.split + '%');
    divider.setAttribute('aria-valuenow', p.split);
    if (save) {
      try {
        localStorage.setItem(storeKey, JSON.stringify(p));
      } catch {}
      window.webkit?.messageHandlers?.teamPreferences?.postMessage(p);
    }
  }
  apply(prefs);
  function overview(show) {
    panel.hidden = !show;
    shell.classList.toggle('overview-open', show);
    $('#top [data-desk=overview]')?.setAttribute('aria-expanded', String(show));
  }
  function dismiss() {
    shell.classList.remove('inspecting', 'expanded');
    overview(false);
  }
  function chat() {
    shell.classList.remove('show-work', 'solo');
    dismiss();
  }
  function inspect() {
    if (legacy) return;
    viewer.graph();
    overview(false);
    shell.classList.add('show-work', 'inspecting');
  }
  function graph() {
    dismiss();
    if (getTab() !== 'graph') navigate('graph');
  }
  function quote({ title, text }, review = false) {
    const input = $('#dock textarea');
    if (!getData().writable || !input || input.readOnly || $('#dock [data-command=apply]'))
      return flash('请先完成当前确认，或检查写入权限。');
    // Keep quoted file content out of the command recipient syntax.
    const literal = (s) => s.replace(/@/g, '＠');
    const excerpt = literal(String(text || '').trim());
    title = literal(title.replace(/[\r\n]/g, ' '));
    const prefix = review
      ? (input.value ? '' : '@设计师 ') +
        (excerpt ? '请评审以下内容并列出问题和建议。' : '请给出评审清单。仅引用文件名，未附文件内容。')
      : '';
    const value =
      (input.value ? '\n' : '') + prefix + '【' + title + '】' + (excerpt ? '\n' + excerpt : '') + '\n';
    if (Array.from(input.value + value).length > 900) return flash('引用过长，请选择较短的段落。');
    chat();
    input.value += value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }
  let pendingExample;
  async function openExample(index) {
    const item = examples[index];
    if (getData().preview !== 'sample' || !item) return;
    pendingExample?.abort();
    const [name, title, , kind] = item;
    const id = 'example:' + name;
    if (viewer.activate(id)) return;
    const request = (pendingExample = new AbortController());
    const taskScope = scope;
    try {
      const response = await fetch('/examples/' + name, { signal: request.signal, credentials: 'omit' });
      if (!response.ok) throw Error();
      const binary = kind === 'pdf' || kind === 'image';
      const body = binary ? { file: new File([await response.blob()], name) } : { text: await response.text() };
      if (taskScope !== scope || request.signal.aborted || legacy) return;
      viewer.open({ id, title: title + name.slice(name.lastIndexOf('.')), kind, ...body });
    } catch {
      if (!request.signal.aborted) flash('示例载入失败，请重新打开。');
    } finally {
      if (pendingExample === request) pendingExample = null;
    }
  }
  function localFiles() {
    const el = panel.querySelector('.local-files');
    if (!el) return;
    const list = Array.from($('#tabs').querySelectorAll('[data-local]'));
    el.innerHTML = list.length
      ? '<h4>本地预览</h4>' +
        list
          .map((b, i) =>
            action('local:' + i, ic('page', 15) + '<span>' + esc(b.textContent) + '</span>' + ic('next', 13)),
          )
          .join('')
      : '';
  }
  const viewer = createViewer({
    onFiles: localFiles,
    onOpen: () => {
      shell.classList.remove('inspecting', 'expanded');
      if (innerWidth < 1100) overview(false);
      shell.classList.add('show-work');
    },
    tabs: $('#tabs'),
    view: $('#viewer'),
    onGraph: graph,
    onQuote: quote,
  });
  const action = (id, body, title = '') =>
    `<button type="button" data-desk="${id}" ${title ? 'aria-label="' + esc(title) + '" title="' + esc(title) + '"' : ''}>${body}</button>`;
  $('#workbar').insertAdjacentHTML(
    'beforeend',
    action('members', ic('group'), '成员与节点') +
      action('solo', ic('expand'), '切换专注查看') +
      action('chat', ic('chat'), '返回对话'),
  );
  function preferences() {
    openPreferences({
      project: getData().project,
      access,
      writable: getData().writable,
      canSetup: localOwner(),
      prefs: { ...prefs },
      onChange(p) {
        const changed = p.overview !== prefs.overview;
        apply(p, true);
        if (changed && !legacy) overview(p.overview);
      },
      onAction(op) {
        if (op === 'initialize' && localOwner()) return openSetup();
        if (op === 'library') return openLibrary();
        if (['recipe', 'history'].includes(op)) {
          dismiss();
          viewer.graph();
          shell.classList.add('show-work');
          navigate(op);
        }
      },
    });
  }
  function layout() {
    shell.classList.toggle('workbench', !legacy);
    document.body.classList.toggle('modern', !legacy);
    if (!legacy) overview(prefs.overview && innerWidth >= 1100);
  }
  layout();
  // Snoozing only folds the local prompt. Never mutate the task or its scheduler.
  const snoozed = new Set();
  function reviewActions(t) {
    const toggle = (label) => action('snooze', ic('clock', 14) + '<span>' + label + '</span>', label);
    const controls = snoozed.has(scope)
      ? toggle('恢复提醒') + '<small>方案仍待批准</small>'
      : btn('approve', ic('check', 14) + '批准', 'desk-approve', '批准 r' + t.rev) +
        action('followup', ic('chat', 14) + '<span>追问</span>', '追问') +
        toggle('暂缓') +
        '<small>' + (t.auto ? '批准后自动推进' : '批准后手动领取') + '</small>';
    return '<div class="desk-review">' + controls + '</div>';
  }
  function readTask(t, d) {
    const current = t || d.discussion;
    const docs = Object.entries(t?.done || {})
      .filter(([, v]) => v.text)
      .map(([k, v]) => ({
        id: JSON.stringify([scope, k, v.rev, v.run]),
        label: titles[k] || k,
        revision: v.rev || t.rev,
        title: (titles[k] || k) + ' · r' + (v.rev || t.rev) + '.md',
        text: v.text,
        kind: 'markdown',
        stage: k,
      }));
    for (const [k, choices] of Object.entries(t?.choices || {}))
      for (const c of choices)
        if (c.text)
          docs.push({
            id: JSON.stringify([scope, k, c.id]),
            label: titles[k] + ' · ' + c.tool,
            revision: t.rev,
            title: titles[k] + ' · ' + c.tool + ' · r' + t.rev + '.md',
            text: c.text,
            kind: 'markdown',
            stage: k,
          });
    artifacts = docs;
    const runs = active(current);
    const heading = (s) => '<h4>' + s + '</h4>';
    const files = docs
      .map((v, i) => action('doc:' + i, ic('page', 15) + '<span>' + esc(v.title) + '</span>' + ic('next', 13)))
      .join('');
    const reviewing = t && localOwner() && stepNow(t) === 'approve';
    const stage = t ? explain(t) : '团队待命';
    let html =
      '<div class="deskrow"><b>执行概览</b><small>' +
      runs.filter((r) => r.status === 'running').length +
      ' 位运行中</small>' +
      action('overview', ic('close'), '收起执行概览') +
      '</div>';
    html +=
      heading('当前需求') +
      (t
        ? action('current', ic('branch') + '<span>' + esc(t.title) + '</span><small>' + esc(t.id) + '</small>')
        : '<small>暂无需求</small>');
    html += '<p>' + esc(stage) + '</p>';
    if (d.localCheck) {
      const check = d.localCheck;
      html += heading('最近本地验证') + '<p>' + esc(check.goal) + '</p><small>' +
        esc(check.stage + ' · ' + (STATUS_LABELS[check.status] || check.status)) + '</small>';
      if (check.status === 'running') html += btn('stopCheck:' + check.token, '停止验证');
      if (check.task && check.task !== t?.id) html += btn('switch:' + check.task, '查看需求');
    }
    if (runs.length)
      html +=
        heading('成员任务') +
        runs
          .map((r) => {
            const m = current.messages.find((m) => m.id === r.id),
              k = m?.role || r.stage,
              member = m?.member || k + '.' + r.tool;
            return action(
              'run:' + r.id,
              svg(r.tool, 16) +
                '<span>' +
                esc(who(member) || titles[k]) +
                '</span><small>' +
                esc(titles[k] + ' · ' + statuses[r.status]) +
                '</small>',
            );
          })
          .join('');
    if (files) html += heading('交付物') + files;
    if (d.preview === 'sample') {
      html +=
        heading('示例文件') +
        examples
          .map(([, title, format, kind], index) =>
            action(
              'example:' + index,
              ic(kind === 'page' ? 'side' : 'page', 15) +
                '<span>' +
                title +
                '</span><small>' +
                format +
                '</small>',
            ),
          )
          .join('');
    }
    html += '<section class="local-files"></section>';
    const rest = d.tasks.filter((x) => x !== t);
    if (rest.length)
      html +=
        heading('其他需求') +
        rest
          .map((x) =>
            btn(
              'switch:' + x.id,
              ic('queue') +
                '<span>' +
                esc(x.title) +
                '</span><small title="' +
                esc(explain(x)) +
                '">' +
                esc(explain(x).split(' · ').at(-1)) +
                '</small>',
            ),
          )
          .join('');
    if (html !== lastPanel) {
      lastPanel = html;
      panel.innerHTML = html;
      localFiles();
    }
    const key = JSON.stringify([
      scope,
      d.people,
      current.seq,
      stage,
      runs.map((r) => [r.id, r.status]),
      d.discussion.seq,
      d.localCheck?.updated, d.localCheck?.token,
      d.writable, reviewing, t?.auto, d.preview,
    ]);
    if (lastLog === key) return;
    const changed = log.dataset.scope !== scope;
    const expanded = !changed && log.querySelector('details')?.open;
    const follow = changed || log.scrollHeight - log.clientHeight - log.scrollTop < 50;
    const offset = log.scrollTop;
    log.dataset.scope = scope;
    lastLog = key;
    let body = t
      ? '<div class="mine">' + esc(t.title) + '</div><p>' + esc(t.items.join(' · ')) + '</p>'
      : '<h2>今天想推进什么？</h2><p>描述你的需求，或用 @ 邀请成员一起讨论。</p>';
    const recent = current.flows?.at(-1);
    if (recent) {
      body +=
        '<div class="latest-flow"><small>' +
        ic('branch', 14) +
        esc(
          (titles[recent.from] || recent.from) + ' → ' + (titles[recent.to] || recent.to) + ' · ' + recent.label,
        ) +
        '</small><p>' +
        esc(recent.text) +
        '</p></div>';
    }
    if (current.flows?.length)
      body +=
        '<details><summary>已记录 ' +
        current.flows.length +
        ' 次流转</summary>' +
        current.flows
          .map(
            (f) =>
              '<p>' +
              esc((titles[f.from] || f.from) + ' → ' + (titles[f.to] || f.to) + ' · ' + f.label + '　' + f.text) +
              '</p>',
          )
          .join('') +
        '</details>';
    if (files) {
      body += '<div class="deskfiles">' + docs.map((doc, i) =>
        action('doc:' + i, ic('page', 15) + '<span>' + esc(doc.label) +
          '</span><small>r' + esc(doc.revision) + '</small>', doc.title),
      ).join('') + '</div>';
    }
    if (d.preview === 'sample' && t?.id === 'T-1') {
      body += '<div class="deskfiles" role="group" aria-label="示例文件">' +
        action('sample:0', ic('page', 15) + '需求说明') +
        action('sample:2', '<img alt="" src="/examples/shelf.png">书架设计') +
        action('sample:3', ic('side', 15) + '试用原型') + '</div>';
    }
    const answers = [];
    let prior;
    for (const m of current.messages) {
      if (!prior || prior.group !== m.group || m.question !== prior.question)
        body += '<div class="mine">' + esc(m.question) + '</div>';
      prior = m;
      const run = d.runs.find((r) => r.id === m.id);
      body +=
        '<small>' + esc(m.speaker || who(m.member) || titles[m.role]) + ' · ' + esc(titles[m.role]) + '</small>';
      if (m.answer) {
        answers.push(m.answer);
        body += '<div class="desk-answer"></div>';
      } else body += '<p>' + esc(statuses[run?.status] || '暂无回复') + '</p>';
    }
    if (t?.done.tech && !t.candidate && localOwner() && !t.draft)
      body += btn('proposal', ic('fork') + '提出变更', 'desk-change');
    if (t) {
      const label = stage + (reviewing ? ' · r' + t.rev : '');
      body += action('current', ic('flow') + '<b>' + esc(label) + '</b>' + ic('next', 15));
      if (reviewing) body += reviewActions(t);
    } else if (d.writable) body += btn('new', ic('plus') + '新建需求');
    const run = d.localCheck;
    if (run && run.task === (t?.id ?? null) && run.rev === (t?.rev ?? null)) {
      body += '<div class="mine">' + esc(run.goal) + '</div>' + evidence(run, esc);
      if (run.status === 'running') body += btn('stopCheck:' + run.token, ic('stop', 15) + '停止验证');
      else if (run.status === 'passed') body += btn('saveCheck:' + run.token, ic('page', 15) + '保存补丁') + btn('saveBundle:' + run.token, '下载源码与证据');
      else if (!run.candidate) body += btn('retryCheck:' + run.token, '重新核对并验证');
    }
    log.innerHTML = '<div class="thread">' + body + '</div>';
    if (expanded && log.querySelector('details')) log.querySelector('details').open = true;
    log.querySelectorAll('.desk-answer').forEach((el, i) => {
      el.open = true;
      el.innerHTML = '<div class="details"></div>';
      bindDelivery(el, answers[i]);
    });
    log.scrollTop = follow ? log.scrollHeight : offset;
  }
  function sync(t, mode) {
    access = mode;
    if (legacy) {
      $('#top .tools').insertAdjacentHTML('beforeend', action('layout', ic('chat'), '对话工作台'));
      return;
    }
    const d = getData(),
      next = JSON.stringify([d.project, t?.id, t?.rev]);
    if (scope !== next) {
      if (scope) {
        pendingExample?.abort();
        viewer.reset();
        dismiss();
      }
      scope = next;
    }
    const title =
      (t ? '<span class="project-name">' + esc(d.project) + '　/　</span>' : '') +
      (t?.developmentTemplate === 'godot' ? 'Godot · ' : '') + esc(t?.title || d.project);
    $('#top').innerHTML =
      btn(
        'tasks',
        ic('menu') + '<b>' + title + '</b>' + ic('down', 14),
        'desk-title',
        '选择需求',
        'title="' + esc(d.project + ' · ' + (t ? taskProgress(t) : mode)) + '"',
      ) +
      '<small class="access">' +
      esc(mode) +
      '</small>' +
      (d.writable ? tiny('new', '新建需求', 'plus') : '') +
      quickAsk.trigger() +
      action('layout', ic('nodes'), '经典布局') +
      tiny('preferences', '工作台设置', 'gear') +
      action('work', ic('flow'), '查看协作图') +
      action('overview', ic('queue'), '执行概览');
    $('#top [data-desk=overview]').setAttribute('aria-expanded', String(!panel.hidden));
    const graphButton = $('#tabs .viewer-graph');
    const section = { history: '记忆', recipe: '编排' }[getTab()];
    graphButton.textContent = section ? '← 协作图' : '协作图';
    if (section) graphButton.setAttribute('aria-pressed', 'false');
    readTask(t, d);
  }
  function members() {
    const t = task(),
      d = getData();
    inspect();
    const roles = Object.keys(t?.agents || d.defaults);
    lens.innerHTML =
      '<div class="deskrow"><b>成员与节点</b>' +
      action('close', ic('close'), '关闭详情') +
      '</div>' +
      roles
        .map((k) =>
          btn(
            'focus:' + k,
            esc(titles[k]) +
              '<small>' +
              esc(
                peopleFor(t, k)
                  .map((p) => who(p) + ' · ' + memberStatus(t, p))
                  .join('、'),
              ) +
              '</small>',
            'desk-member',
          ),
        )
        .join('');
  }
  shell.addEventListener('click', (e) => {
    const button = e.target.closest('[data-desk]');
    if (!button) return;
    const [op, key] = button.dataset.desk.split(':');
    pendingExample?.abort();
    if (op === 'example' || op === 'sample') return openExample(Number(key));
    if (op === 'snooze' || op === 'followup') {
      const t = task();
      if (!t || !localOwner() || stepNow(t) !== 'approve') return;
      if (op === 'snooze') {
        if (!snoozed.delete(scope)) snoozed.add(scope);
        const row = button.closest('.desk-review');
        row.outerHTML = reviewActions(t);
        log.querySelector('[data-desk=snooze]').focus({ preventScroll: true });
        return;
      }
      if (!importSuggestion('@产品经理 @设计师 关于 r' + t.rev + '，')) {
        return flash('请先处理当前草稿或待确认的消息。');
      }
      chat();
      $('#dock textarea').focus();
      return;
    }
    if (op === 'local') {
      dismiss();
      shell.classList.add('show-work');
      $('#tabs').querySelectorAll('[data-local]')[key]?.click();
      return;
    }
    if (op === 'pick') {
      viewer.pick();
      return;
    }
    if (op === 'layout') {
      chat();
      viewer.graph();
      legacy = !legacy;
      try {
        localStorage.setItem('team.layout', legacy ? 'classic' : 'chat');
      } catch {}
      layout();
      lastLog = '';
      navigate('graph');
      return;
    }
    if (op === 'overview') {
      overview(panel.hidden);
      return;
    }
    if (op === 'members') {
      viewer.graph();
      graph();
      members();
      return;
    }
    if (op === 'current') {
      viewer.graph();
      focus(task() ? stepNow(task()) : 'lead');
      return;
    }
    if (op === 'close') {
      dismiss();
      return;
    }
    if (op === 'chat') {
      chat();
      return;
    }
    if (op === 'work') {
      viewer.graph();
      graph();
      shell.classList.add('show-work');
      return;
    }
    if (op === 'solo') {
      shell.classList.toggle('solo');
      dismiss();
      return;
    }
    if (op === 'doc' && artifacts[key]) {
      dismiss();
      shell.classList.add('show-work');
      viewer.open(artifacts[key]);
      return;
    }
    if (op === 'run') {
      const r = getData().runs.find((r) => r.id === key);
      if (!r) return;
      const m = (task() || getData().discussion).messages.find((m) => m.id === key);
      viewer.graph();
      focus(m?.role || r.stage, null, m?.member || r.stage + '.' + r.tool);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (
      legacy ||
      e.key !== 'Escape' ||
      e.defaultPrevented ||
      document.querySelector('dialog[open]') ||
      e.target.closest('#dock,#team-ask')
    )
      return;
    dismiss();
    shell.classList.remove('solo');
  });
  function split(value, save) {
    apply({ ...prefs, split: Math.min(70, Math.max(45, Math.round(value))) }, save);
  }
  divider.onpointerdown = (e) => {
    dismiss();
    divider.setPointerCapture(e.pointerId);
  };
  divider.onpointermove = (e) => {
    if (divider.hasPointerCapture(e.pointerId)) split((e.clientX / innerWidth) * 100, false);
  };
  divider.onpointerup = () => split(prefs.split, true);
  divider.onkeydown = (e) => {
    if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      split(prefs.split + (e.key === 'ArrowLeft' ? -1 : 1), true);
    }
  };
  function theme() {
    const dark =
      prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    apply({ ...prefs, theme: dark ? 'light' : 'dark' }, true);
  }
  return { sync, inspect, chat, dismiss, preferences, theme };
}

const STATUS_LABELS = Object.freeze({
  running: '运行中',
  passed: '已通过',
  failed: '未通过',
  stopped: '已停止',
  interrupted: '已中断',
});

function fallbackEsc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toText(value) {
  return value == null ? '' : String(value);
}

function countLines(text) {
  if (!text) return 0;
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length;
}

function renderDetails(label, emptyText, content, escapeText) {
  if (!content) {
    return `<details><summary>${label}（无）</summary><p>${emptyText}</p></details>`;
  }
  const lines = countLines(content);
  return `<details><summary>${label}（${lines} 行）</summary><pre><code>${escapeText(content)}</code></pre></details>`;
}

function evidence(run, esc) {
  const escapeText =
    typeof esc === 'function'
      ? (value) => String(esc(toText(value)))
      : (value) => fallbackEsc(toText(value));

  if (!run || typeof run !== 'object') {
    return '<section aria-label="最新本地验证"><p role="status" aria-live="polite">暂无本地验证记录。</p></section>';
  }

  const rawStatus = toText(run.status).trim();
  const statusHtml = Object.prototype.hasOwnProperty.call(STATUS_LABELS, rawStatus)
    ? STATUS_LABELS[rawStatus]
    : rawStatus
      ? escapeText(rawStatus)
      : '未知';

  const stage = toText(run.stage).trim();
  const message = toText(run.message).trim();
  const base = toText(run.base).trim();
  const sha256 = toText(run.sha256).trim();
  const patch = toText(run.patch);
  const log = toText(run.log);

  const statusLine = message
    ? `<p role="status" aria-live="polite">本地验证 · <strong>${statusHtml}</strong> — ${escapeText(message)}</p>`
    : `<p role="status" aria-live="polite">本地验证 · <strong>${statusHtml}</strong></p>`;

  const metaItems = [];
  if (stage) {
    metaItems.push(`<dt>阶段</dt><dd>${escapeText(stage)}</dd>`);
  }
  if (base) {
    metaItems.push(`<dt>尝试</dt><dd>第 ${escapeText(run.attempt || 1)} 次</dd>`);
    metaItems.push(`<dt>基线</dt><dd><code>${escapeText(base.slice(0, 10))}</code></dd>`);
  }
  if (sha256) {
    metaItems.push(`<dt>SHA-256</dt><dd><code>${escapeText(sha256.slice(0, 12))}</code></dd>`);
  }
  const metaHtml = metaItems.length > 0 ? `<dl>${metaItems.join('')}</dl>` : '';

  const patchHtml = renderDetails('补丁', '暂无补丁。', patch, escapeText);
  const prior = run.firstFailure && run.attempt > 1
    ? renderDetails('首次失败', '', run.firstFailure.log, escapeText) : '';
  const logHtml = renderDetails('日志', '暂无日志。', log, escapeText);

  const lanes = run.native ? laneEvidence({...run, commands: run.commands.map(c => c.join(' '))}, esc) : '';
  return `<section aria-label="最新本地验证">${statusLine}${lanes}${metaHtml}${patchHtml}${logHtml}${prior}</section>`;
}
