// A handoff is a decision. Only a host-verified receipt can change its state.
const labels = { packed: '已打包', waiting: '等待外部执行', checking: '等待发布回执',
  unverified: '待核对流水线', unknown: '需核对运行编号', failed: '发布失败', published: '已发布' };
const stages = {build:'构建', test:'自动化测试', publish:'发布'};
export function releaseLabel(t) {
  const r = t?.done.release?.receipt;
  if (r?.delayed) return '回执重连中';
  if (r?.state === 'waiting') {
    const active = Object.keys(stages).find(k => r.stages?.[k] === 'in_progress');
    if (active) return stages[active] + '中';
  }
  return labels[r?.state] || '决定已记录';
}

export function releasePanel(t, { note, ctl, owner }) {
  const { receipt: r, handoff } = t.done.release;
  const git = handoff.template.kind === 'git';
  let body = ctl('handoff', r ? '导出交接单与回执' : '导出发布交接单', 'down', 'tinted');
  if (r) {
    const summary = [r.version, r.repo || '本地交付包', r.workflow, r.run && '#' + r.run,
      r.publishedAt, r.reason, r.digest && 'SHA-256 ' + r.digest].filter(Boolean).join(' · ');
    if (r.stages) {
      const status = {success:'通过',failure:'失败',skipped:'跳过',in_progress:'执行中',queued:'等待'};
      body += note(Object.entries(stages).map(([key,title]) => title + ' ' +
        (status[r.stages[key]] || '待核验')).join(' · '));
    }
    body += note(summary);
    if (r.state === 'unknown') body += note('请求可能已送达。请关联原运行编号，不要重复发布。', 'amber');
    if (r.delayed) body += note('暂时无法核验。正在重连，不会重新触发工作流。');
  }
  if (!owner || !['git', 'local'].includes(handoff.template.kind)) return body;
  if (!r || r.state === 'failed')
    body += ctl('releasePlan', git ? '核对 GitHub 发布' : '生成候选交付包', 'send');
  else if (r.state === 'packed') body += ctl('releaseBundle', '下载交付包', 'down');
  else if (r.state !== 'published') body += ctl('releaseStatus', r.run ? '核验发布回执' : '关联原运行编号', 'check');
  return body;
}

export async function releaseAction(op, t, { api, refresh, openBox, modal, field, note, identity, flash }) {
  const target = t.done.release.handoff.template;
  const receipt = t.done.release.receipt;
  const git = target.kind === 'git';
  const value = name => modal.querySelector('[name="' + name + '"]')?.value.trim();
  const send = (op, extra) => api({ ...identity(t), op, ...extra });
  if (op === 'releaseBundle') {
    const {zip} = await send(op);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(zip), c => c.charCodeAt(0))], {type:'application/zip'}));
    link.download = t.id + '-' + receipt.version + '.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return;
  }
  if (op === 'releaseStatus') {
    const check = async run => {
      const result = await send(op, {run});
      if (run) modal.close();
      await refresh(true);
      flash(labels[result.state]);
    };
    if (receipt.run) return check();
    return openBox('关联原工作流', note('请求可能已送达。请从 GitHub Actions 查找本次运行，避免重复发布。') +
      field('run','运行编号','',true), '核验', () => check(Number(value('run'))));
  }
  const form = field('version',git ? '已推送的版本标签' : '交付包版本',receipt?.version || '',true) +
    (git && !target.target ? field('workflow','发布工作流文件名（仅有一个时可留空）','',true) : '');
  openBox(git ? '核对 GitHub 发布' : '本地打包', form + note(git ?
    '只读取 GitHub 配置。标签提交必须与核准补丁完全匹配，工作流需支持 workflow_dispatch，构建、测试和发布的任务或步骤分别命名为 Build、Test、Publish。' :
    '仅包含核准文件、补丁和交接单，不编译应用，不上传。'), '核对范围', async () => {
    const {token, plan} = await send('releasePlan', {version:value('version'), workflow:value('workflow')});
    if (!modal.open || !modal.querySelector('[name=version]')) return;
    const destination = git ? [plan.repo, plan.workflow, plan.version].join(' · ') : t.id + '-' + plan.version + '.zip';
    const description = note(destination) + note(t.title + ' · ' + (git ? '提交 ' + plan.sha : '候选 ' + plan.candidate));
    openBox(git ? '执行发布工作流？' : '生成交付包？',
      description + (git ? note('将以当前 GitHub 账号触发该工作流，可能产生费用并公开发布。将自动读取进度和回执，重启后继续核验。','amber') : note('仅生成本地 ZIP，不编译、不上传。')),
      git ? '触发 GitHub 发布' : '生成 ZIP', async () => {
        const result = await send('releaseStart', {token, confirm:true});
        modal.close();
        await refresh(true);
        flash(labels[result.state]);
      });
  });
}
