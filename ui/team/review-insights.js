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
