// Extract evidence locally. Never interpret document markup as UI or instructions.
import {lexer} from './marked.esm.js';

export function approvalHint(task, state) {
  const off = state.preview === 'project' && !state.execute;
  return !task.auto ? (off ? '需开启调用 · 自动领取已暂停' : '自动领取已暂停') :
    off ? '批准后需开启调用' : '批准后自动推进';
}

function plain(tokens) {
  return tokens.map(t => ['html','image'].includes(t.type) ? '' :
    t.tokens ? plain(t.tokens) : t.text || ' ').join('').trim();
}
function parse(text) {
  try { return lexer(text.replace(/data:[^\s)]+;base64,[\w+/=]+/g,'')); }
  catch { return []; }
}
export function documentTitle(text, title) {
  const heading = /^\s*</.test(text) ? text.match(/<title>\s*([^<]{1,80})<\/title>/i)?.[1] :
    /^\s*#/.test(text) || /^# /m.test(text) ? plain(parse(text).find((t,i)=>t.type==='heading' && (!i || t.depth===1))?.tokens || []) : '';
  const name = typeof title==='string' && title.trim() || heading?.trim();
  return name && name.length<=80 && !/^(概述|背景|摘要|结论|风险|建议|待确认问题)$/.test(name) ? name : '';
}

