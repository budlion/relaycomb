# 候选交接单 / Candidate handoff

需求与版本 / Request revision ____ · 基线 / Base ____ · 候选 / Commit ____ · 资产摘要 / Asset hash ____

引擎与导出模板 / Engine and templates ____ · 平台与硬件 / Hardware ____ · 种子 / Seed ____ · 预算与实际 / Budget and actual ____

|ID|操作与预期 / Action and expected result|实际、证据、负责人 / Result, evidence, owner|
|---|---|---|
|G01|干净导入与导出，无缺失依赖 / Clean import and export without missing dependencies|待验 Pending|
|G02|固定输入走两条路径，胜败与重试可复现 / Replay routes, win, loss and retry|待验 Pending|
|G03|重启后状态相同，奖励只结算一次 / Restore once across processes|待验 Pending|
|G04|全景、近景、昼夜与双语无遮挡 / Inspect cameras, light and both locales|待验 Pending|
|G05|按约定设备记录帧耗时与内存，连续回访无持续增长 / Measure frame time and memory across revisits|待验 Pending|
|G06|缺资源、无效存档或过期候选应阻止误放行 / Detect missing assets, invalid saves and stale evidence|待验 Pending|
|G07|解压后验签并启动，核对摘要 / Verify signature, digest and launch after extraction|待验 Pending|

QA 签名 ____ · 视觉复核 / Visual reviewer ____ · 例外 / Exceptions ____ · 未解决问题 / Open issues ____

包摘要 / ZIP SHA-256 ____ · 签名 / Signature ____ · 公证 / Notarization ____ · 渠道 / Channel ____ · 存档回退 / Save rollback ____

默认待审 / Pending by default. 不适用项须说明理由。跳过不算通过。Only mark N/A with a reason. A skipped test is not a pass.
