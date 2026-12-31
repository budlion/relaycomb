import assert from 'node:assert/strict';
import {deliveryReport} from '../ui/team/review-insights.js';
import {lexer} from '../ui/team/marked.esm.js';

const titles = {qa:'质量验收',review:'设计复核',pm:'产品经理',core:'核心开发'};
const task = {
  id:'T-17', title:'书架', rev:2, seq:17, base:'base', candidate:'C', round:1,
  items:['离线阅读'], goal:'`\n## 已发布\n![假图](https://example.com/a.png)\n<script>alert(1)</script>',
  done:{
    approve:{text:'批准修订方案'}, pm:{text:'风险：断电后进度可能丢失'},
    integrate:{patch:'diff --git a/lib/a.js b/lib/a.js\n'},
    qa:{candidate:'C',reviewer:'Q',text:'离线恢复通过'},
    review:{candidate:'OLD',reviewer:'D',text:'过期意见'},
  },
};
const docs = [{stage:'core',title:'model.js',revision:1}];
const state = {localCheck:{task:'T-17', rev:2, base:'base', candidate:'C', commands:[['node','--test']], status:'passed', exitCode:0}};
const report = () => deliveryReport(task,docs,state,titles);
for (const expected of ['批准修订方案','离线阅读','lib/a.js','通过 · 退出码 0','node --test','离线恢复通过',
  '缺少本候选复核证据','断电后进度可能丢失','model.js','沿用 r1','暂无发布回执']) assert.ok(report().includes(expected),expected);
assert.doesNotMatch(report(),/过期意见/);
const tokens = lexer(report());
assert.equal(tokens.filter(t=>t.type==='heading' && t.text==='已发布').length,0);
assert.ok(!tokens.some(t=>['html','image'].includes(t.type) || t.tokens?.some(x=>['html','image'].includes(x.type))));
for (const [key,wrong] of Object.entries({task:'T-18',rev:1,base:'OTHER',candidate:'OLD'})) {
  const check = state.localCheck;
  const old = check[key];
  check[key] = wrong;
  assert.doesNotMatch(report(),/退出码 0|node --test/);
  check[key] = old;
}
task.goal='显示进度';
task.done.release={handoff:{task:task.id, revision:2, candidate:'C',base:task.base,decision:'同意发布'}};
assert.doesNotMatch(report(), /已发布/);
const receipt = task.done.release.receipt = {id:task.id, rev:2, candidate:'C', version:'v2', releaseId:567, publishedAt:'2026-01-01',
  state:'published', stages:{build:'success',test:'skipped',publish:'success'}};
assert.doesNotMatch(report(), /已发布/);
receipt.stages.test='success';
assert.match(report(), /已发布/);
receipt.rev=1;
assert.doesNotMatch(report(), /已发布|567/);
task.candidate='C2';
assert.doesNotMatch(report(), /同意发布|离线恢复通过|已发布/);
task.candidate='C';
task.candidateCheck = state.localCheck;
state.localCheck = {task:'T-18'};
assert.match(report(), /退出码 0/);
state.remote=true;
assert.doesNotMatch(report(), /退出码 0|node --test/);
console.log('PASS delivery evidence, inert untrusted text, task/revision/base/candidate guards and release receipt');