const category = /^(待确认问题|待确认|未决问题|待决策|存在分歧|分歧|风险|建议|下一步|结论|决策|摘要)(?:[：:\s]+|$)/;
function evidence(stage, text) {
  const rows=[];
  let section='';
  function line(value) {
    value=value.trim().replace(/^模拟回复\s*·\s*/,'');
    if (!value || /^(data:|<|\{)/.test(value)) return;
    const match=value.match(category);
    const body=match ? value.slice(match[0].length) : value;
    if (body) rows.push({stage,kind:match?.[1] || section,text:body});
    else section=match[1];
  }
  function visit(tokens) {
    for (const t of tokens) {
      if (t.type==='heading') {
        const title=plain(t.tokens);
        section='';
        if (category.test(title)) line(title);
      } else if (t.type==='list') t.items.forEach(item=>visit(item.tokens));
      else if (t.type==='table') {
        const heads=t.header.map(c=>plain(c.tokens));
        for (const row of t.rows) {
          if (heads.some(h=>category.test(h))) row.forEach((c,i)=>line(heads[i]+'：'+plain(c.tokens)));
          else line(row.map(c=>plain(c.tokens)).join('：'));
        }
      } else if (t.type==='paragraph' || t.type==='text')
        plain(t.tokens || [t]).split(/\n/).forEach(line);
    }
  }
  visit(parse(text));
  return rows;
}

// Flag only comparable claims. Keep the exact source text and both roles.
function claims(rows) {
  const result=new Map();
  for (const row of rows) {
    if (/[?？]|待确认|假设|可能/.test(row.text)) continue;
    for (const s of row.text.split(/[。；]/)) {
      const put=(key,value)=>result.set(key,{value,row});
      if (/无需登录|免登录|不必登录/.test(s)) put('登录',false);
      else if (/必须登录|强制登录|需先登录/.test(s)) put('登录',true);
      const subject=s.match(/阅读进度|书签|存档|用户数据|历史记录/)?.[0];
      if (subject && /仅保存在本地|仅本地|仅本机|只存本地|不上传云端/.test(s)) put(subject,false);
      else if (subject && /上传云端|同步到云端|开启云同步/.test(s) && !/不|禁止|关闭/.test(s)) put(subject,true);
      for (const [,key,n,unit] of s.matchAll(/(超时时间|重试上限|最大人数|最大文件大小)[为是：: ]*(\d+)\s*(秒|分钟|次|人|MB)/g))
        put(key,Number(n)*(unit==='分钟'?60:1));
    }
  }
  return result;
}

export function insights(task) {
  const [pm,design]=['pm','design'].map(stage=>{
    const doc=task.done[stage];
    return doc?.text && (doc.revision ?? doc.rev ?? task.rev)===task.rev ? evidence(stage,doc.text) : [];
  });
  const right=claims(design), result=[];
  for (const [key,a] of claims(pm)) {
    const b=right.get(key);
    if (b && a.value!==b.value)
      for (const item of [a,b]) result.push({...item.row,kind:key+'可能有分歧'});
  }
  for (const rows of [pm,design]) {
    const primary=rows.find(r=>/结论|决策|摘要/.test(r.kind)) || rows.find(r=>!r.kind);
    if (primary) result.push(primary);
    for (const pattern of [/分歧|待确认|待决策|未决/,/风险/,/建议|下一步/]) {
      const row=rows.find(r=>pattern.test(r.kind));
      if (row) result.push(row);
    }
  }
  return result.filter((r,i)=>!result.slice(0,i).some(p=>p.stage===r.stage && p.text===r.text));
}

// A read-only snapshot derived from the same evidence as the document tabs.
// Keep quoted names and notes inert even when they contain Markdown or newlines.
function quote(value) {
  const s = String(value ?? '').replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  if (!s) return '未记录';
  const fence = '`'.repeat(1 + (s.match(/`+/g) || []).reduce((n,m)=>Math.max(n,m.length),0));
  return fence + ' ' + s + ' ' + fence;
}

export function deliveryReport(t, docs, state, titles) {
  const {done, rev, candidate, id} = t;
  const current = entry => entry && (entry.revision ?? entry.rev ?? rev) === rev;
  const matches = entry => candidate && entry?.candidate === candidate && current(entry);
  const check = !state.remote && (t.candidateCheck || state.localCheck);
  const verified = matches(check) && check.task === id && check.rev === rev && check.base === t.base;
  const release = done.release;
  const handoff = release?.handoff;
  const linked = matches(handoff) && handoff.task === id && handoff.revision === rev && handoff.base === t.base;
  const r = linked && matches(release.receipt) && release.receipt.id === id && release.receipt.rev === rev
    ? release.receipt : null;
  const publish = r?.state === 'published' && r.releaseId && r.publishedAt &&
    ['build','test','publish'].every(key=>r.stages?.[key] === 'success')
    ? '已发布' : ({failed:'发布失败', packed:'已打包，未发布', checking:'等待回执', waiting:'等待流水线'})[r?.state]
      || (r || release?.receipt ? '回执待核验' : '暂无发布回执');
  const out = [
    '# 交付报告 · ' + quote(t.title),
    (state.preview === 'sample' ? '离线示例 · ' : '') + quote(id) + ' · r' + rev +
      ' · 快照 ' + quote(t.seq) + ' · ' + publish,
    '任务更新后，请从对话重新打开报告查看最新证据。',
    '## 需求与版本',
    '原始目标　' + quote(t.goal || t.title),
    ...(t.items || []).map(item => '- ' + quote(item)),
    '方案批准　' + (current(done.approve) ? quote(done.approve.text) : '待确认'),
    'Git 基线　' + quote(t.base),
    '候选　' + (candidate ? 'c' + t.round + ' · ' + quote(candidate) : '尚未组装'),
  ];
  if (candidate) {
    const files = [...(done.integrate?.patch || '').matchAll(/^diff --git a\/(.+?) b\/.*$/gm)];
    out.push('变更文件　' + (files.map(m=>quote(m[1])).join('、') || '请核对候选补丁'));
  }
  out.push('## 验证与复核');
  if (verified) {
    const status = {passed:'通过',failed:'失败',running:'执行中',interrupted:'中断',stopped:'已停止'};
    out.push('本地验证　' + (status[check.status] || '待核验') +
      (Number.isInteger(check.exitCode) ? ' · 退出码 ' + check.exitCode : ''));
    for (const command of check.commands || []) out.push('- ' + quote(command.join(' ')));
    if (check.sourceSha256) out.push('验证源码 SHA-256　' + quote(check.sourceSha256));
  } else out.push(state.remote ? '本地验证　请在主机查看' : '本地验证　当前快照无匹配的验证记录');
  for (const stage of ['qa','review']) {
    const v = done[stage];
    out.push(titles[stage] + '　' + (matches(v) && v.reviewer && v.text
      ? '人工登记 · ' + quote(v.reviewer) + ' · ' + quote(v.text) : '缺少本候选复核证据'));
  }
  const risks = insights(t).filter(row=>/风险|分歧|待确认|未决/.test(row.kind))
    .map(row=>quote(titles[row.stage]) + ' · ' + quote(row.text));
  for (const [stage,reason] of Object.entries(t.problems || {}))
    risks.push(quote(titles[stage] || stage) + ' · ' + quote(reason));
  out.push('## 风险与待核对项', ...(risks.length ? risks.map(x=>'- ' + x) : ['未提取到明确风险，仍需核对原文。']));
  out.push('## 发布核查', '发布决定　' + (linked ? quote(handoff.decision) : '暂无匹配交接单'), publish);
  if (r) {
    out.push('版本　' + quote(r.version));
    if (r.run) out.push('流水线　' + quote(r.repo) + ' · ' + quote(r.workflow) + ' · #' + quote(r.run));
    if (r.digest) out.push('交付包 SHA-256　' + quote(r.digest));
    if (r.releaseId) out.push('发布编号　' + quote(r.releaseId) + ' · ' + quote(r.publishedAt));
    if (r.stages) out.push(...['build','test','publish'].map((key,i)=>
      '- ' + ['构建','自动化测试','发布'][i] + ' · ' + quote(r.stages[key])));
  }
  const accepted = docs.filter(doc=>!['qa','review'].includes(doc.stage) || matches(done[doc.stage]));
  out.push('## 已采纳交付物', ...(accepted.length ? accepted.map(doc =>
    '- ' + quote(titles[doc.stage] || doc.stage) + ' · ' + quote(doc.title) +
    (doc.revision !== rev ? ' · 沿用 r' + doc.revision : '')) : ['暂无可查看的产物']));
  return out.join('\n\n');
}
