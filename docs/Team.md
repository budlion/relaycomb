# 团队工作台 · 6.0.0

[工作流模板插件与示例](WorkflowPlugins/README.md) · [Godot 游戏开发模板](Godot/README.md) · [Godot delivery guide](Godot/README.en.md)

[English](#english)

在主机上协调多个 Git 项目和多条需求，也可从另一台 Mac 接入已托管的项目。超级节点负责派工和转达，图上的连线表示工作之间的交付关系。工作台可用独立 Mac 版或从源码启动。5.9.0 客户端、上报服务、远程网页和 MCP 插件没有执行入口。

## 7.0 Beta 1 · 从对话委派需求

在 Mac 本机项目中输入「交给远程主机：优化书架搜索」，或从输入框的技能菜单选择「委派到主机」。先连接已授权执行的另一台 Mac，打开同一 Git 提交的项目并开启目标端调用。两端需使用支持委派的工作台。未提交文件不会随需求传送。

1. 确认前核对主机、提交号和需求。确认后目标项目按自己的团队配置和资源队列执行，可能产生费用。只读连接、移动邀请和未开启调用的主机不可选。
2. 回执显示在输入框附近。执行期间可见回执每五秒刷新，点击展开原因。「查看任务」切到远程项目，继续使用原有评审页。批准、集成和发布权限保持原规则。
3. 输入 `/委派` 找回记录。当前项目再次输入相同文字会查询原任务。丢失回执时重连原主机核对，不会自动改派。请勿通过改写文字绕过待核对状态。

默认委派整条需求。只想在本机工作可直接发需求，无需配对远端。

### 同一条需求由两台 Mac 开发

两端都开启调用后，在委派确认区勾选「本机核心 · 远端界面」，核对两端工具与预计新增的文件。两端按各自团队独立规划、审核和排队，可能分别产生费用。执行中可查看各自的状态。若远端未收到任务，本机仍可能已启动，请先核对两端回执。

在原对话点「查看交付」，打开需求、设计、技术说明、差异或已有验证摘要。分工作业的界面差异须先打开，才能合并为本机候选。合并时两端必须保持相同基线、同一委派、原始需求版本，核心开发、界面交接与远端界面交付都已完成。任一端改变需求版本请新建分工。远端交付只按本机分配的文件范围导入。

进入本机候选后输入 `/验证` 或点「验证候选」，确认隔离检查范围。通过验证才能登记验收通过和发布决定。退回单项保留另一项，界面返工在本机进行，旧版本的验证与批准失效。合并仅生成候选补丁，不改原工作区，不自动发布。

## 预览分支的新交互

点击对话里的交付物名称可在右侧预览，版本号显示在名称旁。离线书架示例还提供需求说明、书架设计与可交互原型。方案待评审时，项目主机上的「批准」打开原确认窗口。「追问」只在空输入框中起草给产品经理和设计师的问题。「暂缓」仅在当前页面收起该需求版本的操作，可随时恢复提醒，不暂停执行。

当前源码默认打开对话工作台。Mac 在「显示」菜单切换对话与经典布局，浏览器保留工具栏开关。设置按导航、输入和评审列出快捷键。

回到项目总览时，优先显示待处理项目。点击待处理可定位需求，右栏的书本图标打开决定和交接记录。窗口变窄时概览自动收起。离线示例只模拟执行，点击「体验示例」可展开示例文件。

开启或停止调用前，请核对项目内受影响的需求、角色与工具。任务变化后需再次确认。切换前会保存本机项目文字草稿，保存失败时保留窗口。切换失败后尝试以关闭调用模式重开。发布节点的「决定已记录」只表示已保存交接决定，不代表分发成功。

### R49 本机并行开发

在可信的本地 Git 工程开启调用，在主对话输入 `/并行 为三个版本解析函数增加可选的 release- 前缀支持，默认行为不变`。检查自动推荐的三个文件，可在下拉列表改选。Claude Code、Codex、Antigravity 各改一个不同的已有源文件。确认前核对提交、测试命令和共享文件清单。**三家工具都可读取清单内的整个副本**，请仅使用允许共享的材料。需要已安装并登录三个 CLI，可能产生费用。文件名过滤无法识别所有敏感内容。

每个项目一次验证。每路使用独立 Git 工作树，完成后检查路径和内容，逐个合并到新副本再运行测试。失败或重启后重新确认可以复用同一基线、同一需求版本的成功分工。全部分工完成后重试只复测，需重新改代码时另发指令。成功后下载补丁或源码 ZIP，在新目录解压，进入 project 后按 verification.json 中的命令复测。请人工审阅差异。不会写回原项目、自动合入或发布。

仅使用已提交的受支持文件（最多 4000 个，64 MiB），跳过隐藏项、链接和部分敏感路径。测试需在 macOS 离线运行，Node 内置测试要求 Node 26+。支持发现 Go、Python、Swift Package、Cargo 和 npm 测试命令，依赖缺失、未识别测试结果或工具不可用时会停止。仅在可信项目运行。源码包不含完整仓库、依赖或可执行安装程序。

### R48 本地验证候选

仅供本机可信的小型 Python 项目。开启调用，在主对话输入 `/验证 搜索忽略首尾空格，空查询返回全部结果，保留原顺序`。确认前检查提交与所有列出的文件。确认会把需求、该提交的 Python 文件（包括测试）交给本机已登录的 Codex CLI，可能产生费用。仅处理最多 50 个文件、共 120 KB，不使用未提交修改。独立项目调用仍沿用原有工具开关。

工作台校验返回的修改，在临时 Git 工作树执行隔离的 Python 标准库 unittest。仅允许改动已有非测试源码。第一次测试失败时会把失败日志末尾和修改交回 Codex 再试一次。主对话显示最近一次验证及日志，可停止、重新确认、下载通过的补丁。主机重启将执行中记录标为中断，需重新确认。记录保存在项目 SQLite 中。仅处理适合共享的材料，不要包含密钥。依赖第三方包、资源文件或网络的项目暂不适用。

已有集成候选也可以在集成或验收节点选择「验证候选」。这条路径只测试该补丁，不调用模型。通过只表示本次发现的测试成功，未自动纳入主分支，不代替人工批准或发布。

- R47 在协作图底部显示当前需求的运行、待处理节点数和最新交接。点击状态栏展开近期消息，再点收起。提示只显示一行摘要，空间不足时保留底栏消息。已安装正式版时，在「RelayComb」菜单中按 ⇧⌘2 可打开原版监控与设备连接。
- R46 的左栏用于对话。输入 `@` 选择成员，输入 `/` 选择技能。拖动中线可以调整宽度。右栏的第一个标签固定为协作图。点击齿轮可查看项目与执行、外观与布局、角色与技能、快捷键。
- 选择「离线示例」并展开「执行概览」。点「示例文件」中的需求说明、评审稿、书架设计、书架原型或验收报告即可打开对应标签。在书架原型中可以切换离线状态、继续阅读、返回书架。示例文件只在离线示例中列出。
- 右栏的「＋」可打开本地文件，每个文件上限 16 MiB。HTML 预览禁用脚本及联网。引用和评审先写入对话草稿。图片与 PDF 只引用文件名。在同一项目内切换需求会在内存中保留最近 6 个非当前需求的标签。本机项目可跨重启恢复最近 8 组需求上下文，每组最多 24 个评审标签。重新读取已交付内容和历史修订，保留源码模式和阅读位置。本地附件只保存文件名和校验信息，需重新选择匹配文件。PDF 内部页码和嵌入页面表单暂不恢复。

- 首页优先显示已打开的项目、队列和等待状态。项目多时可按名称搜索。返回首页再切换项目会保留原项目的进程和草稿。
- 退出 Mac 工作台会记住仍打开的本机 Git 项目、上次选择的需求、页签和成员。下次启动只恢复原目录中的项目。关闭单个项目可将它移出恢复列表。恢复记录位于应用支持目录的 `workspace-v1.json`，只存目录、文件系统标识、视图标识和远程连接的随机标识。本机项目文字草稿另存到项目 SQLite，其他可访问该数据库的本机用户也可能读取。勿输入密钥。重新打开后不会自动发送。旧修订标签会标记版本，附件需重新选择。主机重启后不自动恢复托管或调用授权。
- 选中成员只定位该行。点姓名旁的箭头或按回车展开图标，铅笔改名，清单编辑职责。悬停可查工具和按钮说明。按 Esc 收起。执行中的停止和对话按钮仍在主行。
- 继续执行时，在对话输入框上方点绿色播放键（经典布局在顶部），核对本项目的待领取需求和工具并确认。运行时可点顶部红色停止键，确认后关闭本项目的调用。开启后按资源排队，随时可暂停自动领取或停止当前任务。创建本机需求默认自动领取。调用关闭时先登记，确认开启后自动继续。明确暂停的任务、讨论、人工批准和失败项不会被自动重新派发。如果出现「核实」，先确认旧进程确实已结束。失败任务需明确重试。
- 展开「交付记录」可阅读 Markdown 或切到原文。标题、列表、表格和代码块在本机排版，批准窗口和交付记录共用排版。支持内嵌 PNG、JPEG、GIF、WebP 和静态 SVG 代码块，外部链接和文件路径不自动加载，HTML 按普通文本处理。产品、设计、技术方案和设计修订每次支持最多 64 KiB 的 UTF-8 文本。解析使用随包附带的 [Marked 18.4.4](../ui/team/Marked-LICENSE.txt)。
- 协作图逐人显示成员。点成员查看状态与职责。超级节点到各角色的细虚线表示可以直接沟通，点名时高亮相关路径。执行顺序仍由交付依赖决定。
- 在常驻对话框按回车发送，Shift + 回车换行。中文输入法选词或 @ 候选展开时，回车只确认候选。创建需求与配置修改会先显示预览，确认后才生效。
- 点右上角星光图标或按 `⌘⇧J` 打开「随手问」。可查项目队列、当前角色或成员的分工、质量验收与设计复核的证据。结果取自提问时已加载的项目数据，不调用模型，不执行任务。点时钟行展开历史，点「+」再次选择快捷问题。
- 「…」里可查看来源、存草稿。本机可写窗口还能核对摘要后填入主对话，已有输入或待确认指令会保留。发送需在主对话中完成。按需求和修订分别保留最近 24 轮，查询记录仅在当前页面有效，本机项目保存文字草稿。

| 想做的事 | 在对话框输入 |
| --- | --- |
| 请超级节点代问 | 帮我问问设计师首页的层级是否清楚 |
| 打开成员配置 | 配置设计师节点 |
| 预览多个工具并行 | @产品经理 改用 Claude 和 Antigravity 并行 |
| 修改成员职责 | 把 @IvyQA 的职责设为 检查全键盘操作与焦点顺序 |
| 起草需求 | 创建需求，优化搜索结果 |

将 IvyQA 换成图上的成员名。也可在主机的成员详情里编辑职责。职责按项目和成员保存，清空会恢复角色默认分工。新职责从下一次调用入队时生效，已排队和正在执行的调用保留原分工。职责会发送给对应工具，请勿填写密钥。远程端不能查看或编辑自定义职责。

## 从 Mac 版开始

适用于 Apple 芯片 Mac、macOS 14 及以上。需已安装 Git、Python 3（建议 3.10 及以上）。打开 [6.0.0 安装盘](https://github.com/budlion/relaycomb/releases/tag/team-v6.0.0)，将 **RelayComb Team** 拖入「应用程序」。可与 RelayComb 5.9.0 共存，手动更新。

1. 在「项目总览」选择离线示例，或用 ⌘O 打开多个可信的 Git 根目录。离线示例使用合成数据，关闭示例或退出应用后重置。
2. 用 ⌘K 看各项目的运行、排队和待处理数量。⌘0 回到项目总览，⌘2 打开监控，⌘1 返回。每个项目独立持有本机服务、页面与调用开关。切换时工作继续。关闭项目会停止其进程，保留本机已保存的文字草稿，退出应用会停止全部服务。
3. 点击标题旁菜单切换需求。经典布局左侧列出需求、版本和当前步骤。切换后返回会恢复所选节点。点击节点查看成员、配置、调用和结果。点击连线或用键盘聚焦查看交接摘要，Esc 收起。记忆中可回看最近 60 条流转。
4. 在「超级节点」选择「添加角色」。例如输入「在发布前加一位安全审查员，负责检查依赖」。可在本机提取或授权一次模型调用。核对插入点、职责和成员后保存。最多新增 8 个顾问角色，下游需等建议就绪，其他工作继续。可一并添加到手动模式下尚未启动对应步骤的需求。
5. 节点的成员和模板均可针对单条需求或项目默认配置。已交付或运行中的节点仅可更改默认值。每位成员的英文名可改。通过成员列表查状态，在底部常驻对话框用 @名字 或 @角色 指定对象。群组按序讨论。选择多个工具时可并行征询独立意见。审批和集成决策仍由你确认。
6. 调用默认关闭。先确认材料允许对外分享，保存输入，再点「开启模型调用」并确认。更改调用开关会重启这个项目。真实项目与源码模式共用本机记录。初次升级保存原数据库，旧需求沿用原工具分配。
7. [查看本次迭代的分工和进度](https://github.com/budlion/relaycomb/issues/11)。

## 6.0.0 使用与恢复

本机评审区展示当前修订的结论、风险和建议。点击角色名核对原文。分歧提示只覆盖明确标注及部分可比较的规则，批准前请核对版本。暂缓按需求和修订保存。展开协作记录可查本机完整历史，旧版截断的文字无法恢复。升级前请退出旧版并备份项目和应用支持目录，不要并行运行同一项目。

- 协作图、记忆、编排共用底部对话框。点击节点或成员旁的对话图标可插入对象，也可以直接输入 @ 或 ＠，用上下键选择、回车补全。切换需求时草稿按项目、需求和修订版隔离，本机项目可恢复已保存的文字草稿。
- 输入「@设计师 @产品经理 请列出搜索的三个空状态」，核对成员和内容后点箭头或按 ⌘ Enter 发送讨论。单人消息和讨论由超级节点转交，回复出现在输入框上方，可点进「记忆」看全文。这一步只收集答复。
- 输入「@产品经理 请列出验收要求」，节点就绪后点「派发任务」并确认。点名个人只交给这一人，点名双成员节点会同时启动两人，默认配置不变。执行需要主机授权。跨节点讨论、尚未就绪的节点及人工审批不会显示派发按钮。

- 选择已有节点，再从角色库「套用到当前节点」。切换「仅此需求」和「后续新需求」会各自保留弹窗内的草稿。移除默认角色时只影响未来需求。
- 使用 @ 提及可以包含空格的角色名，点名角色会选中该角色的所有成员。发送前核对成员。移除提及可恢复手动勾选。
- 本机执行关闭时可输入「@设计师 记住优先使用系统控件」，核对经验草稿后保存，再确认采用。没有打开模型也可以整理规则。
- 若显示已受理而刷新失败，请等待恢复读取。切换工作区不等于关闭项目。
- 质量、设计的人工证据需不同署名。工作台只校验输入，不认证身份。最后核对候选、需求快照中的发布目标、顾问和复核意见，保存并导出交接单。取消保存文件后可在发布节点重新导出。

## 用中文操作

打开项目后先检查本机工具、提交、角色和工作流。进入「项目检查」查看清单。GitHub 联网检查与本地检查独立，需要主机已登录 gh。使用默认 Git 发布模板时，确认页面显示目标仓库和影响。只有主机用户确认才会启用 Actions，并重新检查。不会替你触发发布。

在超级节点输入中文，或用 macOS 系统听写。若系统菜单不可用，请使用已设置的听写快捷键。先核对识别文字，再确认计划。

- 「创建需求，支持深色模式」生成草案。项目模板优先，未自定义时可依据平台建议角色。
- 「给界面开发配置 iOS 开发者，用 Claude 和 Antigravity 并行」展示配置预览。工具调用由主机的开关控制。
- 「查看测试进度」打开节点检查器，优先显示交付。点「角色库」查看 Apple、Google、微软设计师和各平台开发者的职责、建议工具、交付物和参考来源。内置模板为项目编写，不下载或执行第三方技能脚本。工具清单不会额外授予系统权限。
- 「@设计师 以后优先用系统控件」可在代问时产生待复核的经验。主机从对单个角色的纠正和返工中提取，角色经验页支持编辑、采纳和删除。使用模型提炼可能产生费用。每个项目独立，只有已采纳的最近五条会用于该角色的后续工作。旧记录不重写，不训练模型。

## 6.1 开发版 · 从 iPad 和 Android 连接工作台

1. Mac 和移动设备接入可互访的私有 IPv4 网络。在 Mac 打开可信 Git 项目。需要远端发起执行时，先在 Mac 开启模型调用。
2. 在该项目的远程菜单选择「连接移动设备…」。默认只能查看和登记需求。按需勾选「允许执行任务和调整当前需求成员」，再点「生成二维码」。执行使用 Mac 上的工具和账户，可能产生费用。
3. 在 iPad 点「打开远程工作台」，Android 点「连接团队工作台」。60 秒内扫码或粘贴配对码，核对 Mac 上的来源地址后批准。请勿共享配对码。无需开启系统远程登录、填写 SSH 命令或在移动设备安装开发环境。
4. 在对话里登记需求，查看协作图、进度和交付物。批准方案和发布仍在 Mac 完成。窄屏用工具栏切换对话和图。Android 分隔式竖折屏在宽度至少 680 CSS 像素时左右分栏，横折屏在高度至少 640 CSS 像素时上图下文。
5. 每个项目同时限一台移动设备，与原有中转托管互斥。保留项目窗口和 Mac 网络连接，短暂断线后可重新连接。授权最长 8 小时。在 Mac 终止授权、关闭项目、切换调用状态或换网后可能需要重新配对。移动端端口占用时请关闭冲突连接。在配套 6.1 客户端中，同一授权重连后可恢复已保存的文字草稿、所选需求和交付物阅读位置。附件需重选。草稿与回执编号加密保存在设备上，总计最多 256 KiB。授权撤销、移除连接或重新配对后不能继续读取上一授权草稿。旧版 Android WebView 可能只保留当前窗口的输入。
6. 如提示未收到回执，先核对任务状态。不会自动重发。原样再次提交时使用保留的请求号。工具启动后超时或连接中断，主机不自动重复调用，手动重试可能产生额外费用。系统繁忙导致本地进程未能创建时最多自动重试一次。

仅支持可达的私网地址。跨公网直连、自动穿透与移动端中继尚未提供。主机只监听一个私网接口。若多网卡自动选择的地址不可达，请切换到双方可互访的网络。不要向公网开放端口。

## 两台 Mac 协作

1. 在项目所在的 Mac mini 打开项目。需要执行时请先开启调用，再从工具栏选择「远程托管」。另一台 Mac 在项目总览选择「连接远程开发」。两端选择同一方式，用安全渠道传递邀请。两端本地需能使用同一端口。
2. 选择 **SSH** 时，双方各用已有 SSH 别名连接同一可信中转机，预先验证主机指纹并配置非交互登录。只允许回环转发，服务端需限制 GatewayPorts 为 no，并允许双向 TCP 转发。
3. 选择 **TLS 中继** 时，准备可信服务器与两端都信任的证书。使用源码中的独立服务，示例命令为 `python3 -ISB src/fs_team_tunnel.py serve --listen 0.0.0.0:8443 --cert fullchain.pem --key privkey.pem`。两端填写相同的主机名和端口。使用独立 TCP 端口，不复用监控 Web 入口。
4. 两种中转都需要信任服务器及管理员。连接在中转机解密，管理员可能读取材料和邀请令牌。受邀端默认可以查看本项目内容、登记不含已有文件的需求。执行需主机托管时另行授权，之后才可发起调用、调整当前需求成员和模板。远程调用共用主机队列，可能产生费用。邀请最长有效 8 小时，修改默认流程仍需在主机进行。仅托管可分享项目，勿在聊天或问题单粘贴邀请。文件选择、审核和发布决策由主机完成。
5. 切换页面和控制端离开不结束主机任务。完成后在主机可单独撤销邀请或停止全部托管。可再发邀请，最多同时保留 8 份，权限和到期时间沿用本次托管。网络中断后自动尝试重连 6 次，依次等待 1、2、4、8、16、30 秒。控制端连接时可选择把邀请保存到本机钥匙串，主机仍在托管且授权有效时，控制端重启可自动重连。主动断开、撤销、失效或重试耗尽后需新邀请。

## 先试工作法

需要 macOS 或 Linux、Python 3.10 及以上、Git 和现代浏览器。macOS 可以双击 [Team.command](../Team.command)，输入项目绝对路径，回车保持调用关闭，或输入 y 确认开启。也可在 RelayComb 源码根目录运行以下命令。`.` 表示当前项目，可以换成另一个有提交记录的 Git 仓库根目录。

```sh
./relaycomb team --project .
```

1. 在「编排」输入「设计和质量并行复核」，点「核对并试跑」。这一步只在本机计算依赖关系。确认设为默认后，新需求才能使用该版本。在途需求保留登记时的工作法。
2. 点「新建需求」，输入目标，可选填验收条件。默认按目录和语言分配新文件，不读取已有源码正文。要改旧文件时，在「选择已有文件」中点选。
3. 在图上点角色查看进度，点连线查看交接材料。窄窗口可平移查看其余部分。点顶部「记忆」核对消息、启动记录和决定。默认关闭工具，能登记、检查和试跑。关闭浏览器不会停机，按终端的 Control-C 退出。

## 6.1 资源排队

同一用户、同一配置目录下的所有工作台项目共享 3 个并发席位。Claude Code、Codex、Antigravity 各占最多 1 个，任意连续 60 秒合计最多放行 12 次。按最早可运行的请求调度。忙碌工具的队首不阻挡其他空闲工具。到达限制后自动等候，没有累计次数上限。服务商自己的用量与限速另计。

项目内先等待依赖和角色席位，再进入共享资源队列。节点、讨论、补问、经验提取、角色生成与本地开发验证中的模型调用均需排队。补问时先释放原调用资源，收到答复后重新等待。单纯测试、构建、发布和工作台外自行启动的 CLI 不计入。排队位置代表已进入共享队列的顺序，实际运行取决于工具是否空闲。可在执行概览查看资源，在节点取消等待。结束任务不会退还已放行的频次。排队不计入模型运行时限。

## 明确开启执行

先在本机配置并登录 `claude`、`codex` 或 `agy`。仅在允许将指定项目材料交给所选工具时执行。开启后，工作台按资源调度。工具服务商仍可能按实际用量收费或限流。旧脚本中的 `--max-calls` 参数已停用，带此参数的命令会报错退出。如果接受按队列执行，请只保留 `--execute`。

```sh
./relaycomb team --project /absolute/path/to/project --execute
```

| 使用时机 | 可观察的结果 |
| --- | --- |
| 创建需求后自动领取，可单独暂停 | 产品经理形成场景，设计师提交交互方案。超级节点汇集两份材料，等待你批准或退回。 |
| 批准后 | 技术负责人确定接口。核心开发与界面交接可以并行。界面须先回传匹配的要求、设计及接口签收记录。签收表示材料匹配，无法证明模型已经理解。 |
| 要调整方向 | 通过超级节点代问单个角色或召集讨论。前者带上该角色同需求同版最近六条代问回复，后者按成员顺序共享本场已有回复。每位成员分别调用模型。讨论不会改写执行范围。 |
| 接口确认后、集成前临时改需求 | 可将答复转为提案，或点「提出变更」。原工作继续，集成暂缓。核对接口影响和新交互稿后可以搁置，或结束受影响的旧工作再批准。只有兼容且明确选择沿用时才保留核心，界面始终重新签收。 |
| 两路都返回 | 点「组装候选补丁」。在临时目录对所选原文件运行 `git apply --check`。下载后先检查差异，再在隔离工作树上应用和测试。原仓库保持不变。 |
| 质量验收与设计复核 | 两项绑定相同候选。工具意见仅供参考。需由操作者记录不同复核人的真实姓名或标识及证据，身份未经过独立认证。退回时单列要转给开发工具的指令，返工以该路上次结果为起点，旧补丁可从近期记录下载。新候选重新验收。 |
| 记录发布决定 | 默认 Git CI/CD，可选择当前提交中的工作流，也可以切到本地打包或自定义交接。记录决定后导出含候选标识、证据和模板的 JSON。本机项目可另行确认发布或生成候选交付包，详见下文。 |

## 运行与数据范围

- 每个项目一次运行一个主机。角色的收件记录和工作状态保存在本机。主机存活时等待任务，空闲不调用模型。可为普通节点选择 Claude Code、Codex 和 Antigravity，每种工具一个研发席位。另有各一个讨论和变更核对席位，每项目最多五个调度席位，角色解析可单独调用模型。一个节点选多人时会分别调用模型，等全部结束才可选择结果。失败成员可单独重试。同一工具可能同时参与不同类型的工作。
- 仅支持两种复核顺序。默认「质量通过后设计复核」，可选「设计和质量并行复核」。不支持任意脚本或任意工作流。自动领取停在方案批准、集成和人工验收等节点。单次节点模型调用最长两小时。停止后可手动重试。重启后自动领取关闭，排队工作暂停。中断时未核实的进程保留席位。先确认旧进程已结束，开启调用，在节点点「核实并续跑」。只对中断成员重新发送原输入和已收到的补问答复，可能再次计费。已交付成员不重跑。明确停止、任务版本或基线变化、工具缺失时不会自动重跑。只需释放席位时选择「核实」。
- 每路自动分配新文件或点选 1–10 个互不重叠的源码文件。读取登记时的 Git 提交，全部已选 UTF-8 文本合计最多 48,000 字节。忽略未提交修改，拒绝覆盖未跟踪文件。若 HEAD 已变，恢复原基线或另建需求。两项需求的补丁可能冲突，应用前应逐份检查。
- 目标、验收要求、相关成员名、模板要求和已交付的方案会进入相关工具的上下文。开发阶段传递该路文件，复核工具可看到两路集成差异。只选已确认可分享的文件，避免把凭据、私有内容写进问题或交接材料。工具从临时目录运行，沿用本机登录和服务商的数据处理设置。临时目录和提示词无法提供操作系统级隔离，只在可信环境使用。
- SQLite 在 `~/.config/relaycomb/teams/<项目路径摘要>/team.sqlite3`，支持 `RELAYCOMB_CONFIG_DIR`。本地明文记录包含选定文件、交接材料、模型输入输出及审核记录，工作台不会将这些记录推送到同步服务器。「记忆」显示最近 100 条本需求事件、活动调用及全项目最近 150 条调用。服务仅监听 `127.0.0.1`。`--no-open` 打印本次私有操作链接，`--viewer-url` 额外打印只读链接，后者也能阅读项目内容和补丁。请勿转发、截图或公开代理两种链接。重启会换发链接。

### 从发布决定到回执

仅本机项目主机可发起。Git 模板需要已登录的 gh、已推送且内容与核准候选相符的版本标签、已启用并支持 workflow_dispatch 的工作流。先核对仓库、版本、工作流和提交，再确认执行。工作流可能收费或公开发布。确认后自动读取构建、自动化测试和发布进度，重启项目后继续核验，亦可点「核验发布回执」手动更新。请求结果不明时，填写原运行编号核验，避免重复触发。明确失败后需重新核对并确认。构建、测试和发布三个阶段均成功，工作流成功且查到对应版本的新发布记录后才显示「已发布」。跳过测试或缺少阶段证据进入「待核对流水线」。

在发布节点模板下载[示例工作流](../ui/team/relaycomb-release.yml)，在创建需求前提交到默认分支的 `.github/workflows/relaycomb-release.yml`。项目提供 `scripts/release-build.sh` 写入 `dist/`，`scripts/release-test.sh` 失败时返回非零。示例在 Ubuntu 构建和测试，成功后单独启动拥有发布权限的作业。其他工作流需将相应任务或步骤命名为 Build、Test、Publish 或构建、测试、发布，并自行配置先后依赖。工作台不代建标签、不推送代码、不修改仓库权限。

本地打包生成含核准文件、差异、交接单与版本的 ZIP，不编译、不上传。自定义渠道沿用交接单。

## English

Home prioritizes projects needing attention. Open pending work directly and use the book button to review decisions and handoffs. The overview collapses in narrow windows. Offline examples simulate calls without sending files.

Check every affected task, role and tool before toggling project calls. Changes require renewed confirmation. Local project text drafts are saved before switching. Re-select attachments explicitly. A recorded release decision does not distribute a build.

### Team 6.1 development build

Workspaces sharing the same local user configuration admit at most three simultaneous model processes, one per provider, and twelve starts per rolling minute. The oldest eligible request runs first. Blocked providers do not stall others. Check the overview for resource usage and cancel a waiting node from its details. The policy includes role calls, discussions and model-backed development checks, not external CLI sessions, builds or provider-internal API requests.

Build the Mac app with Go 1.26+ on PATH in addition to the usual Mac tools. The build compiles and signs the bundled SSH helper. See the [iPad](../iPad/README.md) and [Android](../android/README.md) guides for the mobile clients. Existing monitor connections remain separate.

Open a trusted local Git project on the Mac and use the remote menu to generate a one-time mobile invitation. Scan or paste it within 60 seconds and confirm the incoming connection on the Mac. Default access is viewing and filing requests. Optional execution uses host tools and may incur charges. Approval and release remain host actions. One mobile client per shared project, up to eight hours. Keep the host awake. Revoke from the host to end access.

The host selects one private IPv4 interface. Both devices need a route to it. No system SSH login, public relay or mobile build tools are required. The client checks the ephemeral host key against the invitation before authentication. Only project forwarding and authenticated credential retrieval are allowed. A device-specific resume secret lives in Keychain or Android Keystore-protected storage. The mobile loopback port must be available. With matching clients, a device-local encrypted snapshot of up to 256 KiB restores saved text, task selection and document positions under the same grant. Reselect local files. Older Android WebViews may lack this feature. A lost receipt never initiates a replay. Check the task first. A manual repeat of the same pending payload reuses the saved request ID. Timeouts after launch do not trigger automatic model retries.

### Team 6.0.0

Review the current revision, open original documents by role, and check flagged disagreements before approval. Detection covers explicit statements and selected comparable rules. Snooze persists per revision. Expand activity for owner-only history. Previously truncated text cannot be recovered. Quit the previous app and back up projects and Application Support before upgrading.

Open a versioned delivery from the conversation to preview it on the right. The offline bookshelf example also links to a brief, design and interactive prototype. During plan review, the host can open the existing approval dialog or draft a follow-up to product and design in an empty composer. Snoozing folds the controls for this revision until restored or reloaded. It does not pause execution.

R49 adds local `/并行` for trusted Git projects on macOS. Confirm the commit, file list, test command and one distinct existing source per worker. All three signed-in CLIs (Claude Code, Codex and Antigravity) can read the entire filtered snapshot and share it with providers. Charges may apply. No filename filter can identify every secret. Only committed files are used (4000 files, 64 MiB). Each worker edits a private worktree. Changes are checked and applied to a separate test checkout. Only one verification runs per project. Reconfirm to reuse successful work on the same revision and commit, or issue a new request to regenerate edits. Download a patch or source ZIP and rerun the commands in verification.json from project/. No automatic merge or release. Node built-in tests require Node 26+. Go, unittest, Swift Package, Cargo and npm discovery require offline toolchains and dependencies. The ZIP is a filtered snapshot without installed dependencies.

R48 local verification is opt-in for trusted, small Python projects on macOS. With execution enabled, type `/验证 trim search queries and preserve result order`. Check the commit and file list before confirming. Codex CLI receives the goal and committed Python sources including tests (50 files and 120 KB total). Calls may incur charges. Only existing non-test sources can change. A disposable Git worktree runs standard-library unittest under a macOS sandbox. One repair attempt can send the failed log tail and candidate back to Codex. No network, third-party dependencies or other assets are available to tests. Only share approved material.

Review the latest attempt in chat, stop it or download a passing patch. The project database keeps evidence. Interrupted work requires confirmation after restart. The candidate verification action checks an existing integration patch without a model call. Neither path edits the original checkout, grants approval or publishes.

R47 adds a bottom activity strip to the graph. Click to expand recent events. A single floating summary appears only where it clears the graph controls. Use Shift-Command-2 to open the separately installed stable monitor and device controls when available.

Use `@` to mention a member or `/` to select a skill in the left conversation pane. Drag the divider to resize it. The first tab on the right always returns to the graph. The gear opens project and execution settings, appearance, roles and skills, and shortcuts.

In the offline sample, open the execution overview to try five example files. The bookshelf prototype lets you toggle offline mode, resume reading and return to the shelf. The plus button opens local files up to 16 MiB each. HTML runs without scripts or network access. Quote and review actions prepare drafts. For images and PDFs they reference the filename only. The current window keeps tabs for up to six inactive tasks in memory. Across restarts, local projects restore delivered files, review tabs, source mode and reading offsets. Re-select matching local attachments. Embedded PDF pages and iframe forms are not saved.

In 6.0.0, return to an open project from the home queue or search by project name. Switching projects keeps each host and draft alive. Choose a person in the graph to inspect their status. Mentioning them highlights their contact path to the coordinator. These dashed paths leave delivery dependencies unchanged.

The Mac workbench remembers open local Git projects and your last task, tab, node and member. It stores only paths, directory identities, opaque remote IDs and view identifiers in `workspace-v1.json` in the app's Application Support folder. Closing a project removes it from the list. Relaunch skips moved or replaced folders. Local text drafts persist separately in the project SQLite database. Remote controllers can save valid invitations in the local Keychain for reconnect. Restarting the host ends hosting and model permissions. Select the green Play button above the composer (top toolbar in Classic), review the project and pending work, then confirm **开启模型调用** once per session to enable model calls without a call-count cap. Enabling calls resumes eligible automatic steps. Use the red Stop button in the header to turn off calls for this project. Changing the setting restarts the project, stops running work and restores saved local text drafts. New local requests default to automatic pickup. Explicit pauses, failures and human approvals still require intervention. Verify uncertain processes have stopped before reconciling them. Each model attempt has a two-hour deadline. An execution node can request one clarification from another role via the coordinator. Select either node to read the exchange in its details. The coordinator sends the shared project snapshot without private conversation history and returns the answer to the requesting node. A transient interruption or timeout can trigger one automatic retry after ten seconds per node run or isolated development lane. These extra calls may cost money. Chat replies, authorization errors, scope violations and manual stops are not automatically retried. Use the node retry button to confirm a new attempt after a final failure.

Select a node and use 查看交付物 in its details to open delivered material in a tab. Choose among embedded attachments, static HTML, Markdown, text, JSON, code and integration patches. Images and PDFs require embedded bytes or a local file opened explicitly. Arbitrary URLs and paths in model output are never fetched. On the host, open Memory → Key decisions to inspect earlier archived deliveries from the recent event list.

Selecting a member keeps the row compact. Click the name or press Return to reveal the rename and responsibility icons. Hover for tooltips or press Escape to close. Active calls retain their stop and chat controls.

Expand **交付记录** for local Markdown rendering with bundled [Marked 18.4.4](../ui/team/Marked-LICENSE.txt). Choose **原文** for the original text. HTML stays literal and links and images show only their labels. Product, design, technical plan and design revision replies allow up to 64 KiB of UTF-8 text each.

Press Return to send and Shift + Return for a new line. An active input method or mention menu takes priority over sending. Try `帮我问问设计师首页的层级是否清楚` to ask the designer about the home screen, or `@产品经理 改用 Claude 和 Antigravity 并行` to preview a parallel assignment. Review and confirm before creating a requirement or applying settings.

Open **随手问** with the sparkle button or `⌘⇧J` to check the queue, role or member assignments, and QA and design review evidence. Answers use the current snapshot without calling a model or executing a task. Expand the clock row for history or use **+** for shortcuts. The **…** menu shows the source and saves drafts. A local owner can confirm a summary and stage it in an empty main composer. Sending is a separate step. The last 24 turns per requirement revision and saved drafts are held in page memory only.

Edit a member’s responsibilities on the host, or use `把 @IvyQA 的职责设为 检查全键盘操作与焦点顺序` with a real team member's name. Clearing the field restores the role default. Responsibilities are private to the project and member and are included in new calls to the assigned tool. Keep secrets out. Queued and running calls retain their original instructions. Remote clients cannot read or change these overrides.

### Host setup

The project check inspects local prerequisites first. GitHub Actions changes require a separate host confirmation for the displayed repository. Use the coordinator with typed Chinese or macOS Dictation. Review changes before confirming. Browse role templates and review suggested practices on the host. Only the latest five accepted practices for that role and project inform future requests.

To share a project, enable calls first if needed, then use the Mac hosting menu. On a second Mac, connect from project home. Both ends need the same free local port and a trusted SSH jump host with loopback-only forwarding or the standalone TLS service described above. The relay terminates connections and may read project data and authorization headers. Share invitations privately. Invitations allow viewing and registration by default and expire after eight hours. Enabling remote execution also allows changes to current task assignments and permits queued model calls through the host, which may incur charges. Stop hosting to revoke access. The regular viewer and reporting service remain separate.

The [standalone Mac release](https://github.com/budlion/relaycomb/releases/tag/team-v6.0.0) runs on Apple silicon with macOS 14+, Git and Python 3 (3.10+ recommended). Drag **RelayComb Team** to Applications alongside RelayComb 5.9.0. It has no automatic update feed. Choose the offline sample for two simulated requests. It resets on close or exit. Use ⌘O for trusted Git roots, ⌘K for the queue, ⌘0 for Home and ⌘2 / ⌘1 for monitoring and returning. Each project has an independent host, execution switch and document. Navigation preserves work and drafts. Closing a project stops its host. Calls are off until you explicitly opt in with **开启调用**. This restarts the session. The app shares local project records with the source workbench. Quit to stop the host. Removing the app leaves those records intact.

To run from source, use macOS or Linux, Python 3.10+, Git and a modern browser. From a checkout run `./relaycomb team --project .` or pass another trusted Git root with an initial commit. On macOS, open [Team.command](../Team.command) and press Return to keep calls disabled, or type y to enable them. The interface is in Chinese. Use **编排** to try “design and QA review in parallel” or “QA then design review”. Confirming a policy affects new requests only. **新建需求** takes one goal and optional acceptance items. The default allocates new files from tree metadata. Use the picker to opt in to existing files. Untracked files cannot be overwritten. The selected committed UTF-8 files must fit within 48,000 bytes in total, with 1–10 files per lane. New paths are supported.

With one or more supported CLIs configured and signed in, `./relaycomb team --project . --execute` enables queued calls for this session. Provider charges and rate limits may apply. Old scripts using `--max-calls` fail before launch. Remove that flag and its value only if you accept queued calls. Pause automatic work per request as needed. The coordinator presents the product brief and design for approval, then schedules the interface contract. Claude Code works on core changes while Antigravity acknowledges the exact handoff before UI implementation. Two additional queues allow discussion and impact checks during development. Worker requests share three execution slots across projects, with one active call per provider and up to twelve starts per rolling minute. An optional role draft uses a separate model call. Roles retain their inbox while idle. Each actual call starts a fresh process.

Use **记忆** to inspect messages and decisions. Private follow-ups include the last six replies for the same request, revision and role. Meetings share earlier replies within the meeting. A change proposal blocks integration while existing work continues. Keep a compatible core only with explicit approval. The UI must acknowledge the new revision. **组装候选补丁** checks the combined patch against the original selected blobs in a temporary directory. Inspect and test it separately. QA and design signoffs require distinct reviewer labels and evidence tied to this candidate. The host records attestations without authenticating reviewer identities. Rework forwards a separate correction request to the selected lane and invalidates old approvals. A release decision records intent only.

Select any node to inspect work and choose one to three contributors from Claude Code, Codex and Antigravity. Review their results and choose one, or retry the failed tool. Project defaults are snapshotted at creation. Use the persistent composer across the graph, memory and workflow tabs. Type @name, @role or @node and check the recipients and cost. Send asks the coordinator for replies. Choose 派发任务 and confirm to start an eligible step with the addressed members and the current instruction. A named member can work alone without changing the defaults. Saved local drafts are scoped to the project, task and revision. Group discussions share only their own turn history. Independent consultations run separately. Hover or focus a connection for its latest message. From the coordinator, add up to eight advisory nodes by describing a responsibility and confirming its position before a built-in stage. Choose local parsing or explicitly use a configured CLI. The final node exports a release handoff with a Git workflow, local packaging or custom instructions. Configured GitHub delivery requires explicit authorization.

Stop with Control-C. Restart pauses queued calls and disables automatic dispatch. After verifying the old process has stopped, enable calls and choose 核实并续跑 to rerun only that member with its saved input. This can incur costs. The operator and optional `--viewer-url` links are private, loopback-only and rotate on restart. Both can reveal project materials and patches. Plaintext SQLite state under `~/.config/relaycomb/teams` includes selected inputs, outputs and evidence. The existing viewer, MCP and reporting service do not dispatch work. The local project owner can separately confirm a GitHub workflow dispatch for a reviewed tag. Applying patches remains manual. Enabling calls shares relevant requirements, plans, selected lane files and optionally combined review diffs with configured providers. Use trusted projects and tools. A temporary working directory alone does not isolate the host.

## Verification

```sh
python3 -B -m unittest discover -s tests -p 'test_team*.py'
node --check ui/team/brief.js
node --check ui/team/client.js
node --check ui/team/graph.js
node tests/team-directory.mjs
node --test tests/team-ask-data.mjs
# With Playwright available to Node and a local Chrome executable
node tests/team-composer.cjs /path/to/chrome
```

The offline suite uses temporary Git repositories, simulated responses and a loopback HTTP service. [The separate live smoke test](../tests/team-live.py) requires explicit consent for six real CLI calls on a synthetic fixture. CI does not run it.

### 6.1 本机交付候选

在执行概览展开主机调用，可以暂停本项目或本机所有项目的新派发。正在运行的进程继续工作。项目暂停随本地仓库目录保存。服务限流按 60、120、300 秒退避。登录失效后先在对应工具登录，再从概览恢复。工具返回错误不会自动重发已启动的请求。重启时只接续能证明尚未启动且仍满足授权、基线和角色要求的自动任务。

批准方案后从对话打开交付报告。报告按需求、修订、Git 基线和候选匹配本地测试，未核实的发布不计成功。任务更新后重新打开报告查看新快照。主机设置中的项目与执行支持预览、导出诊断摘要。分享前请自行检查摘要。

升级前停止派发，等活动任务结束，关闭工作台后备份整个本地工作台配置目录及旧应用。回退时先另存升级后数据，再在所有宿主退出后恢复同一时间点的旧应用和完整备份。不要混用不同时间点的 SQLite 主文件和 WAL。tests/team-upgrade.py 在独立示例中演练升级和恢复，要求本地存在基线提交。

### 6.2 主机扩展

执行概览可将本项目设为优先。不会抢占在途工作，已具备运行条件的普通请求被越过三次后恢复队首资格。角色成员设置按技能偏好、可用性、暂停状态和已有分工推荐，提示已采用经验。点击仅改表单，保存后生效。

移动端默认无批准权。Mac 在只连接一台已授权执行的移动设备时，可以对单一待审方案签发五分钟的一次性授权。移动端需再次确认。更换连接、撤权、版本或任务序号变化使授权失效。不能发布。旧版本仍沿用主机审批。原生移动应用载入主机提供的工作台，客户端连接协议保持兼容。

### 6.3 项目组合

项目首页展开「资源与效率」查看已打开项目和主机的汇总，选择项目进入原工作台。席位按同一配置目录生成的本机标识去重；轮询时刻不同，重复快照使用较高的忙碌数、较低的容量。推荐先检查待处理、暂停和排队的项目。只读汇总不会自动把代码或任务迁移到其他主机。每台主机独立调度。

在主机开启调用后，可在执行概览的主机调用内设置人民币单次估算，清空后停止估算。按 6.3 以来本项目登记的模型进程启动次数乘当前单价，包含失败和未结束的调用。平均时长只统计有结束结果的调用。工具完成不等于验收通过。无法追踪工具内部计费或工作台外的调用。未设置价格、未开启调用、旧主机或缺失数据均不能视为零成本。

远程托管的共享统计开关默认关闭。启用后，本次托管的客户端可以看到主机标识、席位和排队总数，以及当前项目的启动、完成、失败和耗时。标识仅用于汇总，可关联同一主机，不共享价格、费用、其他项目名称或文件路径。移动授权不包含这项权限。撤销托管后旧令牌失效。
