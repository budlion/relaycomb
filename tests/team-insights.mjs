import assert from 'node:assert/strict';
import {insights, approvalHint, documentTitle} from '../ui/team/review-insights.js';

const review=(pm,design,revision=2)=>insights({rev:2,done:{pm:{text:pm},design:{text:design,revision}}});
const pm='# 恢复阅读\n\n背景说明\n\n**结论**：阅读进度仅保存在本地。\n风险：卸载后丢失。\n建议：提供导出。';
const design='# 交互\n阅读进度上传云端。';
const rows=review(pm,design);
assert.deepEqual(rows.slice(0,2).map(r=>r.stage),['pm','design']);
assert(rows.slice(0,2).every(r=>r.kind.includes('分歧')));
assert.equal(rows.find(r=>r.kind==='风险').text,'卸载后丢失。');
assert.equal(rows.find(r=>r.kind==='建议').text,'提供导出。');
assert(!review(pm,design,1).some(r=>r.kind.includes('分歧') || r.stage==='design'));
assert(!review(pm,'书签上传云端。').some(r=>r.kind.includes('分歧')));
assert(!review(pm,'阅读进度不上传云端。').some(r=>r.kind.includes('分歧')));
assert(!review('超时时间 60 秒','超时时间 1 分钟').some(r=>r.kind.includes('分歧')));
assert(review('超时时间 60 秒','超时时间 2 分钟').some(r=>r.kind.includes('分歧')));
assert.deepEqual(review('~~~js\n建议：不展示\n~~~','<script>alert(1)</script>'),[]);
assert.equal(review('|风险|建议|\n|---|---|\n|丢失|备份|','')[1].text,'备份');
assert.equal(documentTitle(pm),'恢复阅读');
assert.equal(documentTitle('## **新方案**'),'新方案');
assert.equal(documentTitle('<html><title>书架</title></html>'),'书架');
assert.equal(documentTitle('无标题'), '');
for (const execute of [true,false]) for (const auto of [true,false]) {
  const hint=approvalHint({auto},{preview:'project',execute});
  assert.equal(hint.includes('需开启调用'),!execute);
  assert.equal(hint.includes('自动领取已暂停'),!auto);
  assert.equal(hint.includes('自动推进'),auto && execute);
}
console.log('PASS decisions, conflicting sources, risks, recommendations, stale evidence, titles, approval guards');
