// Keep management intents local, including malformed payloads and unknown IDs.
function intent(text) {
  const raw = text.trim();
  if (!raw) return { action: 'list' };
  const index = raw.indexOf('{');
  const command = (index < 0 ? raw : raw.slice(0, index)).trim();
  // Parse the leading action only. A request mentioning an update to a template
  // inside a longer sentence is not permission to open the plugin manager.
  const verb = /^(安装|导入|更新|重装|升级|移除|删除|卸载|导出|install\b|import\b|update\b|remove\b|uninstall\b|export\b)\s*/i;
  const subject = /工作流|插件|workflow|模板|template|plugin/i;
  const manage = /^(?:请|帮我|请帮我)?\s*(?:列出|查看|管理|显示|打开)?\s*(?:(?:已安装|所有|全部)的?)?\s*(?:(?:workflow|工作流)\s*)?(?:模板|插件)(?:列表|管理)?[。？?]?$/i;
  const slash = /^\/(?:模板|工作流|插件|workflow|plugins?|template)/i.test(command);
  if (manage.test(command)) return { action:'list' };
  const body = command.replace(/^\/(?:模板|工作流|插件|workflow|plugins?|template)\s+/i, '')
    .replace(/^\/?(?:请帮我|帮我|请)?\s*(?:把|将)?\s*/, '');
  const actionWord = body.match(verb)?.[1];
  const action = !actionWord ? 'list' : /移除|删除|卸载|remove|uninstall/i.test(actionWord) ? 'remove'
    : /导出|export/i.test(actionWord) ? 'export' : 'install';
  const manifest = (!command || /^```(?:json)?$/i.test(command) || slash) && /"schemaVersion"\s*:/.test(raw) && /"nodes"\s*:/.test(raw);
  if (!slash && !manifest && !(actionWord && subject.test(command))) return null;
  if (manifest || (action === 'install' && index >= 0)) {
    return { action: 'install', source: raw.slice(index).replace(/\s*```\s*$/, '') };
  }
  const target = body.replace(verb, '')
    .replace(/^(?:(?:工作流|workflow)\s*)?(?:模板|插件|template|plugins?)\s*/i, '')
    .replace(/^(?:工作流|workflow)\s+/i, '')
    .replace(/\s*(?:(?:工作流|workflow)\s*)?(?:模板|插件|template|plugins?)[。！!]?$/i, '')
    .replace(/^[\s:：「“"]+|[\s」”"。！!]+$/g, '').toLowerCase();
  return { action, target };
}

const reviewName = { project: '跟随项目', parallel: '并行评审', serial: '串行评审' };

