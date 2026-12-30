const engines = { claude: 'Claude Code', agy: 'Antigravity', codex: 'Codex' };
const limits = { practice: 160, knowledge: 1200, personal: 320 };
const labels = { practice: '角色经验', knowledge: '角色知识', personal: '个人记忆' };
const size = (text) => Array.from(text).length;

// Strip conversational scaffolding, retaining conditions, exceptions and negation.
function localDraft(text) {
  return text
    .trim()
    .replace(/^(?:请记住|请记录|请注意|记住这一点|我的纠正)[，,：:]\s*/, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');
}

export function createLearning({ api, openBox, modal, esc, ic, getData, getTask, refresh, titles }) {
  const records = (k, member = '') =>
    (getData().learning || []).filter((entry) => entry.role === k && (entry.member || '') === member);
  const writable = () => !getData().remote && getData().writable === true;
  const toolReady = (tool) => {
    const data = getData();
    return (
      Object.hasOwn(engines, tool) &&
      data.execute &&
      data.preview !== 'sample' &&
      data.available?.includes(tool)
    );
  };
  const when = (stamp) =>
    new Date(stamp * 1000).toLocaleString('zh-CN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  function learningRow(k) {
    const all = (getData().learning || []).filter(x => x.role === k);
    const pending = all.filter((x) => x.status === 'pending').length;
    const active = all.filter((x) => x.status === 'approved' && x.active !== false).length;
    const summary = [pending && pending + ' 待复核', active && active + ' 已采用']
      .filter(Boolean)
      .join(' · ');
    return `<button type="button" class="learning-row" data-act="learning:${esc(k)}">
      ${ic('memory', 16)}角色经验<small>${summary || (writable() ? '补充经验' : '暂无记录')}</small>${ic('next', 13)}
    </button>`;
  }

  function openLearning(k, optionalText = '', member = '', initialQuery = '') {
    const people = () => Object.entries(getData().people || {}).filter(([key]) => key.startsWith(k + '.'));
    if (member && !people().some(([key]) => key === member)) return;
    let kind = member ? 'personal' : 'practice';
    let query = '';
    let hits = null;
    let searchEngine = 'local';
    const project = getData().project;
    const source = getTask()?.id || '@team';
    openBox(
      (titles[k] || '当前角色') + ' · 角色经验',
      `<div class="role-learning">
      <div class="learning-content"></div><div class="learning-feedback" tabindex="-1" role="status"></div>
    </div>`,
    );
    const pane = modal.querySelector('.role-learning');
    const body = pane.querySelector('.learning-content');
    const feedback = pane.querySelector('.learning-feedback');
    const alive = () => modal.open && modal.contains(pane) && project === getData().project;
    let busy = false;
    // A background refresh must not change which records an open comparison will archive.
    const displayedConflicts = new Map();
    const button = (op, text, cls = '') =>
      `<button type="button" data-learn="${op}" class="ctrl ${cls}">${text}</button>`;
    function entry(item, canPin = false) {
      const pending = item.status === 'pending';
      const archived = item.status === 'archived';
      const conflicts = pending ? item.conflicts || [] : [];
      if (conflicts.length)
        displayedConflicts.set(
          item.id,
          conflicts.map((x) => x.id),
        );
      const controls = () => {
        if (archived) return button('restore', '恢复待复核');
        if (conflicts.length) return button('replace', '采用新内容并归档旧版');
        if (pending)
          return (
            (member || item.kind === 'knowledge' ? '' : button('draft', '重新提炼', 'text')) +
            button('approve', '确认采用')
          );
        return (
          button('pause', '暂停使用', 'text') +
          (item.pinned ? button('unpin', '取消固定', 'text') : canPin ? button('pin', '固定', 'text') : '')
        );
      };
      const label = (id) => (id === '@team' ? '团队工作台' : id);
      const source = label(item.source);
      const recent =
        item.last_source && item.last_source !== item.source ? ' → ' + label(item.last_source) : '';
      const evidence = item.mentions > 1 ? ' · 提及 ' + item.mentions + ' 次' : '';
      return `<section class="learning-entry" data-entry="${esc(item.id)}">
        <div class="learning-source"><span>${labels[item.kind] || labels.practice} · ${esc(source + recent + evidence)}</span><time>${esc(when(item.last_seen || item.created))}</time></div>
        <p>${esc(item.text)}</p>
        ${
          conflicts.length
            ? `<div class="learning-conflicts">
          <strong>与已采用的内容冲突 · ${conflicts.length}</strong>
          ${conflicts.map((previous) => `<p>${esc(previous.text)}</p>`).join('')}
          <small>采用前继续沿用旧版，归档后仍可恢复。</small>
        </div>`
            : ''
        }
        ${
          writable()
            ? `<div class="learning-actions">
          ${button('delete', conflicts.length ? '保留旧版' : '忘记', 'text')}${controls()}
        </div>`
            : ''
        }
      </section>`;
    }
    function syncEngine() {
      const summary = body.querySelector('.learning-engine-name');
      if (!summary) return;
      const engine = getData().engines?.[k] || '';
      summary.textContent = engines[engine] || '仅本机';
      for (const control of body.querySelectorAll('[data-learn^="engine-"]')) {
        const tool = control.dataset.learn.slice(7);
        control.setAttribute('aria-pressed', String(tool === engine));
        control.disabled = !!tool && tool !== engine && !toolReady(tool);
      }
    }
    function toolChoices() {
      return Object.keys(engines).filter((tool) => (!member || member === k + '.' + tool) && toolReady(tool));
    }
    function toolSelector(forSave = false) {
      const tools = toolChoices();
      const title = forSave ? '冲突检查' : '检索方式';
      if (!tools.length) return `<small>${title} · 仅本机</small>`;
      const shared = forSave ? '新内容' : '查询';
      return `<div class="learning-method">
        <label>${title}<select name="memoryTool">
          <option value="local">仅本机</option>
          ${tools.map((tool) => `<option value="${tool}">${engines[tool]}</option>`).join('')}
        </select></label>
        <small hidden>仅发送${shared}和当前范围内已采用的条目给所选 Agent，可能产生费用。</small>
      </div>`;
    }
    function selectedTool() {
      const tool = body.querySelector('[name=memoryTool]')?.value || 'local';
      if (tool === 'local' || toolChoices().includes(tool)) return tool;
      feedback.textContent = '所选 Agent 当前不可用，请改用仅本机。';
      return '';
    }
    body.addEventListener('change', (event) => {
      if (event.target.name === 'memoryTool')
        body.querySelector('.learning-method small').hidden = event.target.value === 'local';
    });
    function draw(message = '') {
      displayedConflicts.clear();
      const items = records(k, member).sort(
        (a, b) => (b.last_seen || b.created) - (a.last_seen || a.created),
      );
      const pending = items.filter((x) => x.status === 'pending');
      const approved = items.filter((x) => x.status === 'approved').sort((a, b) => a.rank - b.rank);
      const archived = items.filter((x) => x.status === 'archived');
      const results = hits?.map((id) => approved.find((x) => x.id === id)).filter(Boolean);
      const canPin = approved.filter((x) => x.pinned).length < 5;
      const group = (name, rows) =>
        rows.length
          ? `<h4>${name} · ${rows.length}</h4>
           <div class="learning-group">${rows.map((x) => entry(x, canPin)).join('')}</div>`
          : '';
      const engine = getData().engines?.[k] || '';
      const choices = Object.keys(engines).filter((tool) => toolReady(tool) || tool === engine);
      body.innerHTML = `
        <div class="learning-filters">
          <select name="memoryScope" aria-label="记忆范围">
            <option value="">角色共享</option>
            ${people()
              .map(
                ([key, name]) =>
                  `<option value="${esc(key)}" ${member === key ? 'selected' : ''}>@${esc(name)} · 个人</option>`,
              )
              .join('')}
          </select>
          ${
            writable()
              ? `<input type="search" name="memoryQuery" aria-label="语义检索已采用的内容"
            placeholder="搜索已采用的内容" value="${esc(query)}">
            ${button('search', '搜索', 'text')}`
              : ''
          }
        </div>
        ${writable() ? toolSelector() : ''}
        ${
          results
            ? `<div class="learning-source"><span>「${esc(query)}」 · ${engines[searchEngine] || '仅本机'} · 按相关性排序</span>
          ${button('clear', '显示全部', 'text')}</div>
          ${group('匹配结果', results) || '<p>没有匹配的已采用内容，试试其他说法。</p>'}`
            : `
        <div class="learning-intro">
          <small>${ic('lock', 14)}${
            !writable()
              ? '只读预览，经验由本机项目管理。'
              : member
                ? '本项目内跨需求保留，派工时仅交给该成员的工具。已排队任务不变。'
                : '本项目同角色共享，已排队任务不变。'
          }</small>
          ${
            writable()
              ? `<div class="learning-create">
            ${member ? '' : button('knowledge', '添加知识', 'text')}
            ${button('new', member ? '添加记忆' : '补充经验')}</div>`
              : ''
          }
        </div>
        ${
          writable() && !member
            ? `<details class="learning-sidecar">
          <summary>自动提炼方式<span class="learning-engine-name"></span></summary>
          <p>新内容需确认后生效。派工按固定、相关性、提及次数和时间排序，经验、知识和个人记忆各选最多五条，由执行成员按需使用。</p>
          ${
            choices.length
              ? `<small>仅本次会话。选择模型后，新纠正会交给它提炼，每次消耗一次调用。忙碌或失败时保留本机提取。切换不会撤回已发出的请求。</small>
          <div class="learning-engines" role="group" aria-label="自动提炼方式">
            ${button('engine-', '仅本机')}
            ${choices.map((tool) => button('engine-' + tool, engines[tool])).join('')}
          </div><small class="learning-engine-status" role="status"></small>`
              : '<small>项目开启调用后可选模型辅助。</small>'
          }
        </details>`
            : ''
        }
        ${group(
          '待处理冲突',
          pending.filter((x) => x.conflicts?.length),
        )}
        ${group(
          '待复核',
          pending.filter((x) => !x.conflicts?.length),
        )}
        ${group(
          '下次派工',
          approved.filter((x) => x.active !== false),
        )}
        ${group(
          '备用',
          approved.filter((x) => x.active === false),
        )}
        ${
          archived.length
            ? `<details class="learning-history"><summary>已归档 · ${archived.length}</summary>
          <div class="learning-group">${archived.map((x) => entry(x)).join('')}</div></details>`
            : ''
        }
        ${
          !items.length
            ? member
              ? '<p>还没有个人记忆。可记录希望这位成员长期记住的偏好。</p>'
              : '<p>还没有角色经验。用经验记录做法，用知识保存项目约定与背景。</p>'
            : ''
        }`
        }`;
      body.querySelector('[name=memoryScope]').onchange = (event) => {
        member = event.target.value;
        kind = member ? 'personal' : 'practice';
        clearSearch();
        body.querySelector('[name=memoryScope]').focus();
      };
      const field = body.querySelector('[name=memoryQuery]');
      if (field) {
        field.onkeydown = (event) => {
          if (event.key === 'Enter' && !event.isComposing && !busy) {
            event.preventDefault();
            search();
          }
        };
        field.oninput = () => {
          if (!field.value && hits) clearSearch();
        };
      }
      syncEngine();
      feedback.textContent = message;
    }
    function clearSearch() {
      query = '';
      hits = null;
      draw();
      body.querySelector('[name=memoryQuery]')?.focus();
    }
    async function search() {
      if (!alive() || busy || !writable()) return;
      const field = body.querySelector('[name=memoryQuery]');
      const text = field.value.trim();
      if (!text) return clearSearch();
      const tool = selectedTool();
      if (!tool) return;
      busy = true;
      const controls = body.querySelectorAll('button:enabled,select,input');
      for (const control of controls) control.disabled = true;
      try {
        const result = await api({ op: 'memorySearch', role: k, member, query: text, tool });
        if (!alive()) return;
        hits = result.hits.map((hit) => hit.id);
        query = text;
        searchEngine = result.engine || 'local';
        draw();
        body.querySelector('[name=memoryQuery]')?.focus();
      } catch (error) {
        if (alive()) feedback.textContent = error.message || '检索失败，请稍后重试。';
      } finally {
        busy = false;
        for (const control of controls) control.disabled = false;
      }
    }
    function draft(item) {
      body.innerHTML = `
        <h3>重新提炼</h3>
        <div class="learning-original"><small>仅使用这条待复核经验</small><p>${esc(item.text)}</p></div>
        <label>提炼方式<select name="refineTool">
          <option value="local">本机规则 · 不调用模型</option>
          ${Object.entries(engines)
            .map(
              ([tool, name]) =>
                `<option value="${tool}" ${toolReady(tool) ? '' : 'disabled'}>${name} · ${toolReady(tool) ? '1 次调用' : '当前不可用'}</option>`,
            )
            .join('')}
        </select></label>
        <small class="learning-billing"></small>
        <div class="learning-actions" data-entry="${esc(item.id)}">
          ${button('back', '取消')}${button('preview', '预览提炼结果', 'cta')}
        </div>`;
      const select = body.querySelector('select');
      select.onchange = () => {
        const name = engines[select.value];
        body.querySelector('.learning-billing').textContent = name
          ? '点击预览将把上述一条经验发送给 ' + name + '，消耗 1 次调用。不会读取其他会话。'
          : '仅整理称谓和空白。预览后可继续编辑。';
      };
      select.onchange();
      select.focus();
    }
    function edit(text = '', refined = false) {
      const limit = limits[kind];
      const title = member ? '@' + getData().people[member] + ' · 个人记忆' : labels[kind];
      body.innerHTML = `
        <label>${refined ? '提炼结果' : esc(title)}<textarea name="experience" rows="5" autofocus
          placeholder="例如，调整导航后，在窄窗口验证主操作是否仍然可见。">${esc(text)}</textarea></label>
        <div class="learning-source"><span>${refined ? '另存为待复核经验，原记录保留。' : '仅本项目使用，确认采用后才生效。'}</span>
          <output aria-live="polite"></output></div>
        ${toolSelector(true)}
        <div class="learning-actions">${button('back', '取消')}${button('save', '保存待复核', 'cta')}</div>`;
      const field = body.querySelector('textarea');
      field.oninput = () => {
        const count = size(field.value.trim());
        body.querySelector('output').textContent = count + ' / ' + limit;
        field.setAttribute('aria-invalid', String(count > limit));
        body.querySelector('[data-learn=save]').disabled = !count || count > limit;
      };
      field.oninput();
      field.focus();
    }

    async function request(payload) {
      if (!writable() || !alive()) return;
      const engineStatus = payload.op === 'learnEngine' && body.querySelector('.learning-engine-status');
      const controls = [...body.querySelectorAll('button:enabled,textarea,select,input')];
      busy = true;
      for (const control of controls) control.disabled = true;
      (engineStatus || feedback).textContent = payload.op === 'learnModel' ? '正在提炼…' : '正在保存…';
      let accepted = false;
      try {
        const result = await api({ ...payload, request: crypto.randomUUID() });
        accepted = true;
        if (getData().project !== project) return;
        await refresh(true);
        if (!alive()) return;
        if (!writable()) return draw('当前仅可查看。');
        if (engineStatus) {
          engineStatus.textContent = '已更新自动提炼方式。';
          return;
        }
        feedback.textContent = '';
        if (payload.op === 'learnModel') {
          if (!result?.text?.trim()) {
            feedback.textContent = '没有可预览的提炼结果，请改用本机规则。';
            return;
          }
          edit(result.text, true);
        } else {
          query = '';
          hits = null;
          draw(
            payload.op === 'learn'
              ? '已记录。新内容待复核，重复内容已累计提及次数。'
              : {
                  approve: '已确认，可在下次派工或备用列表查看。',
                  replace: '已采用新内容，旧版可在归档中恢复。',
                  restore: '已恢复至待复核，确认后生效。',
                  pause: '已暂停，重新确认后才能使用。',
                  pin: '已固定，后续派工优先使用。',
                  unpin: '已取消固定。',
                  delete: '已忘记，历史记录保持不变。',
                }[payload.action],
          );
          feedback.focus();
        }
      } catch (error) {
        if (!alive()) return;
        if (accepted) {
          body.replaceChildren();
          feedback.textContent = '操作已完成，但列表刷新失败。请稍后重新打开角色经验，避免重复提交。';
        } else if (engineStatus) {
          engineStatus.textContent = error.message || '操作失败，请稍后重试。';
          return;
        } else feedback.textContent = error.message || '操作失败，请稍后重试。';
        feedback.focus();
      } finally {
        busy = false;
        for (const control of controls) control.disabled = false;
        if (alive() && engineStatus && body.contains(engineStatus)) {
          syncEngine();
          const active = modal.ownerDocument.activeElement;
          if (!modal.contains(active) || active === modal)
            body.querySelector('.learning-engines [aria-pressed="true"]')?.focus({ preventScroll: true });
        }
      }
    }

    pane.addEventListener('click', (event) => {
      const target = event.target.closest('[data-learn]');
      if (!target || !alive() || busy || !writable()) return;
      feedback.textContent = '';
      const op = target.dataset.learn;
      if (op.startsWith('engine-')) {
        if (target.getAttribute('aria-pressed') === 'true') return;
        return request({ op: 'learnEngine', role: k, tool: op.slice(7) });
      }
      if (op === 'search') return search();
      if (op === 'clear') return clearSearch();
      if (op === 'new' || op === 'knowledge') {
        kind = member ? 'personal' : op === 'knowledge' ? 'knowledge' : 'practice';
        return edit();
      }
      if (op === 'back') {
        draw();
        body.querySelector('button')?.focus();
        return;
      }
      if (op === 'save') {
        const text = body.querySelector('textarea').value.trim();
        if (!text || size(text) > limits[kind]) return;
        const tool = selectedTool();
        if (tool) return request({ op: 'learn', role: k, text, source, member, kind, tool });
        return;
      }
      const key = target.closest('[data-entry]')?.dataset.entry;
      const item = records(k, member).find((x) => x.id === key);
      if (!item) return draw('记录有变化，请核对后重试。');
      if (op === 'delete') {
        const row = target.closest('.learning-actions');
        row.innerHTML = `<small>${item.conflicts?.length ? '放弃这条新内容，继续沿用旧版。' : '仅清除此条，保留历史记录。'}</small>${button('back', '取消')}${button('remove', '确认忘记')}`;
        row.querySelector('button').focus();
        return;
      }
      if (op === 'remove') return request({ op: 'learnReview', key, action: 'delete' });
      if (['pin', 'unpin', 'pause'].includes(op) && item.status === 'approved')
        return request({ op: 'learnReview', key, action: op });
      if (op === 'restore' && item.status === 'archived')
        return request({ op: 'learnReview', key, action: 'restore' });
      if (item.status !== 'pending') return draw('这条经验已采用。');
      if (op === 'replace') {
        const previous = displayedConflicts.get(key);
        if (!previous || JSON.stringify(previous) !== JSON.stringify(item.conflicts?.map((x) => x.id)))
          return draw('冲突内容已变化，请重新核对。');
        return request({ op: 'learnReview', key, action: 'replace', previous });
      }
      if (op === 'approve') return request({ op: 'learnReview', key, action: 'approve' });
      if (member || item.kind === 'knowledge') return;
      kind = 'practice';
      if (op === 'draft') return draft(item);
      if (op === 'preview') {
        const tool = body.querySelector('select').value;
        if (tool === 'local') return edit(localDraft(item.text), true);
        if (!toolReady(tool)) {
          feedback.textContent = '工具不可用，请改用本机规则。';
          return;
        }
        return request({ op: 'learnModel', key, tool });
      }
    });
    const initial = typeof optionalText === 'string' ? optionalText.trim() : '';
    if (initialQuery && writable()) {
      draw();
      body.querySelector('[name=memoryQuery]').value = initialQuery;
      search();
    } else if ((initial || member) && writable()) edit(initial);
    else draw();
  }
  return { openLearning, learningRow };
}
