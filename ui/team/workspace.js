import {approvalHint, documentTitle, insights, deliveryReport} from './review-insights.js';
import { draftMap, hasJournal, beforeDraftFlush } from './drafts.js';
import { laneEvidence } from './lanes.js';
import { createViewer } from './viewer.js';
import { openPreferences } from './preferences.js';
import { bindDelivery, deliveryPreview, renderFlow } from './delivery.js';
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
  loadArchive,
  getTab,
  navigate,
  openSetup,
  openLibrary,
  openPlugins,
  localOwner,
  executing, waitingForResource, runStatus, resourceSummary, resourceDetails,
  autoControl,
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
    lastHeader = '',
    legacy = false;
  try {
    legacy = window.teamPreferences?.classic ?? (localStorage.getItem('team.layout') === 'classic');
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
      window.webkit?.messageHandlers?.teamPreferences?.postMessage({ ...p, classic: legacy });
    }
  }
  apply(prefs);
  const wide = matchMedia('(min-width: 1100px)');
  let restoreOverview = false;
  wide.addEventListener('change', () => {
    if (legacy) return;
    if (!wide.matches) {
      const wasOpen = !panel.hidden;
      overview(false);
      restoreOverview = wasOpen;
    } else if (restoreOverview) overview(true);
  });
  new ResizeObserver(([entry]) => {
    panel.style.setProperty('--shelf-height', Math.ceil(entry.borderBoxSize[0].blockSize) + 'px');
  }).observe($('.team-shelf'));
  function overview(show) {
    restoreOverview = false;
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
  const review = draftMap('review');
  function rememberReview(key, state) {
    if (!hasJournal()) return;
    if (!state.refs.length) return review.delete(key);
    // Bound journal growth and retain the active tab even when the user has many files open.
    const refs = state.refs.slice(-24);
    if (state.active && !refs.some(ref => ref.id === state.active))
      refs[0] = state.refs.find(ref => ref.id === state.active);
    const value = JSON.stringify({...state, refs});
    if (review.get(key) === value) return;
    review.delete(key);
    review.set(key, value);
    while (review.size > 8) review.delete(review.keys().next().value);
  }
  function restoreDocument(t, ref) {
    const doc = artifacts.find(doc => doc.id === ref.id && doc.revision === ref.revision);
    if (doc) return doc;
    if (getData().remote) return;
    // History lives in the event store. Resolve only event numbers owned by this task.
    let parts;
    try { parts = JSON.parse(ref.id); } catch { return; }
    if (!Array.isArray(parts) || parts.length !== 7 || !t) return;
    const [,key,stage,suffix,revision,,part] = parts;
    if (suffix || revision !== ref.revision) return;
    const archivedEvent = t.events.find(event => event.hasDocuments && event.rev === revision &&
      (key ? String(event.seq) === key : revision !== t.rev));
    if (!archivedEvent) return;
    const requested = scope;
    const seq = String(archivedEvent.seq);
    return async () => {
      const record = await loadArchive(seq);
      if (requested !== scope || record.task !== t.id || record.rev !== revision) return;
      return archived(record,seq).filter(doc => doc.stage === stage)[part];
    };
  }
  const viewer = createViewer({
    onCheckpoint:rememberReview,
    onFiles: localFiles,
    onOpen: () => {
      $('#workbar [data-desk=history]')?.setAttribute('aria-pressed', 'false');
      shell.classList.remove('inspecting', 'expanded');
      if (innerWidth < 1100) overview(false);
      shell.classList.add('show-work');
    },
    tabs: $('#tabs'),
    view: $('#viewer'),
    onGraph: graph,
    onQuote: quote,
  });
  beforeDraftFlush(viewer.checkpoint);
  const action = (id, body, title = '') =>
    `<button type="button" data-desk="${id}" ${title ? 'aria-label="' + esc(title) + '" title="' + esc(title) + '"' : ''}>${body}</button>`;
  $('#workbar').insertAdjacentHTML(
    'beforeend',
    action('history', ic('memory'), '需求记忆与交接') +
      action('members', ic('group'), '成员与节点') +
      action('solo', ic('expand'), '切换专注查看') +
      action('chat', ic('chat'), '返回对话'),
  );
  function preferences() {
    openPreferences({
      getDiagnostics: getData,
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
        if (op === 'plugins') return openPlugins();
        if (op === 'library') return openLibrary();
        if (op === 'recipe') {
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
  const snoozed = draftMap('snooze');
  function grantFor(t,d) {
    const g = d.mobileApproval;
    return g && t && g.id === t.id && g.rev === t.rev && g.seq === t.seq ? g : null;
  }
  function reviewActions(t, d) {
    const granted = grantFor(t,d);
    const mobile = d.mobileApprovalAvailable || granted
      ? btn(granted ? 'mobileApprovalRevoke' : 'mobileApprovalGrant',
          granted ? '撤销移动授权' : '授权移动评审') : '';
    const toggle = (label) => action('snooze', ic('clock', 14) + '<span>' + label + '</span>', label);
    const controls = snoozed.has(scope)
      ? toggle('恢复提醒')
      : btn('approve', ic('check', 14) + '批准', 'desk-approve', '批准 r' + t.rev) +
        action('followup', ic('chat', 14) + '<span>追问</span>', '追问') +
        toggle('暂缓') +
        '<small>' + approvalHint(t,d) + '</small>';
    const link = action('current', ic('flow', 14) + '<b>待你评审</b><span>r' + esc(t.rev) + '</span>', '查看方案');
    return '<div class="desk-review"><div class="flow-outcome" role="status">' + link + '</div>' + controls + mobile + '</div>';
  }
  function collectDocuments(t, d, archive = null) {
    const docs = [];
    function collect(stage, value, suffix = '') {
      if (!value) return;
      const revision = value.revision || value.rev || t.rev, label = (titles[stage] || stage) + suffix;
      let part = 0;
      function add(ext, text, extra = {}) {
        const image = ext === 'svg' || extra.kind === 'image' || extra.sample === 2;
        const subject = image ? (extra.sample === 2 ? '书架设计稿' : '设计图') :
          ({pm:'需求说明',design:'交互设计',tech:'技术方案',qa:'验收报告',review:'设计复核',integrate:'集成候选'})[stage];
        const heading = !part && ['md','txt','html'].includes(ext) && documentTitle(text,value.title);
        const name = heading ? heading + suffix : (subject ? subject + suffix : label) + (part && (!image || part > 1) ? ' · ' + (part + 1) : '');
        docs.push({id: JSON.stringify([scope, archive, stage, suffix, revision, value.run || value.id, part++]),
          stage, sourceId:value.id, label: name, revision, title: name + ' · r' + revision + '.' + ext, ext, text,
          kind: ({md:'md', svg:'md', html:'html'})[ext] || 'text', ...extra});
      }
      if (value.patch) return add('patch', value.patch);
      const text = value.text?.trim();
      if (!text) return;
      if (/^[{\[]/.test(text)) {
        try { return add('json', JSON.stringify(JSON.parse(text), null, 2)); } catch {}
      }
      if (/^<(?:!doctype html|html|body|main|section|div|style)\b/i.test(text)) return add('html', text);
      if (/^(?:<\?xml\s+[^?]{1,150}\?>\s*)?<svg\b[\s\S]*<\/svg>$/i.test(text)) return add('svg', text);
      const formats = new Map(Object.entries({html:'html', svg:'svg', json:'json', css:'css', js:'js',
        javascript:'js', typescript:'ts', ts:'ts', python:'py', swift:'swift', diff:'diff', sql:'sql', csv:'csv'}));
      const blocks = [...text.matchAll(/^(```|~~~)(\w+)[ \t]*\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm)]
        .filter(m => formats.has(m[2].toLowerCase()));
      if (blocks.length !== 1 || blocks[0][0] !== text)
        add(/^(?:#{1,6} |[-*+] |\d+[.)] |> |```|\|.*\|)|\*\*.+?\*\*|\[.*?\]\(/m.test(text) ? 'md' : 'txt', text);
      for (const [,,lang,body] of blocks) add(formats.get(lang.toLowerCase()), body);
      if (d.preview === 'sample' && text.includes('](/examples/shelf.png)')) add('png', '', {sample:2});
      for (const [,type,bytes] of text.matchAll(/(?:^|\()data:(image\/(?:png|jpeg|webp)|application\/pdf);base64,([A-Za-z0-9+/]+=*)(?=\)|$)/g)) {
        try {
          const pdf = type === 'application/pdf', raw = atob(bytes);
          if (pdf && !raw.startsWith('%PDF-')) continue;
          const ext = type.split('/')[1];
          add(ext, '', {kind:pdf?'pdf':'image', file:new File([Uint8Array.from(raw,c=>c.charCodeAt(0))], 'attachment.' + ext, {type})});
        } catch { /* Keep malformed data in the original document. */ }
      }
    }
    for (const [stage,v] of Object.entries(t?.done || {})) {
      if (stage !== 'approve') collect(stage,v);
      for (const [path,text] of Object.entries(v.attachments || {})) {
        const revision = v.revision || t.rev;
        const ext = path.split('.').pop().toLowerCase();
        const kind = ['html','htm'].includes(ext) ? 'html' : ['svg','md','markdown'].includes(ext) ? 'md' : 'text';
        const label = path.split('/').pop();
        docs.push({id:JSON.stringify([scope,stage,path,revision]), stage, revision, label, text, kind,
          title:path, ext:/^[a-z0-9]{1,10}$/.test(ext) ? ext : 'txt'});
      }
    }
    const accepted = docs.slice();
    if (!archive) for (const m of t?.messages || []) {
      if (m.side && m.answer && m.rev === t.rev)
        collect(m.role, {id:m.id, text:m.answer, rev:m.rev}, ' · 临时任务 · '+m.speaker);
    }
    for (const [k,choices] of Object.entries(t?.choices || {}))
      for (const c of choices) collect(k,c,' · ' + c.tool);
    for (const k of ['art','impact']) collect(k,t?.draft?.[k]);
    for (const [k,text] of Object.entries(t?.opinions || {})) collect(k,{text},' · 意见');
    if (!archive && t?.done?.approve) {
      docs.push({id:JSON.stringify([scope,'report']), stage:'report', revision:t.rev, label:'交付报告',
        title:'交付报告 · r' + t.rev + ' · 快照 ' + t.seq + '.md', ext:'md', kind:'md',
        get text() { return deliveryReport(t,accepted,d,titles); }});
    }
    return docs;
  }
  function archived(record, key) {
    const done = Object.fromEntries(Object.entries(record.documents).map(([k,text]) => [k,{text}]));
    if (record.patch) done.integrate = {patch:record.patch};
    return collectDocuments({done,rev:record.rev},getData(),key);
  }
  // Keep original document indices for the tab and review journal.
  function deliveryStrip(docs, rev) {
    const ranked = docs.map((doc, i) => ({doc, i, old: doc.revision !== rev,
      image: doc.kind === 'image' || doc.sample === 2}));
    ranked.sort((a,b) => Number(a.old) - Number(b.old) ||
      Number(b.doc.stage === 'report') - Number(a.doc.stage === 'report'));
    const visible = ranked.slice(0,3);
    const art = ranked.find(x => x.image && !x.old);
    if (art && !visible.includes(art)) visible[2] = art;
    const file = ({doc,i,old,image}) => {
      const version = (old ? '旧版 ' : '') + 'r' + doc.revision;
      const icon = image ? '<img data-preview="' + i + '" alt="">' : ic('page',15);
      return action('doc:' + i, icon + '<span>' + esc(doc.label) + '</span><small>' +
        esc(version) + '</small>', doc.title + (old ? ' · 旧版' : ''));
    };
    return '<div class="deskfiles results">' + visible.filter(x=>!x.image).map(file).join('') +
      (ranked.length > 3 ? action('all-files','全部 ' + ranked.length + ' 份') : '') +
      '</div>' + (visible.some(x=>x.image) ? '<div class="deskfiles proofs">' +
        visible.filter(x=>x.image).map(file).join('') + '</div>' : '');
  }
  function thumbnails(docs) {
    for (const img of log.querySelectorAll('img[data-preview]')) {
      const doc = docs[img.dataset.preview];
      const url = doc.file && URL.createObjectURL(doc.file);
      img.onload = img.onerror = () => {
        if (url) URL.revokeObjectURL(url);
        if (!img.naturalWidth) img.replaceWith('预览失败 · ');
      };
      img.src = url || '/examples/shelf.png';
    }
  }
  // Short, attributable extracts. Never combine different authors or infer agreement.
  function reviewBrief(t) {
    const rows = insights(t);
    const topic = rows[0]?.kind.endsWith('可能有分歧') ? rows[0].kind : '';
    const render = ({stage,kind,text}) => {
      const index = artifacts.findIndex(doc => doc.stage === stage && doc.revision === t.rev);
      const name = esc(titles[stage]);
      const source = index < 0 ? name : action('doc:' + index, name, '查看原文 · ' + artifacts[index].title);
      return '<p><small>' + source + '</small><span>' +
        (kind && kind !== topic ? '<b>' + esc(kind) + '</b> · ' : '') + esc(deliveryPreview(text)) + '</span></p>';
    };
    if (!rows.length) return '';
    const conflict = rows.some(r => r.kind.includes('分歧'));
    return '<div class="review-brief"><h3>' + (topic ? esc(topic) : conflict ? '请核对方案分歧' : '评审要点') + '</h3>' +
      rows.slice(0,4).map(render).join('') + (rows.length > 4 ?
        '<details data-section="evidence"><summary>更多依据 · ' + (rows.length-4) + '</summary>' +
        rows.slice(4).map(render).join('') + '</details>' : '') + '</div>';
  }
  function activityHistory(flows, messages, id) {
    if (!flows.length) return '';
    const returned = new Map();
    const rows = flows.map(f => {
      const echo = messages.some(m => m.role === f.from && m.answer === f.text && f.label === '回复');
      const handoff = f.label === '交接' && !f.text.endsWith('…') && returned.get(f.from) === f.text;
      if (f.label === '已返回') returned.set(f.from,f.text);
      const text = handoff ? '<small>同上次返回内容</small>' : echo ? '<small>见对话回复</small>' :
        '<div class="flow-content">' + esc(f.text) + '</div>';
      return '<div class="flow-line"><time>' +
        esc(new Date(f.at * 1000).toLocaleTimeString('zh-CN', {hour12:false})) + '</time><span>' +
        esc((titles[f.from] || f.from) + ' → ' + (titles[f.to] || f.to)) +
        '</span><strong>' + esc(f.label) + '</strong></div>' + text;
    }).join('');
    return '<details class="flow-history" data-section="flows"><summary>协作记录 · ' +
      flows.length + '</summary>' + rows +
      (id && localOwner() ? btn('flowLog:' + id, '完整协作历史', 'ctrl text') : '') + '</details>';
  }
  // Rebuilding an already expanded log on a live update must not replay its entrance.
  log.addEventListener('click', event => {
    const summary = event.target.closest('.latest-flow details[data-section] > summary');
    if (summary) summary.parentElement.classList.toggle('user-reveal', !summary.parentElement.open);
  });
  const positions = new Map();
  let lastTask;
  function readTask(t,d) {
    const current = t || d.discussion;
    const docs = artifacts;
    const runs = active(current).filter(r => r.rev == null || r.rev === current.rev);
    const running = runs.filter(executing);
    const waiting = runs.filter(waitingForResource);
    const heading = (s) => '<h4>' + s + '</h4>';
    const files = docs
      .map((v, i) => action('doc:' + i, ic('page', 15) + '<span>' + esc(v.title) + '</span>' + ic('next', 13)))
      .join('');
    const reviewing = t && (localOwner() || d.remote) && stepNow(t) === 'approve';
    const stage = t ? explain(t) : '团队待命';
    let html =
      '<div class="deskrow"><b>执行概览</b><small>' +
      (running.length ? running.length + ' 位运行中' : '') + (waiting.length ? (running.length ? ' · ' : '') + waiting.length + ' 排队' : '') + '</small>' +
      action('overview', ic('close'), '收起执行概览') +
      '</div>';
    html +=
      heading(reviewing ? (d.remote && !grantFor(t,d) ? '等待主机评审' : '待你评审') : '当前需求') +
      (t
        ? action('current', ic('branch') + '<span>' + esc(t.title) + '</span><small>' + esc(t.id) + '</small>')
        : '<small>暂无需求</small>');
    if ((!reviewing && running.length < 2) || t?.ready.some(k => t.problems[k])) html += '<p>' + esc(stage) + '</p>';
    if (!t && localOwner() && d.preview === 'project') {
      const missing = Object.entries(d.defaults || {}).filter(([,keys]) =>
        Array.isArray(keys) && keys.length && !keys.some(k => d.available.includes(k)));
      html += heading('开始前检查') + '<p>Git 已连接 · ' +
        esc(d.available.length ? d.available.length + ' 个工具可用' : '未检测到模型工具') +
        (d.execute ? ' · 已开启调用' : ' · 调用未开启') + '</p>' +
        (missing.length ? '<small>需配置工具 · ' + esc(missing.map(([k]) => titles[k] || k).join('、')) + '</small>' : '') +
        action('checkProject', '检查项目和角色' + ic('next', 14));
    }
    if (d.localCheck && ['running','failed','interrupted'].includes(d.localCheck.status)) {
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
                esc(waitingForResource(r) ? r.resourceWait : (m?.side ? '临时任务' : m?.peer ? '答复' + titles[m.peer] : titles[k]) + ' · ' + (r.activity?.at(-1) || runStatus(r))) +
                '</small>',
            );
          })
          .join('');
    if (resourceSummary()) {
      html += '<details data-group="resources"><summary>' + esc(resourceSummary()) +
        '</summary>' + resourceDetails() + '</details>';
    }
    if (files) html += docs.length > 3
      ? '<details data-group="delivery"><summary>交付物 · ' + docs.length + '</summary>' + files + '</details>'
      : heading('本轮交付') + files;
    if (d.preview === 'sample') {
      html +=
        '<details data-group="examples"><summary>示例文件 · 仅供体验</summary>' +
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
          .join('') + '</details>';
    }
    html += '<section class="local-files"></section>';
    const rest = d.tasks.filter(x => x !== t && (x.done.release
      ? ['unknown','failed','unverified'].includes(x.done.release.receipt?.state)
      : x.draft || x.ready.some(k => x.problems[k] || x.choices?.[k]?.length ||
        ['approve','release','integrate','qa','review'].includes(k))));
    if (rest.length)
      html +=
        heading('其他待处理') +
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
      const groups = new Map([...panel.querySelectorAll('[data-group]')].map(el => [el.dataset.group, el.open]));
      panel.innerHTML = html;
      for (const el of panel.querySelectorAll('[data-group]')) {
        if (groups.has(el.dataset.group)) el.open = groups.get(el.dataset.group);
      }
      localFiles();
    }
    const key = JSON.stringify([
      scope,
      d.people,
      current.seq,
      d.runs.filter(r => r.task === current.id && r.stage === 'chat').map(r => [r.id,r.status]),
      stage,
      runs.map((r) => [r.id, r.status, r.resourceWait, r.activity]),
      d.discussion.seq,
      d.localCheck?.updated, d.localCheck?.token,
      d.mobileApprovalAvailable, d.mobileApproval, d.mobileApprovalSession, d.writable, reviewing, t?.auto, d.preview, d.execute,
    ]);
    if (lastLog === key) return;
    const changed = log.dataset.scope !== scope;
    // Lazy history listeners outlive redraws. Retain an identifier, never the previous thread.
    const activeElement = document.activeElement;
    const focus = log.contains(activeElement) ? {
      desk: activeElement.dataset.desk, act: activeElement.dataset.act,
      section: activeElement.tagName === 'SUMMARY' && activeElement.parentElement.dataset.section,
    } : null;
    const old = log.dataset.scope;
    if (old) {
      positions.set(old, {
        expanded: [...log.querySelectorAll('details[data-section][open]')].map(el => el.dataset.section),
        offset: log.scrollTop, follow: log.scrollHeight - log.clientHeight - log.scrollTop < 50 && !focus,
      });
      if (positions.size > 60) positions.delete(positions.keys().next().value);
    }
    const {expanded, follow, offset} = positions.get(scope) || {expanded:[], follow:true, offset:0};
    log.dataset.scope = scope;
    lastLog = key;
    let body = t
      ? '<div class="mine">' + esc(t.title) + '</div><p>' + esc(t.items.join(' · ')) + '</p>'
      : '<h2>今天想推进什么？</h2><p>描述你的需求，或用 @ 邀请成员一起讨论。</p>';
    if (t && localOwner() && d.preview === 'project' && !t.done.release && !t.auto) {
      if (d.execute && t.resumeAuto) {
        body += '<p class="claim-state" role="status">' +
          (runs.some(r => r.status === 'unknown') ? '请先在节点中核对上次中断的任务。' :
            '自动领取未恢复，请核对 Git 提交是否与创建需求时一致。') + '</p>';
      } else if (d.execute && !reviewing) {
        body += '<div class="claim-state" role="status">本项目调用已开启 · 当前需求未自动领取 ' +
          autoControl(t) + '</div>';
      } else if (!d.execute && t.resumeAuto && !window.webkit?.messageHandlers?.teamCalls) {
        body += '<p class="claim-state">等待开启调用 · 确认后自动领取</p>';
      }
    }
    const flows = (current.flows || []).filter(f => f.rev === current.rev);
    let sampleLinks = '';
    if (d.preview === 'sample' && t?.id === 'T-1') {
      sampleLinks = '<details class="flow-history" data-section="examples"><summary>体验示例</summary>' +
        '<div class="deskfiles" role="group" aria-label="示例文件">' +
        action('sample:0', ic('page', 15) + '需求说明') +
        action('sample:2', '<img alt="" src="/examples/shelf.png">书架设计') +
        action('sample:3', ic('side', 15) + '试用原型') + '</div></details>';
    }
    const answers = [];
    let prior;
    for (const m of current.messages) {
      if (m.peer) body += '<small>' + esc(titles[m.peer]) + ' → ' + esc(titles[m.role]) + ' · 补问</small><p>' + esc(m.question) + '</p>';
      else if (!prior || prior.group !== m.group || m.question !== prior.question)
        body += '<div class="mine">' + esc(m.question) + '</div>';
      prior = m;
      const run = d.runs.find((r) => r.id === m.id);
      body +=
        '<small>' + esc(m.speaker || who(m.member) || titles[m.role]) + ' · ' + esc(titles[m.role]) + (m.side ? ' · 临时任务' : '') + '</small>';
      if (m.answer) {
        answers.push(m.answer);
        body += '<div class="desk-answer"></div>';
        if (m.side && t && m.rev === t.rev) {
          const index = artifacts.findIndex(doc => doc.sourceId === m.id);
          if (index >= 0) body += action('doc:'+index, ic('page',14)+' 查看临时交付');
        }
      } else if (m.error || run?.status === 'failed') {
        const pictures = t && m.rev === t.rev && !m.peer && !m.side &&
          /(?:看|查看|打开|展示|预览|发)(?:一下|下|看)?(?:给我)?(?:最新的?)?(?:设计图|设计稿|效果图|视觉稿|原型图|图片)[。!?？！]?$/u.test(m.question.replace(/\s+/g, ''))
          ? artifacts.filter(doc => doc.stage === m.role && doc.revision === m.rev &&
              (doc.ext === 'svg' || doc.kind === 'image' || doc.sample === 2)) : [];
        if (pictures.length) {
          body += '<p>上次回复失败，已找到本轮交付的设计图。</p>';
          for (const pic of pictures)
            body += action('doc:' + artifacts.indexOf(pic), ic('page',14) + ' ' +
              esc(pictures.length === 1 ? '查看设计图' : pic.title));
          if (m.error) body += '<details><summary>上次失败原因</summary><p>' + esc(m.error) + '</p></details>';
          continue;
        }
        body += '<p class="desk-failure">' + esc(m.error || '回复失败，旧记录未保存具体原因。请核对成员工具后重新提问。') + '</p>';
        if (t && m.rev === t.rev && artifacts.some(doc => doc.stage === m.role))
          body += btn('outputs:' + m.role, ic('page', 14) + '查看已有交付物', 'desk-change');
      } else body += '<p>' + esc(runStatus(run) || '暂无回复') + '</p>';
    }
    if (t?.done.tech && !t.candidate && localOwner() && !t.draft)
      body += btn('proposal', ic('fork') + '提出变更', 'desk-change');
    if (!t && d.writable) body += btn('new', ic('plus') + '新建需求');
    const run = d.localCheck;
    if (run && run.task === (t?.id ?? null) && run.rev === (t?.rev ?? null)) {
      body += '<div class="mine">' + esc(run.goal) + '</div>' + evidence(run, esc);
      if (run.status === 'running') body += btn('stopCheck:' + run.token, ic('stop', 15) + '停止验证');
      else if (run.status === 'passed') body += btn('saveCheck:' + run.token, ic('page', 15) + '保存补丁') + btn('saveBundle:' + run.token, '下载源码与证据');
      else if (!run.candidate) body += btn('retryCheck:' + run.token, '重新核对并验证');
    }
    if (flows.length || runs.length || t) {
      const failures = t?.ready.filter(k => t.problems[k]) || [];
      const failed = failures.length > 0;
      const live = running.map(r => {
        const m = current.messages.find(m => m.id === r.id);
        const k = m?.role || r.stage;
        const title = who(m?.member || k + '.' + r.tool) || titles[k] || k;
        return action('run:' + r.id, svg(r.tool, 15) + '<b>' + esc(title) + '</b><span>' +
          esc(r.activity?.join(' → ') || '执行中') + '</span><time data-start="' +
          Number(r.started) + '"></time>', '查看运行节点 · ' + title + ' · ' + (r.activity?.at(-1) || '执行中'));
      }).join('');
      const activity = running.length > 1
        ? '<details data-section="running" class="live-group"><summary>' + running.length +
          ' 位成员执行中 · ' + esc(running[0].activity?.at(-1) || titles[running[0].stage]) + '</summary>' + live + '</details>'
        : live;
      const queue = waiting.map(r => {
        const m = current.messages.find(m => m.id === r.id);
        const role = m?.role || r.stage;
        const title = who(m?.member || role + '.' + r.tool) || titles[role] || role;
        return action('run:' + r.id, svg(r.tool, 15) + '<b>' + esc(title) + '</b><span>' +
          esc(r.resourceWait) + '</span>', title + ' · ' + r.resourceWait);
      }).join('');
      const queueSummary = waiting.length > 1
        ? '<details data-section="waiting" class="live-group"><summary>' + waiting.length +
          ' 位成员排队中</summary>' + queue + '</details>'
        : queue;
      const alert = flows.at(-1);
      const important = alert && /中断|退回|分歧|已停止|失败/.test(alert.label);
      const concerns = Object.entries(t?.opinions || {}).filter(([k,text]) => text && t.ready.includes(k))
        .map(([k,text]) => '<div class="flow-warning"><b>' + esc(titles[k] || k) +
          ' · 复核意见</b><div class="flow-content">' + esc(text) + '</div></div>').join('');
      const latest = [...flows].reverse().find(f => f.label !== '执行中');
      const result = latest && !reviewing && !failed && !important && !running.length &&
        !current.messages.some(m => m.answer === latest.text || m.question === latest.text) &&
        ['已返回','候选返回','答复','验收通过','决定已记录'].includes(latest.label)
        ? '<div class="flow-content">' + esc(latest.text) + '</div>' : '';
      body += '<section class="latest-flow" aria-label="本轮动态">' +
        activityHistory(flows, current.messages, t?.id) + sampleLinks + activity + queueSummary + concerns +
        (failed ? '<div class="flow-warning" role="status">' + failures.map(k =>
          '<p>' + action('failed:' + k, esc(titles[k] || k) + ic('next',14), '查看原因并重试 · ' + (titles[k] || k)) +
          ' ' + esc(t.problems[k]) + '</p>').join('') + '</div>' : '') +
        (important && !failed ? '<p class="flow-warning" role="status">' + esc(alert.label + ' · ' + alert.text) + '</p>' : '') +
        (reviewing ? reviewBrief(t) : result) +
        (docs.length ? deliveryStrip(docs,t.rev) : '') +
        (reviewing && d.remote && grantFor(t,d) ? '<div class="desk-review">' +
          btn('mobileApprove', ic('check',14) + '评审并批准 r' + t.rev, 'desk-approve') +
          '<small>限本版 · 剩余 <time data-reset="' + Number(d.mobileApproval.until) + '"></time></small></div>' :
        reviewing && localOwner() ? reviewActions(t,d) : t && !failed && (!running.length || runs.length > running.length) ?
          '<div class="flow-outcome" role="status">' + action('current', ic('branch',14) + esc(reviewing && d.remote ? '等待主机评审' : stage), '查看当前节点') + '</div>' : '') +
        '</section>';
    }
    log.innerHTML = '<div class="thread">' + body + '</div>';
    for (const el of log.querySelectorAll('details[data-section]')) el.open = expanded.includes(el.dataset.section);
    log.querySelectorAll('.desk-answer').forEach((el, i) => {
      el.open = true;
      el.innerHTML = '<div class="details"></div>';
      bindDelivery(el, answers[i]);
    });
    const renderRows = container => container.querySelectorAll('.flow-content:not(.flow-copy)')
      .forEach(node => renderFlow(node, node.textContent));
    const history = log.querySelector('[data-section=flows]');
    if (history && !history.open) {
      history.addEventListener('toggle', () => renderRows(history), {once:true});
      log.querySelectorAll('.latest-flow > .flow-content,.flow-warning .flow-content')
        .forEach(node => renderFlow(node, node.textContent));
    } else renderRows(log);
    thumbnails(docs);
    if (!changed && focus) {
      const target = [...log.querySelectorAll('button,summary')].find(el =>
        focus.desk ? el.dataset.desk === focus.desk :
        focus.act ? el.dataset.act === focus.act :
        el.tagName === 'SUMMARY' && el.parentElement.dataset.section === focus.section);
      target?.focus({preventScroll:true});
    }
    tick();
    log.scrollTop = follow ? log.scrollHeight : offset;
  }
  function tick() {
    if (document.hidden || document.documentElement.classList.contains("team-occluded")) return;
    for (const time of document.querySelectorAll('time[data-reset]')) {
      const left = Math.ceil(Number(time.dataset.reset) - Date.now()/1000);
      const label = left > 0 ? left + ' 秒' : '刷新中';
      if (time.textContent !== label) time.textContent = label;
    }
    for (const time of shell.querySelectorAll('time[data-start]')) {
      const seconds = Math.max(0, Math.floor(Date.now()/1000) - Number(time.dataset.start));
      const label = seconds >= 3600 && time.classList.contains('rc6g-elapsed')
        ? Math.floor(seconds/3600) + 'h' + String(Math.floor(seconds/60)%60).padStart(2,'0')
        : Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0');
      if (time.textContent !== label) time.textContent = label;
    }
  }
  setInterval(tick, 1000);
  function setLayout(classic) {
    if (classic === legacy || document.querySelector('dialog[open]')) return;
    chat();
    viewer.checkpoint();
    legacy = classic;
    try { localStorage.setItem('team.layout', legacy ? 'classic' : 'chat'); } catch {}
    apply(prefs, true);
    layout();
    lastLog = '';
    navigate('graph');
    if (!classic) viewer.resume();
    ($('#top .layout-switch [aria-pressed=true]') || $('#dock textarea'))?.focus({ preventScroll: true });
  }
  window.teamLayout = setLayout;
  // The host owns navigation only when it also supplies the toolbar.
  const unified = window.teamUnifiedToolbar === true;
  document.documentElement.classList.toggle('team-unified', unified);
  window.teamToolbar = command => {
    if (!unified || document.querySelector('dialog[open]')) return;
    if (command === 'classic' || command === 'chat') return setLayout(command === 'classic');
    if (command === 'overview') {
      const show = legacy || panel.hidden;
      if (legacy) setLayout(false);
      if (shell.classList.contains('show-work') || shell.classList.contains('solo')) chat();
      return overview(show);
    }
    if (['graph','history','recipe'].includes(command)) {
      if (!legacy) {
        dismiss();
        viewer.graph();
        shell.classList.add('show-work');
      }
      return navigate(command);
    }
    if (['new','tasks','preferences','ask-panel'].includes(command)) {
      $('#top [data-act="' + command + '"]')?.click();
    }
  };
  function layoutSwitch() {
    if (document.documentElement.classList.contains('native-team')) return '';
    const segment = (classic, label) =>
      '<button type="button" aria-pressed="' + (classic === legacy) + '"' +
      (classic === legacy ? '' : ' data-desk="layout"') + '>' + label + '</button>';
    return '<div class="layout-switch" role="group" aria-label="工作台布局">' +
      segment(false, '对话') + segment(true, '经典') + '</div>';
  }
  const gate = document.createElement('div');
  gate.className = 'call-gate';
  gate.hidden = true;
  $('#dock').before(gate);
  function callControls(d) {
    const native = d.preview === 'project' && localOwner() && window.webkit?.messageHandlers?.teamCalls;
    gate.hidden = unified || !native || legacy || d.execute;
    if (unified) return '';
    if (!native) return '';
    if (d.execute)
      return '<div class="call-live"><span role="status">调用已开启</span>' +
        action('stopCalls', '<i aria-hidden="true"></i>', '停止本项目的模型调用') + '</div>';
    if (legacy) return action('requestCalls', ic('play', 16), '开启本项目的模型调用');
    const n = d.pendingCalls;
    const hint = n > 0 ? n + ' 项需求待领取 · 确认后自动开始' : '确认后可自动领取新需求';
    if (gate.dataset.hint !== hint) {
      gate.dataset.hint = hint;
      gate.innerHTML = action('requestCalls',
        '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 4.9Q6 2.6 8.2 3.8L21 11Q22.5 12 21 13L8.2 20.2Q6 21.4 6 19.1Z"/></svg>',
        '开启模型调用') + '<div><strong>开启模型调用</strong><small>' + esc(hint) + '</small></div>';
    }
    return '';
  }
  function sync(t, mode) {
    access = mode;
    const d = getData(), controls = callControls(d);
    if (unified) {
      const label = [t?.title || '选择需求', d.remote ? mode : ''].filter(Boolean).join(' · ');
      if (document.title !== label) document.title = label;
    }
    const scopeOf = item => JSON.stringify([d.project, item?.id, item?.rev]);
    const next = scopeOf(t);
    const previous = scope;
    scope = next;
    if (lastTask !== t || previous !== next) {
      artifacts = collectDocuments(t,d);
      lastTask = t;
    }
    if (previous !== next) {
      if (previous) {
        pendingExample?.abort();
        dismiss();
      }
      let saved;
      try { saved = JSON.parse(review.get(JSON.stringify([d.project,t?.id])) || 'null'); } catch {}
      viewer.switchScope(previous || next, next, new Set(d.tasks.map(scopeOf)), saved,
        ref => restoreDocument(t,ref));
    }
    if (legacy) {
      $('#top .tools').insertAdjacentHTML('beforeend', controls + layoutSwitch());
      return;
    }
    const title =
      (t ? '<span class="project-name">' + esc(d.project) + '　/　</span>' : '') +
      (t?.developmentTemplate === 'godot' ? 'Godot · ' : t?.workflowName ? esc(t.workflowName) + ' · ' : '') + esc(t?.title || d.project);
    const pending = t?.ready.find(k => t.problems[k]);
    const currentRuns = t ? active(t).filter(r => r.rev == null || r.rev === t.rev) : [];
    const primary = currentRuns.find(executing) || currentRuns.find(waitingForResource);
    const awaitingReview = t && stepNow(t) === 'approve';
    const priority = awaitingReview ? ((d.remote && !grantFor(t,d)) || !d.writable ? '待主机评审' : '待你评审')
      : pending ? titles[pending] + '需核对'
      : primary ? (waitingForResource(primary) ? '排队中' : '执行中') : '';
    const target = awaitingReview ? 'current' : pending ? 'attention:' + pending : primary ? 'run:' + primary.id : '';
    const attention = priority && !awaitingReview ? '<span class="dispatch-attention">' +
      action(target, esc(priority), '定位' + priority) + '</span>' : '';
    const header =
      btn(
        'tasks',
        ic('menu') + '<b>' + title +
          (d.remote ? '<small class="mobile-access">' + esc(mode.replace(/^远程 · /, '')) + '</small>' : '') +
          '</b>' + ic('down', 14),
        'desk-title',
        '选择需求',
        '',
      ) +
      attention + (controls || (gate.hidden ? '<small class="access" role="status">' + esc(mode) + '</small>' : '')) +
      (d.writable ? tiny('new', '新建需求', 'plus') : '') +
      quickAsk.trigger() +
      layoutSwitch() +
      tiny('preferences', '工作台设置', 'gear') +
      action('work', ic('flow'), '查看协作图') +
      action('overview', ic('queue'), '执行概览');
    if (lastHeader !== header || !$('#top .desk-title')) {
      $('#top').innerHTML = header;
      lastHeader = header;
    }
    $('#top .desk-title').title = d.project + ' · ' + (t ? taskProgress(t) : mode);
    $('#top [data-desk=overview]').setAttribute('aria-expanded', String(!panel.hidden));
    $('#workbar [data-desk=history]').setAttribute('aria-pressed', String(getTab() === 'history' && $('#viewer').hidden));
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
    lens.classList.remove('review-wide');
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
        if (!snoozed.delete(scope)) snoozed.set(scope,'1');
        const row = button.closest('.desk-review');
        row.outerHTML = reviewActions(t, getData());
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
    if (op === 'requestCalls' || op === 'stopCalls') {
      const d = getData();
      if (e.isTrusted && localOwner() && d.preview === 'project' && d.execute === (op === 'stopCalls')) {
        const r = button.getBoundingClientRect();
        window.webkit?.messageHandlers?.teamCalls?.postMessage({
          action: op, x: r.left + r.width / 2, y: r.top + r.height / 2,
        });
      }
      return;
    }
    if (op === 'layout') return setLayout(!legacy);
    if (op === 'all-files') {
      overview(true);
      const list = panel.querySelector('[data-group=delivery]');
      if (list) {
        list.open = true;
        list.querySelector('summary').focus();
        list.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (op === 'overview') {
      overview(panel.hidden);
      return;
    }
    if (op === 'handoff') {
      dismiss();
      viewer.graph();
      shell.classList.add('show-work');
      navigate('history');
      const destination = [...document.querySelectorAll('#document [data-flow]')].find(el => el.dataset.flow === key);
      if (destination) {
        destination.closest('details').open = true;
        destination.focus({preventScroll:true});
        destination.scrollIntoView({block:'center'});
      }
      return;
    }
    if (op === 'history') {
      dismiss();
      viewer.graph();
      shell.classList.add('show-work');
      navigate(button.getAttribute('aria-pressed') === 'true' ? 'graph' : 'history');
      return;
    }
    if (op === 'members') {
      viewer.graph();
      graph();
      members();
      return;
    }
    if (op === 'failed') {
      viewer.graph();
      focus(key);
      return;
    }
    if (op === 'checkProject' && localOwner()) return openSetup();
    if (op === 'attention') {
      viewer.graph();
      focus(button.dataset.desk.split(':')[1]);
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
      openDocument(artifacts[key]);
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
    if (e.button !== 0 || !e.isPrimary) return;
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
  function openDocument(doc) {
    // Use the tabbed layout temporarily for previews opened from Classic.
    if (legacy) {
      legacy = false;
      layout();
      lastLog = '';
      navigate('graph');
    }
    dismiss();
    shell.classList.add('show-work');
    if (doc.sample != null) return openExample(doc.sample);
    return viewer.open(doc);
  }
  const documents = stage => artifacts.filter(doc => doc.stage === stage);
  return { sync, tick, documents, archived, openDocument, inspect, chat, dismiss, closeOverview: () => overview(false), preferences, theme };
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