export function workflowPlugins({api, refresh, openBox, modal, esc, ic, flash, getData}) {
  const plugins = () => getData().workflowPlugins || [];
  const owner = () => getData()?.writable && !getData().remote && Array.isArray(getData().workflowPlugins);
  const current = id => plugins().find(p => p.id === id && p.installed);
  const summary = p => `<div class="wf-caption"><strong>${esc(p.name)}</strong>
    <small>${esc(p.id)} · v${esc(p.version)} · ${p.count ?? Object.keys(p.nodes).length} 个节点</small></div>`;
  const button = (key, title, id = '', icon = '') =>
    `<button type="button" data-wf="${key}" data-id="${esc(id)}" title="${esc(title)}" aria-label="${esc(title)}">${icon ? ic(icon, 16) : esc(title)}</button>`;
  function box(title, body, confirm, fn) {
    openBox(title, `<section class="wf-plugins">${body}<div role="alert"></div></section>`, confirm, fn);
    const root = modal.querySelector('.wf-plugins');
    root.addEventListener('click', e => {
      const btn = e.target.closest('[data-wf]');
      if (!btn || modal.querySelector('[data-act=confirm]:disabled')) return;
      const {wf, id} = btn.dataset;
      if (wf === 'import') return importer();
      if (wf === 'pick') return root.querySelector('#wf-file').click();
      if (wf === 'edit') return importer(root.querySelector('#wf-source').textContent);
      const plugin = plugins().find(p => p.id === id);
      if (plugin) select(wf, plugin);
    });
    return root;
  }
  function list(message = '') {
    const rows = plugins().map(p => `<div class="wf-row">
      ${summary(p)}${p.installed ? button('export', '导出 ' + p.name, p.id, 'arrow') + button('remove', '移除', p.id)
        : button('install', '安装', p.id)}</div>`).join('');
    box('工作流模板', `<div class="wf-row"><span>${getData().preview === 'sample' ? '离线示例 · 临时生效' : '当前项目'}</span>${button('import','导入模板')}</div>
      ${rows || '<p>还没有模板。选择 JSON 文件或粘贴模板内容。</p>'}
      <small>也可以输入「安装 Godot 模板」或「移除模板 Godot」。</small>`)
      .querySelector('[role=alert]').textContent = message;
  }
  function importer(source = '') {
    const root = box('导入工作流模板', `<div class="wf-row">
      <label for="wf-json">粘贴 JSON</label>${button('pick','选择文件')}</div>
      <textarea id="wf-json" spellcheck="false" rows="7" placeholder="工作流模板 JSON · v1">${esc(source)}</textarea>
      <input hidden id="wf-file" type="file" accept=".json,application/json">
      <small>先检查模板和角色指令，确认后安装。</small>`, '预览', () => {
        let manifest;
        const json = root.querySelector('#wf-json').value;
        if (new TextEncoder().encode(json).length > 48 * 1024) throw Error('模板内容不能超过 48 KiB。');
        try { manifest = JSON.parse(json); }
        catch { throw Error('无法解析 JSON，请检查模板文件或粘贴完整内容。'); }
        return preview({manifest}, root);
      });
    const input = root.querySelector('#wf-file');
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      const field = root.querySelector('#wf-json');
      const error = root.querySelector('[role=alert]');
      const confirm = modal.querySelector('[data-act=confirm]');
      error.textContent = field.value = '';
      confirm.disabled = field.disabled = root.querySelector('[data-wf=pick]').disabled = true;
      try {
        if (file.size > 48 * 1024) error.textContent = '模板文件不能超过 48 KiB。';
        else field.value = await file.text();
      } catch { error.textContent = '读取失败，请重新选择文件或直接粘贴。'; }
      finally {
        input.value = '';
        confirm.disabled = field.disabled = root.querySelector('[data-wf=pick]').disabled = false;
        field.focus();
      }
    };
  }
  async function apply(payload, message) {
    if (!owner()) throw Error('仅本机项目所有者可更改模板。');
    await api({...payload, confirmed:true});
    modal.close();
    try { await refresh(true); flash(message); }
    catch { flash(message + '，稍后自动刷新。', true); }
  }
  async function preview(payload, root) {
    const {manifest:m, digest} = await api({op:'pluginPreview', ...payload});
    if (!root.isConnected || !modal.open) return;
    const old = current(m.id);
    const roles = Object.entries(m.nodes).map(([key, n]) =>
      `<details><summary>${esc(n.name)} · ${esc(key)}</summary>
        <small>${esc([n.kind,n.target,n.skill].filter(Boolean).join(' · '))}</small>
        <p>${esc(n.instructions)}</p></details>`).join('');
    box(old ? '更新工作流模板' : '安装工作流模板', `<div class="wf-preview">
      ${summary(m)}<small>${m.scope === 'godot' ? 'Godot 项目' : '自动匹配文件'} · ${esc(reviewName[m.review])}</small>
      ${old ? `<p>将替换同 ID 的「${esc(old.name)}」v${esc(old.version)}。</p>` : ''}
      <p>仅供本项目新需求选择，已有任务不变。安装时不运行脚本。执行时会把以下指令交给 Agent，请核对来源。</p>
      ${roles}
      ${payload.manifest ? button('edit','返回编辑') + '<span hidden id="wf-source">' + esc(JSON.stringify(m)) + '</span>' : ''}
      </div>`, old ? '确认更新' : '确认安装',
      () => apply({op:'pluginInstall', ...payload, digest, previous:old?.digest ?? null}, '已' + (old ? '更新' : '安装') + '「' + m.name + '」'));
  }
  function select(action, p) {
    if (action === 'remove' && p.installed) {
      box('移除工作流模板', summary(p) + '<p>新需求将无法选择此模板。已有任务及交付记录保留。</p>',
        '确认移除', () => apply({op:'pluginRemove', pluginId:p.id, previous:p.digest}, '已移除「' + p.name + '」'));
    } else if (action === 'install' && !p.installed && p.builtin) {
      const root = box('安装工作流模板', '<p role="status">正在检查内置模板…</p>');
      preview({pluginId:p.id}, root).catch(err => {
        if (root.isConnected && modal.open) list(err.message);
      });
    } else if (action === 'export' && p.installed) {
      box('导出工作流模板', summary(p) + '<p>导出包含角色指令的 JSON 文件，请在分享前检查内容。</p>', '导出', async () => {
        const {manifest} = await api({op:'pluginExport', pluginId:p.id});
        box('工作流模板 JSON', `<textarea readonly rows="9" id="wf-json" aria-label="模板 JSON">${esc(JSON.stringify(manifest,null,2))}</textarea>`,
          '下载文件', () => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([JSON.stringify(manifest)], {type:'application/json'}));
            a.download = p.id + '.workflow.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          });
      });
    } else list(p.installed ? '已安装此模板。更新请导入新版本。' : '尚未安装此模板。');
  }
  return function open(text = '') {
    const request = intent(text);
    if (!request) return false;
    const {action, target, source} = request;
    if (!owner()) flash('请在本机可写项目中管理工作流模板。');
    else if (action === 'list') list();
    else if (action === 'install' && !target) importer(source);
    else {
      const matches = plugins().filter(p => [p.id,p.name].some(x => x.toLowerCase() === target));
      if (matches.length === 1) select(action, matches[0]);
      else if (!matches.length && action === 'install') importer();
      else list(target ? '找不到唯一匹配的模板，请从列表选择。' : '');
    }
    return true;
  };
}
