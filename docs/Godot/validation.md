# 验收与复测 / Validation

使用合成项目。所有命令从 RelayComb 仓库根目录运行。Use synthetic fixtures from the repository root.

|命令 / Command|通过条件 / Expected|
|---|---|
|`python3 -IB docs/Godot/verify.py`|中英文各 14 个节点，拒绝冲突和无效字段 / Validate both sets and reject conflicts|
|`python3 -IB tests/test_team_profiles.py`|快照重启后可读，原项目配置不变，拒绝未知模板 / Snapshot survives reopening and preserves defaults|
|`node tests/team-godot.cjs`|需 Playwright，可附 Chrome 可执行文件路径。检查两种宽度、选择、创建与恢复默认 / Check two widths, selection, creation and reset|
|`python3 -IB -m unittest discover -s tests -p 'test_team*.py'`|团队模块回归 / Team regression suite|

**范围 / Scope** · 测试仅覆盖工作台。实际游戏的画面、性能、签名及发布证据用 [验收单](acceptance.md) 逐次记录。These checks do not approve a game release.
