# prt × Codex 双向集成

当前源码版的助手是 Verre。阅读侧栏、选区和翻译的用法见[在 PRT 里使用 Verre](#在-prt-里使用-verre)。外部客户端连接在 **设置 → Verre → MCP** 中管理。下文的“对话连接”和 Alina 界面属于 v1.5.1 的历史记录。

审核与实施：2026-11-28 至 2026-11-29。基线 v1.4.7 / `ecbe805`，开工检查点 `303ac56`，基础契约检查点 `ead8c7f`。

**版本：v1.5.1，首次公开发布 Codex 双向集成。** 包含 v1.5.0 的集成基础，以及整库工具、Claude Code 接入、执行时间线、连接偏好、联网与访问权限控制和运行时恢复修复。下面保留各阶段实际证据与未实测边界；基线构建的真实模型验证不等于每个后续构建都重新运行了相同模型任务。

## 一个助手工作区，两种连接，双向使用

> **2026-11-29 更新：prt 提供工具，由 Codex / Claude Code 自己决定怎么做。**
> - 新建的 Codex 会话默认可以使用**整个资料库**，不再需要逐篇勾选；旧会话可在设置里一键升级为整库。
> - 发送时只附一行 `[prt reader state …]`，内容是当前打开的文档、页码、是否有选区、联网开关。prt 不再预先塞正文，也不再替它选页码。
> - 回答上方显示执行时间线，样式参照 Codex 桌面端：计划清单、可折叠的思考摘要、每一步的 ✓ 或 ✗，结束后折叠为“已执行 N 步”。
> - 引用写成 `〔《paperId》p.N‖原文〕` 后会变成可点击标签。prt 按 Codex 实际读过的页逐条核对：没读过的页显示为“未核对”，越界页码不渲染。回答下方另有来源卡片和论文查找卡片，并且会提取学习记忆。
> - Codex 自行决定何时搜索公开网页。开启联网时，prt 为本轮启用 Codex 原生实时搜索；关闭联网时，本轮禁用原生搜索。继续已有会话也使用当前开关。使用 CC Switch 等自定义提供方时，请求继续走该提供方，实时搜索能力取决于其上游服务。
> - 外部接入 **Claude Code**：在“设置 → 对话连接”点“为 Claude Code 创建连接”，复制命令到终端运行即可。实测 `claude mcp list` 显示 `✔ Connected`（`test/claude-code-connect.mjs`）。
>
> **工具清单（36 个）**
>
> | 类别 | 工具 |
> | --- | --- |
> | 状态 | `prt_get_status` `prt_get_context` `prt_get_selection` |
> | 查找 | `prt_list_papers` `prt_search_papers`（标题）`prt_search_library_text`（全库全文）`prt_search_in_paper`（单篇全文）`prt_discover_papers`（本地+学术来源，出卡片）`prt_search_web`（仅对外部配对客户端提供） |
> | 阅读 | `prt_get_paper` `prt_get_outline` `prt_read_page_text` `prt_read_pages`（≤12 页连续）`prt_render_page_image`（原图）`prt_resolve_evidence` `prt_read_memory` |
> | 窗口 | `prt_open_paper` `prt_navigate` `prt_locate_quote`（跳页并高亮原文） |
> | 笔记批注 | `prt_list_notes` `prt_create_note` `prt_update_note` `prt_delete_note` `prt_list_annotations` `prt_create_annotation` `prt_update_annotation` `prt_delete_annotation` |
> | 书架 | `prt_list_folders` `prt_create_folder` `prt_move_paper` `prt_plan_library_change` `prt_apply_library_change` |
> | 记录 | `prt_get_operation` `prt_undo_operation` `prt_get_job` `prt_cancel_job` |
>
> 查找卡片、全文检索、目录、选区、记忆、文件夹及外部客户端调用的 `prt_search_web` 由正在运行的 prt 窗口执行。Codex 原生网页搜索由当前 Codex 提供方执行。划词翻译和解释沿用原有模型接口。

prt 保留原助手工作区、模型接口、Alina／自定义名称、个性偏好和全部历史，新增 **Codex 可选连接**。用户在同一入口里选择“原有模型接口”或“Codex”，无需管理两个平级助手。首次使用默认原有模型方式；选择后，新会话记住连接和模型。新建 Codex 会话默认使用整个资料库，旧有限范围会话可在设置中升级。

选择 Codex 后，由真实 Codex 运行时负责思考、调用工具和继续任务；prt 提供论文文本与原图、窗口控制、笔记及批准后的书架操作。该连接不需要另配一套 prt 模型，但不会替代或删除原模型接口。

v1.5.1 修正 Windows 模型来源：优先使用已安装 Codex 桌面应用附带的运行时，未安装桌面应用才回退到 PATH 中的 CLI。设置显示来源、版本和“默认模型”的实际名称；默认遵循 Codex 配置，而不是直接取模型目录的首选项。明确选择的模型保持优先，找不到指定模型时拒绝发送，不静默降级。这解决同机旧 CLI 与桌面端模型目录不同的问题，不代表 prt 已附着到桌面端正在进行的某段聊天。

| 使用位置 | 连接方式 | 共享内容 |
| --- | --- | --- |
| 在 prt 中对话 | prt 管理 Codex App Server 会话与任务 | 已选论文、页图证据、笔记和操作回执 |
| 在外部 Codex 中操作 prt | 同一个 prt 程序提供 MCP stdio 桥接 | 相同论文身份、内容版本和操作服务 |

外部 Codex 聊天不自动复制到 prt。prt 内的会话有独立、持久的 Codex thread 映射；恢复不是自动重发原问题。

## 在 prt 中使用

1. 打开原助手工作区，或在论文阅读界面使用对话输入框。原有模型接口仍按原设置使用。
2. 需要 Codex 时，新建空会话，在“设置 → 对话连接”选择 Codex，检测运行时与账号、选择模型。已有 Codex 提供方可继续使用；不复制凭证文件到 prt。
3. 新建 Codex 会话默认可使用整个资料库；旧有限范围会话保留原授权，可在设置中选择“允许 Codex 使用整个资料库”。普通聊天不要求读取论文。保存后，追问和恢复沿用这段对话的连接。
4. 回答显示实际工具回执和来源。停止先请求中断，服务确认后才显示已停止；已经保存的笔记不会因此自动撤销。
5. 从历史继续同一会话。设置可切换连接和模型；已有内容时切换连接会自动新建会话，原历史保留。

需要 Codex 在本机创建文件或运行命令时，打开「设置 → 对话连接 → 当前会话」，把「Codex 访问权限」改为「完全访问」，再点「保存会话设置」。设置从当前会话的下一条消息生效。完全访问以当前系统用户的权限运行，默认工作目录为用户主目录；可以在问题里指定目标文件夹。要收回权限，在同一处切回「只读」并保存。其他会话保持各自的权限。

已有内容的会话不会被改写为另一种连接。设置中切换连接并保存时，prt 自动另建会话，原对话保留。角色偏好仍用于原模型接口，Codex 使用自身会话，不强制创建另一身份。

### 版本化笔记与迁移

在“设置 → 对话连接”预览迁移，再明确启用。同名论文的旧资料归属必须确认，不能自动复制给两个候选文件。旧文件保留，新写入使用稳定 paperId 和实体版本。迁移未启用、归属不明或 PDF 已替换内容时，写操作会明确拒绝；不能通过整数组覆盖绕开。

## 在外部 Codex 中使用

在设置中选择论文范围、权限和有效期，创建连接并使用界面给出的 MCP 配置。每个连接绑定一个 libraryId；多个便携库分别配对。prt 必须运行。

Windows 发布程序自身支持 MCP stdio，无需额外安装 Node。Node 开发版使用桥接脚本。连接凭证保存在当前用户专用目录；配置只携带库和连接标识，不打印密钥。撤销后，排队操作和缓存返回仍需重新授权。

**在 T3 Code 中使用：** 创建连接后，复制“T3 Code 配置”，合并进 `~/.t3/userdata/settings.json` 的 `mcpServers`；之后新开的 Claude／Codex 等助手会话即可调用 prt 工具。

示例任务：

> 找到 Transformer 论文，打开架构图所在页，读取原图，解释它，并保存为这一页的笔记。

成功必须有正确文件、实际显示页面、真实图像及笔记保存回执。发送命令不等于已经打开；版本变化或用户刚切换页面时应重新取得上下文。

## 冲突、停止与恢复

- 不同笔记并发新增均保留。同一笔记的旧版本修改会冲突，本地草稿保留。
- 保存成功但回复丢失时，原 operationId 重试返回原回执；改变参数会被拒绝。模型另造新 ID 不属于这项去重保证。
- 对话每轮保留独立的结果快照。即使另一窗口已经继续下一轮，仍按原 requestId／runId 恢复原答案与回执；检查状态不会重新发送问题。
- 操作记录提供条件撤销。用户后续修改过的笔记不能被旧撤销覆盖。
- 书架变更先生成摘要计划，用户批准后才能执行；版本、路径或摘要变化会使旧批准失效。移除进入可恢复区。
- PDF 替换后内容版本改变，旧读取句柄、证据和写入不能自动指向新内容。
- 关闭区分后台继续、停止并关闭、取消关闭。删除会话建立删除标记，迟到输出不能复活会话。
- 原文与原始页图分开读取。扫描件没有文本层时如实返回，不暗中调用 prt 的另一套模型，也不把 OCR 冒充原文。
- 超时不等于后台资源已结束；未结束工作继续占用槽位，防止重试不断增加渲染。

## 技术边界

| 功能 | Node | Rust |
| --- | --- | --- |
| 资料库、身份、迁移、文件操作 | `integration/library-service.js`、`library-fs.js` | `integration_library*.rs` |
| 实体笔记与回执 | `integration/note-store.js` | `integration_notes.rs` |
| 连接、授权、MCP | `integration/connection-service.js`、`mcp-bridge.js` | `integration_transport.rs` |
| 窗口、PDF 任务与证据 | `integration/operation-broker.js` | `integration_broker.rs` |
| Codex 任务与恢复 | `integration/codex-runtime.js` | `codex_runtime.rs` |
| UI 服务与独立 PDF 来源 | `integration/app-service.js` | `integration.rs`、`window.rs` |

前端的 `integration-client.js` 冻结笔记操作；`integration-window.js` 检查窗口快照并确认实际完成；`integration-worker.js` 只读签发的 PDF 字节；`codex-session.js` 跟踪持久任务；`codex-settings.js` 管理范围、审批和恢复。

同一个 data 或 papers 根目录只能有一个 Node/Rust 写权威。旧上传、移动、删除等入口也经过同一服务。内容 hash 判断内容版本，不擅自合并两个副本或猜测外部改名的归属。

路径检查、文件身份与摘要复核用于拒绝冲突，不构成对同一系统用户恶意并发替换路径的完全隔离；文件系统路径操作仍存在检查到调用的时间窗口。尚未升级的旧程序不参与新的共同锁协议，升级前应关闭旧实例。

内置 Codex 默认以只读模式运行，关闭本机命令工具。选择完全访问后，本机命令可以访问当前系统用户有权读写的文件，包括所选论文范围以外的文件。prt 的论文范围和书架审批继续约束 prt 连接提供的工具。外部 Codex 的本机权限由它自己的宿主管理。

页图以 MCP 原生图片返回，PDF 页码从 1 开始。页面边长、像素、编码大小、文档大小与队列均有上限。不提供任意文件读写、脚本执行、API Key 读取或全配置导出工具。

资料发现是已授权文件的路径/名称检索，不等同于全文语义检索。返回覆盖情况与继续令牌，部分扫描无命中不能推断全库没有。

## 验证方式

全部测试使用隔离临时资料库，不修改用户 data、papers 或 Codex 全局配置。

```text
node test/run-unit.mjs
node test/integration-registry.mjs --rust
node test/integration-notes.mjs --rust
node test/integration-library.mjs --rust
node test/integration-download.mjs
node test/integration-conversation-race.mjs
node test/integration-library-http.mjs desktop/target/release/prt.exe
node test/codex-runtime.mjs --rust
node test/integration-read-browser.mjs
node test/integration-app-browser.mjs
node test/codex-settings-browser.mjs
node test/codex-timeline-browser.mjs
node test/codex-app-tools-browser.mjs
node test/integration-app-tools.mjs
node test/integration-desktop-wire.mjs desktop/target/release/prt.exe
node test/integration-desktop-wire.mjs desktop/target/release/prt.exe --native-lifecycle
node test/integration-transport.mjs --exe desktop/target/release/prt.exe
```

2026-11-29 发布前回归：40 组离线套件、76 项 Rust 单元测试、6 组工具与浏览器专项、7 组 Rust／原生桌面集成，以及安装器的 12 项生命周期检查均通过。安装测试包含从已发布 v1.4.7 升级、运行中升级、迁移冲突和卸载保留资料。源码包经过解包启动及敏感路径检查。浏览器检查用真实应用输入框、真实 PDF.js、跨窗口同步和协议替身；替身通过不等于真实模型通过。桌面检查使用隐藏的真实 WebView2 和单 exe stdio。本轮发布回归未重复付费模型任务；此前真实模型证据见下文。

`node test/integration-live-product.mjs --live` 明确运行真实模型，会产生模型费用。桌面通道测试同时加 `--native-lifecycle --live` 时，也会运行一轮真实模型，验证关闭最后窗口、后台完成、重新打开和退出。兼容探针为 `tools/codex-compatibility.mjs`，其成功不能替代生产端到端任务成功。

v1.5.0 的基线兼容证据使用 Windows `codex-cli 0.146.0`，验证了原生图片、随机图像识读、恢复追问和启动时取消竞态。v1.5.1 又核对了实际 Codex 桌面应用附带的 `codex-cli 0.171.0-alpha.13.2`：模型目录含 GPT-6.2、6.1 等，正式程序自动识别来源，并使用 GPT-6.2-Sol 完成真实后台请求、结果恢复和退出；未把这项单轮验证扩大为所有新模型都通过完整读图链路。真实 ChatGPT 登录尚未验证，不能用第三方提供方或登录协议替身代替。更新运行时后应重跑兼容与产品测试。

### 早期本地交付核验（发布前构建）

- 早期本地 release 构建版本为 1.5.1，SHA256 为 `2E380B58608AC196009F51245E60269ECB6BFBF9B493D08B6EFE06F13D71285D`。模型来源、原生页图、worker 故障恢复、GPT-6.2-Sol 后台真实请求及重开检查使用这一份二进制；MCP 与 Node/Rust HTTP 的完整基线验收记录保留在 v1.5.0 交付证据中。GitHub 发布资产以对应 Release 的 `SHA256SUMS.txt` 为准。
- Windows 安装包已生成并静默升级实际安装位置；安装登记版本、桌面快捷方式目标及安装版／仓库根程序的校验值均已确认。本次修复升级前后核对 74 个资料文件、共 276,490,391 字节，论文、笔记、会话和配置内容一致；不把 WebView 缓存及程序日志计入资料校验。
- 安装后的自动启动命令被执行环境策略拒绝，因此没有声称本机常用实例已启动。可使用原桌面快捷方式正常启动；同一正式程序已在隔离库中完成实际启动、后台运行、重开与退出测试。
- 外部完整任务及多论文比较有真实模型证据；第一次组合测试文件的总状态因后续恢复测试中断而为失败，不能整体算通过。后续单独的生命周期测试已通过，补足了取消、重启恢复和删除场景。

## 36 项验收追踪

| 场景 | 当前证据与剩余验证 |
| --- | --- |
| A01 外部完整任务 | 真实模型同一轮完成查找、实际跳页、随机原图识读、笔记保存及回执；条件撤销已验 |
| A02 内部三篇对照与追问 | 真实模型读取三篇独立资料并追问，保留 thread 上下文；实际输入框连接选择与恢复另有浏览器回归 |
| A03 读 A 时切到 B | 固定 PDF 字节、冻结写目标、迟到操作保护已测 |
| A04 多窗口选区 | 窗口绑定、独立选区快照、选区变化后拒绝旧操作已测 |
| A05 排队时人工翻页 | viewRevision、异步打开前复核、实际完成回执已测 |
| A06 窗口离线重连 | 截止时间及旧命令拒绝已测 |
| A07 同名不同内容 | 双端身份、歧义归属与旧别名冻结已测 |
| A08 改名/移动归属 | 双端文件/文件夹计划、实际双窗口固定 URL 和身份同步已测 |
| A09 外部换 PDF | 内容版本、旧固定字节/证据拒绝、重新打开提示已测 |
| A10 扫描件 | 无文本层与原图已测，无第二模型 |
| A11 图片超限 | 尺寸/像素/字节限制及本机原生图片兼容已测 |
| A12 部分搜索 | 分页、覆盖统计与双端契约已测；只声称路径/名称检索，不冒充全文覆盖 |
| A13 并发新增 | 实体并发和双窗口显示已测 |
| A14 同实体竞争 | 冲突、冻结版本、草稿保留与恢复界面已测 |
| A15 写后丢回复 | 同快照回执、真实退出和原操作重试已测 |
| A16 同 ID 改参数 | 双端拒绝复用与跨论文协调已测 |
| A17 批准后改计划 | 摘要、版本及可信审批已测 |
| A18 同名同大小 | 双端拒绝覆盖，不进入旧删源分支 |
| A19 占用/满盘/跨卷 | Windows 真实独占句柄拒绝移动并保留原字节；EXDEV／ENOTSUP／ENOSPC 注入均未发布目标；真实满盘、独立卷和 exFAT 未测 |
| A20 提交后崩溃 | 笔记及文件提交边界真实进程退出后恢复；Node 链接/移除源后退出，由 Rust 读到同一持久回执；未模拟断电 |
| A21 停止保留已提交项 | 真实模型中断收到确认，笔记回执与取消独立；取消不充当撤销 |
| A22 人工改后撤销 | 双端条件撤销和界面冲突已测 |
| A23 删除后迟到输出 | 真实活动任务删除、持久删除标记、晚输出拒绝、重新启动拒绝已测 |
| A24 双窗同 thread | 排他发送、requestId 去重与冲突已测；后续任务开始后恢复早先丢失回复、重启后读原结果已通过双端与浏览器回归 |
| A25 恶意文献指令 | 无任意路径工具、权限范围、独立配置及工具禁用已测 |
| A26 撤销/过期 | 排队与返回重验、原生撤销、缓存禁止返回已测 |
| A27 唯一写权威 | 共同锁、分别锁根目录、崩溃释放已测 |
| A28 Node/Rust 一致 | 身份、笔记、库、运行时与真实桌面通道已测 |
| A29 运行时/账号异常 | 检测、登录协议、进程异常、超时已测；真实 ChatGPT 登录未测 |
| A30 退出/后台/恢复 | 隐藏原生窗口关闭至后台、真实 Rust App Server 任务在零阅读窗口时完成、图标重开取回结果与正常退出均已测 |
| A31 升级兼容 | 快照版本、迁移期间旧写入拒绝和进度删除墓碑已测；v1.5.1 正式构建、本机安装升级、两份程序 hash 及本次 74 个资料文件保持一致已核验 |
| A32 多便携库 | 库绑定、独立凭证及跨库拒绝已测 |
| A33 路径与竞争替换 | 可信扫描、路径拒绝、固定字节及冲突拒绝已测 |
| A34 过期/缓存/回执 | 重新授权、重验、回执保留与容量拒绝已测 |
| A35 网络导入 | 两端隔离下载与摘要计划、批准前不发布、内容篡改拒绝已测；DNS 固定、私网重定向、HTTPS 降级和响应上限已验 |
| A36 坏 PDF/大页 | 大页预算、取消队列及独立 WebView 已测；暂停专用 WebView 后 watchdog 销毁并重建、凭证轮换和重新渲染已测 |

## 在 PRT 里使用 Verre

顶栏的 **Verre** 打开完整工作区。阅读 PDF 时，在右栏选择 **Verre** 可边读边问。点「展开」切到完整工作区，点「返回」回到阅读。两个布局共用当前会话、输入草稿和已添加的图片。可以在 Verre 内选择本机可用的 Codex、Claude Code 或 ACP 智能体。

选中文字后，点「Verre」或按 Q 可加入草稿，点「解释」或按 E 会向当前智能体提问。「读懂论文」和 PDF 截图也进入 Verre。点回答中的 PDF 来源链接可以定位并高亮原选区。替换或移除的文件会显示来源不可用。译文标签、划词翻译和截图翻译使用 **设置 → 翻译 API** 中保存的配置。

固定版本的 Verre 源码保存在 `vendor/verre/`。React 聊天界面从本地源码构建，Rust 核心通过 `desktop/verre-host/` 链入阅读器，在同一进程内运行。智能体使用各自的登录，Verre 会话状态和 PRT 的 PDF 引用继续使用数据目录中的 `verre/`。Windows 安装包通过 `desktop/build.bat` 生成。Node 开发版可用 `tools/build-verre-panel.ps1 -NodeHost` 编译同一核心的原生模块。
