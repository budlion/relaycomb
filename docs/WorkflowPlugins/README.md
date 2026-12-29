# 工作流模板插件 v1

[JSON Schema](schema.json) · [可直接导入的离线优先示例](example.json) · [团队工作台](../Team.md)

在项目主机的主对话输入 `/模板`，也可通过「/ 技能 → 工作流模板」进入。离线示例中更改仅在本次会话有效。

1. 输入「安装模板」，选择本地 JSON 或粘贴内容。预览名称、版本、文件规划、评审顺序及每个覆盖节点的指令。确认后立即出现在「新建需求 → 开发模板」，项目默认选项保持不变。
2. 输入「导出模板 offline-first」查看 JSON 或下载。相同 ID 的更新须递增版本并再次确认。如需保留多个变体，请改用不同 ID。
3. 输入「移除模板 offline-first」并确认。自定义模板需从文件重新导入。内置模板可说「移除 Godot 模板」和「安装 Godot 模板」。已创建需求和排队任务均保留当时的节点配置。

## 文件约定

使用 UTF-8 JSON，文件和规范化内容各不超过 48 KiB。只接受协议内字段。schemaVersion 须为整数 1，version 为三段数字，每段最多九位且无多余前导零。id 以小写英文字母开头，由小写字母、数字及分隔用的单个短横线组成，最长 48 字符。default 为项目默认，godot 保留给内置原件。名称为 1 至 36 个可打印字符。

| 字段 | 含义 |
| --- | --- |
| scope | auto 沿用项目文件规划，godot 在未选文件时规划 GDScript |
| review | 可省略。project 沿用项目策略，serial 先质量再设计，parallel 并行复核 |
| nodes | 至少覆盖一项。未列出的节点保留项目配置。可用键见 Schema |
| 节点 | 必填 name、instructions（1 至 1200 字）、kind 和空字符串 target。普通节点 kind 为 role，release 为 git、local 或 custom |
| skill | 可选。使用当前主机支持的 [Skill ID](../../src/fs_team_skills.py)，如 apple。安装时校验 |

项目主机以 SQLite 记录模板。预览返回规范化 JSON 的 SHA-256，确认时同时比对预览摘要与原安装摘要。并发变更后须重新预览。摘要用于核对内容，不能证明来源。请检查指令是否可信，执行时会将其交给所选 Agent。

v1 复用工作台节点和依赖关系，支持调整复核顺序。安装不运行脚本，不加载外部代码，不启用模型，不改变人员、审批权限或发布目标。发布目标仍需在项目中单独选择。远程控制端与只读端不能管理模板。

## English

Type `/模板` on the project host to import a local JSON file, inspect each role instruction and confirm installation. Select the workflow when creating a request. Export a copy before removal. Updates require a higher version for the same ID. Existing requests keep their snapshots. The schema describes the file structure. The host also checks byte size, built-in IDs, printable names, trusted skill IDs and version ordering. Use only trusted instructions. The workflow keeps the host graph and approval gates.
