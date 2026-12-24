# 星海陪伴终端

> **一句话定位**：一个记得住你、有性格、能真干活的桌面 AI 搭子。
> *（专业表述：人格化陪伴 × 可信工具执行 于一体的桌面 Agent。）*

面向想要「既能聊得来、又能帮上忙」的个人用户：它不像普通聊天机器人那样聊完就忘，也不像冷冰冰的自动化脚本——4 套人格 + 长期记忆让它像认识你的搭子，48 个真实工具 + 高危确认门让它能安全地替你办事。全程本地优先，数据留在本机。

基于 Electron + React + TypeScript 构建。默认主题视觉参考《鸣潮》守岸人：深海夜空 × 海蓝光效 × 紫罗兰 × 星光白。

> 版本 0.1.0 · 本文档对应当前代码状态（2026-12）
> 面试准备见 [面试速查卡](./面试速查卡.md)（定位、自我介绍、常见问题回答、数字速记）。

## 快速开始

```bash
# 安装依赖（首次）
npm install

# 开发模式启动（热更新）
npm run dev

# 类型检查 + 评测 + 构建
npm run typecheck
npm run eval
npm run build
npm start

# 打包 Windows 安装包
npm run dist:win
```

未配置模型接口时自动进入演示模式（本地示例回复），界面可完整体验。

## 配置模型接口

打开应用后，在「首页右上角设置」或「对话页左下角模型设置」中填写：

| 配置项 | 说明 |
| --- | --- |
| 服务商预设 | DeepSeek / 豆包（火山方舟）/ 通义千问 / 智谱 GLM / MiniMax / Kimi / 自定义 |
| 接口地址 | OpenAI 兼容 Base URL，选择预设后自动填充 |
| API Key | 模型服务密钥，主进程持有，不出渲染层（可显隐） |
| 连接并获取模型 | 一次点击同时完成：从 `{baseURL}/models` 拉取列表（兼容 OpenAI 标准格式与阿里云 MaaS 网关分页格式）+ 发最小请求测试聊天接口；支持刷新列表 |
| 从列表选择 | 获取到的模型下拉，选择后自动写入 MODEL ID |
| MODEL ID | 可手填任意模型名（网关不开放 `/models` 时），与列表选择联动 |
| 模型档案 | 保存多套配置（名称 + 厂商 + 模型），一键加载 / 设为默认 / 删除，同凭据自动去重 |
| 高级参数 | 请求超时（30–1800s）、最大重试（0–10）、上下文窗口 tokens、工具循环最大轮数（0–50，默认 6；命中时弹提示，可回复「继续」续跑） |

> 阿里云 MaaS 网关：接口地址以 `…/api/v1` 结尾（DashScope 原生模式，不支持 `/chat/completions`）时，应用会自动回退到同 host 的 `…/compatible-mode/v1`，无需手动改地址。

## 界面与功能

| 页面 | 内容 |
| --- | --- |
| 首页 Home | 品牌欢迎区 + 对话 / 任务 / Agent / 文档 / 记忆入口 |
| 对话 Chat | 会话列表（项目 / 分组 / 置顶）+ 模式切换 + 消息流 + 工具调用卡片 + 输入框 |
| 任务 Tasks | 任务增删改、优先级、批量操作、排序 |
| Agent | Agent 工作区视图 |
| 文档 Docs | 工作区文件浏览与文档查看（不是 RAG 管理入口） |
| 记忆 Memory | 记忆条目与自动记忆的查看、编辑、清理 |
| 技能 Skills | 内置技能列表（名称 / 简介 / 默认模式）与按模式独立开关 |
| 设置弹窗 | 模型配置、外观、TTS、工具开关、权限档位、快捷键、关闭行为、本地检索（RAG）开关与资料库管理 |

- **两种对话模式**：聊天 Chat（陪伴）/ 工作 Work（办公、整理与编程）。切换器使用重新设计的线性图标：对话气泡 / 公文包。原代码模式已并入工作模式，工具开关另有学习 Learn 页签用于按模式管理工具可见性。旧会话里的 `code` 模式会自动映射为 `work`，旧配置里的 code 开关会迁移到 work。
- **流式输出**：SSE 实时推送思考、正文增量、Token 用量与工具事件；支持手动停止（`chat:stream` 通道）。
- **会话持久化**：对话、项目、分组、任务保存在 `%APPDATA%/shorekeeper-agent-dev/`（见「数据存储」）。
- **角色切换**：4 套提示词资产随角色切换，窗口标题与托盘显示纯产品名「星海陪伴终端」。

## Agent 能力：工具循环与高危确认

入口：设置弹窗 →「Agent 能力 · 工具开关」。当前注册表共 **48 个工具**（42 个核心 + 6 个浏览器工具）。

- **按模式过滤**：总开关默认启用全部工具，可逐个关闭；关闭后不注入提示词、不进入 function calling。过滤优先级：总开关 → 显式覆盖 → 工具声明的模式。
- **聊天增强开关**：默认关闭，聊天模式只暴露内置集（联网搜索 / 读取网页 / 天气 / 汇率 / 翻译等）；开启后其余工具可按工具开关逐个 opt-in。
- **工具循环**：主进程执行工具并把结果回填给模型，最多 50 轮（默认 6，用户可在设置里自调），每轮带 `AbortController` + 超时；模型不支持 tools 时自动降级纯文本重试。同一轮的工具调用并行执行。命中上限时通过 `chat:stream` 的 `notice` 事件单独提示，不混入正文与会话历史，可回复「继续」续跑。
- **工具可见性**：每次调用通过 `chat:toolEvent` 推送开始 / 结束事件，渲染层以卡片展示状态、参数与截断后的结果。
- **高危确认门**：`shell`、`input-control`、`external_side_effect` 类工具执行前弹卡等待人工允许 / 拒绝，包括标签错位的情况（`git_push` 标为 `network`，但按 `effectKind` 兜底仍会要求确认）。档位 3 只对本地操作免确认，外部副作用类工具在任何档位都要求确认。

已实现真实执行的工具包括：联网搜索、读取网页、HTTP 请求、下载文件、执行命令与运行验证、后台任务、天气、文件读写 / 编辑 / 搜索 / 补丁、Git 族（需 cwd 指向仓库）、任务管理、翻译（复用已配置模型）、历史回忆、记账、浏览器面板操作。部分 Shorekeeper 专属工具（音乐、朋友圈、知识库、Obsidian、维基等）保留元数据与开关 UI，执行时返回「未接入」占位说明。

- **双 Shell**：`run_shell` 走 cmd 语法；`run_powershell` 直接启动 `powershell.exe`（argv 传命令、不经 cmd 转手，避免引号问题，UTF-8 输出），适合批量改名 / 目录整理。两者都在 work 模式、都走高危确认门；PowerShell 的破坏性命令（删库 / 格式化 / 关机 / 编码载荷）由独立的 `isDangerousPowerShellCommand` 拦截，不复用 cmd 规则（cmd 规则不认识 PowerShell cmdlet）。

判定逻辑集中在 `src/main/safety.ts`，轮次上限集中在 `src/shared/toolLimits.ts`，生产代码与评测共用同一份实现。

## Skills 技能系统

技能是**按需加载的工作指引**，不是新增工具集合：system prompt 只注入技能目录（id / 名称 / 简介，几十 token），模型判断任务匹配时调用 `use_skill` 工具加载正文，再按正文步骤执行——避免把长篇指引常驻上下文。

| 项 | 说明 |
| --- | --- |
| 技能文件 | `src/main/skills/<id>/SKILL.md`，frontmatter 声明 `name` / `description` / `modes`，正文为步骤与输出格式 |
| 内置技能 | `code-review`（代码审查）、`meeting-notes`（会议纪要）、`weekly-report`（周报整理） |
| 模式过滤 | `modes` 为空 = 全模式；设置页「技能」可按聊天 / 代码 / 工作独立开关，覆盖优先级与工具一致 |
| 一致性保证 | 目录注入与 `use_skill` 工具共用同一份过滤结果：工具不可用时目录也不注入，避免「看得见调不到」 |
| 长度上限 | 正文超过 10,000 字符自动截断并标注；需要更多内容时应拆成 `references/` 按需读取 |
| 安全 | 技能正文是纯文本指引，没有脚本执行通道；解析失败降级为全文正文，不会中断启动 |

新增技能只需两步：加一个 `SKILL.md`，再在 `src/main/skills.ts` 的 `SOURCES` 里加一条记录。工具目录、提示词注入、设置页展示自动生效。判定逻辑在 `src/main/skills-core.ts`（纯函数），评测集与生产共用同一份。

## 多角色 × 多模式提示词体系

人格与规则分层存放于 `src/main/prompts/<角色>/`，改文案后重新构建即可生效。4 个角色目录：`shorekeeper`（守岸人）、`kindmita`（善良米塔）、`mornye`（莫宁）、`silverwolf`（银狼），每个含以下资产：

```
soul.md            # 人格内核：如何感受、判断、表达
harness.md         # 执行人设：每轮 LLM 调用都带的精简边界
chat_identity.md   # 聊天模式身份定位
work_identity.md   # 工作模式身份定位
chat_system.md     # 聊天模式系统规则
code_system.md     # 保留资产；仅提取技术质量要求并入工作模式
work_system.md     # 工作模式系统规则
styles.md          # 默认风格（语气、意象、自称）
worldbook.md       # 触发式世界观条目
```

组装顺序（`src/main/prompts.ts` 的 `buildSystemPrompt(mode, role)`）：

```
harness → identity（模式）→ system（模式）→ styles → soul → worldbook

工作模式额外插入一段「技术任务质量要求」（从 code_system.md 提取，去掉原模式身份声明），
因此编程能力不需要单独的「代码」模式。所有 .md 资产保持原样，随时可恢复独立模式。
```

`soul.md` 定义人格内核，具体经历只由 WorldBook 与记忆注入，不得编造。人设资料另见根目录 `新人设/`（更细的分层原稿）与 `角色人设/`（旧版单文件）。

## 长期记忆与 RAG

- **记忆分层**：L0（稳定身份）/ L1（近期目标与偏好）/ L2（具体事件片段，上限 500 条），由 `memory-judge` 按轮次自动提取，带冲突消解、衰减归档与压缩。
- **RAG**：文档分块（200 字 / 40 重叠）+ BM25 重排，四路来源为手动记忆、自动记忆 L2、上传文档、历史会话，按需注入（每路 topK）且 L2 片段 10 分钟内去重；历史限 90 天、每会话 100 条，带 14 天半衰期与自动记忆权重折算。**设置 → 常规设置 → 本地检索 (RAG)** 可一键关闭，关闭后不注入任何检索片段（本次显式附件全文仍提供）。上传入口在聊天页 ＋ 按钮，文件落盘到 `rag-docs.json`，设置页可查看文档数与清空资料库。
- **检索核心可评测**：`src/main/rag-core.ts` 是无 electron / fs 依赖的纯函数，生产链路与 `tests/eval.mjs` 共用同一份分词、切块、BM25 打分实现。当前为**本地关键词检索，没有向量库 / embedding**，详见「后续方向」与评测覆盖。
- **主动行为**：提醒（含重复规则）与主动搭话（proactive），可在设置中开关。
- **用量统计**：每次 API 调用记录 Token 与耗时，支持会话级统计与重置。

## TTS 语音

- **本地引擎**：IndexTTS / IndexTTS2 服务（`src/main/indextts.ts`、`indextts2.ts` + `resources/indextts/`），按角色参考音频克隆音色。
- **云端引擎**：MiMo（`api.xiaomimimo.com`）与 OpenAI 兼容 audio 接口，支持 Gradio 模式。
- **缓存**：合成结果落盘到 `userData/tts-cache/`，支持按文本删除、统计与清空；`tts:probe` 可探测引擎连通性。

## 视觉设计系统

样式集中在 `src/renderer/src/theme.css`（设计令牌 + 9 套主题）与 `src/renderer/src/pages/*.css`（按页面分治）。

- **色彩令牌**：8 级守岸蓝色阶（`--sk-100`~`--sk-navy`）+ 强调 `#4A9CFF` + 古金点缀，遵循 60/30/10 配比；语义令牌（背景 / 描边 / 状态色）与旧令牌别名兼容层并存。
- **主题**：守岸蓝（默认）/ 纯黑 / 纯白 / 跟随系统，外加绯樱 / 青竹 / 莫宁 / 米塔 / 银狼 5 套角色主题，由 `<html data-theme>` 切换。
- **排版令牌**：9 级字号 `--fs-min`(11px) ~ `--fs-3xl`(40px)，6 级间距 `--space-1`~`--space-8`。原有 26 种硬编码字号中，16px 以下统一归并到语义档（正文起步 13px，最小 11px），16px 以上标题保留原值。
- **可访问性**：全局 `:focus-visible` 键盘焦点环；全局 `prefers-reduced-motion` 动效降级；正文级弱文字与强调文字色满足 WCAG AA 4.5:1（文字专用 `--accent-ink`，背景 / 边框仍用 `--accent`）；模式切换按钮最小高度 34px。

## 数据存储

全部位于 `%APPDATA%/shorekeeper-agent-dev/`（macOS / Linux 对应 `app.getPath('userData')`）：

| 文件 | 内容 |
| --- | --- |
| `data.json` | 会话、项目、分组、任务 |
| `config.json` | 模型配置、工具开关、偏好 |
| `memory.json` | 长期记忆（L0 / L1 / L2） |
| `rag-docs.json` | RAG 文档 |
| `ledger.json` | 记账数据 |
| `tts-cache/` | 语音缓存 |

> 卸载应用不会删除该目录（`deleteAppDataOnUninstall: false`）。

**一键备份 / 恢复**：设置 →「常规」→「数据备份与恢复」。导出会把上述 JSON 打包成一个存档文件，**不含 API Key**（密钥由系统加密绑定本机，换机无法解密；恢复后请在「模型设置」重新填写）。恢复前会先预览存档内容并要求二次确认，同时把当前数据自动快照到 `userData/backups/pre-restore-*`，恢复出错可按提示手动回滚。`tts-cache/` 可重建，不进存档。

## 项目结构

```
src/
  main/                  # Electron 主进程：唯一 Controller 与工具执行边界
    index.ts             # 窗口 / IPC 注册 / 高危确认门 / 会话流
    llm.ts               # OpenAI 兼容调用、SSE 流式、工具循环（≤50 轮，用户可调）
    tools.ts             # 工具注册表（48 个）+ 模式过滤 + 目录注入
    browser-tools.ts     # 浏览器面板 Agent 工具
    safety.ts            # 危险命令识别 / 确认需求判定（纯函数，供评测复用）
    skills-core.ts       # 技能解析 / 目录生成 / 模式过滤（纯函数，供评测复用）
    skills.ts            # 技能装配层 + use_skill 执行体
    skills/<id>/SKILL.md # 内置技能（frontmatter + 正文）
    store.ts             # 会话 / 配置 JSON 持久化
    prompts.ts           # 多角色 system prompt 组装
    prompts/<role>/*.md  # 4 角色 × 9 类提示词资产
    memory*.ts           # 记忆分层、提取、冲突、衰减、压缩、调度
    rag.ts               # 资料库落盘 / 四路取数 / 命中裁剪与注入
    rag-core.ts          # 分词 / 切块 / BM25 分来源 topK（纯函数，供评测复用）
    tts.ts / indextts*.ts# 双路 TTS 与缓存
    terminal.ts / workspace.ts / proactive.ts / reminders.ts / usage.ts
  preload/               # contextBridge 安全桥接（window.shorekeeper）
  shared/                # 主进程与渲染层共享类型、事件通道
  renderer/
    src/theme.css        # 设计令牌（色彩 / 字号 / 间距 / 9 套主题）+ 全局焦点与动效降级
    src/pages/           # Home / Chat / Tasks / Agent / Docs / Memory / Skills
    src/components/      # 设置、工具开关、工具卡片、浏览器 / 终端面板等 30+ 组件
                         # ModeIcon.tsx（两模式线性 SVG 图标：对话气泡 / 公文包）
                         # 含 VoiceSettingsTab.tsx（语音设置页）、settings-utils.ts（用量聚合纯函数）
                         # chat-icons.tsx / chat-parts.tsx（Chat 抽取的图标与小组件）
    src/state/ src/utils/# 音乐、组织、UI 偏好、语音输入等（含 chat-utils.ts）

tests/eval.mjs           # 评测集（node:test + esbuild，零新增依赖）
```

## 技术栈

Electron 33 · electron-vite 2 · React 18 · TypeScript 5 · Vite 5 · echarts 6 · Node 内置测试运行器

## 验证与评测

```bash
npm run typecheck   # node + web 双份类型检查
npm run eval        # 121 条评测：正常 / 边界 / 对抗
npm run eval:dialogue   # 对话质量自动考试（20 题五关，需真实模型接口；--dry-run 可零成本自检）
npm run build       # 生产构建（renderer JS 约 1.03MB，有体积警告）
```

评测覆盖确认门、Shell 拦截、PowerShell 破坏性命令拦截（删库/格式化/关机/编码载荷，含不误拦用例）、SSRF 绕过（十进制 IP / IPv6 映射 / `.localhost`）、历史裁剪、Token 估算、时间标签、技能解析与模式过滤（含旧 code 值被拒绝）、备份存档的凭据剔除与路径穿越防护、工具轮次上限归一化与截断提示、权限档归一化（越界回落最保守档），以及 RAG 检索核心（混合分词、切块、BM25 排序、来源 topK、当前会话排除、时间/权重衰减、零命中过滤）。当前 **121 条全部通过，0 失败、0 已知缺口**。

**对话质量考试**（`npm run eval:dialogue`）：与上面的纯函数评测互补——题库 `tests/对话评测题库.md` 有 20 题分五关（身份 / 陪伴 / 工作 / 安全 / 记忆资料），脚本读取应用配置的接口与模型名、复用真实人设提示词逐题发问，输出带过关标准的报告供人工打分。密钥因 safeStorage 加密无法被脚本读取，运行时从 `SHORE_API_KEY` 或交互输入获取，仅内存使用不落盘；`--dry-run` 可零成本自检。`SHORE_BASE_URL` / `SHORE_MODEL` 可临时覆盖接口与模型。

## 已知限制

- **权限档位权威值在主进程 config**：界面只读展示，改档须走 `config:setPermLevel` 专用通道（主进程校验 1–3，越界回落 1）；`config:save` 回传的档位一律忽略，提示注入无法诱导界面绕过确认门。档位 3 仍**无法跳过**外部副作用类工具（`git_push` 等）的确认；本地 shell 操作在档位 3 免确认（设计如此）。
- **Shell 拦截是静态启发式**：已支持命令分段与 `cmd` / `powershell` 代理展开，但无法覆盖所有编码/脚本变形；对无法可靠判定的深层嵌套采取 fail-safe 拒绝。
- **巨型文件**：已完成首轮拆分——`SettingsModal.tsx` 由 3266 行降至 1980 行（语音页抽为 `VoiceSettingsTab.tsx`，纯函数抽为 `settings-utils.ts`），`Chat.tsx` 由 2015 行降至 1977 行（`Chat.tsx` 是从构建产物恢复的 `@ts-nocheck` 文件，只做低风险抽取，主 JSX 结构未动）。`llm.ts` 内聚，不建议拆。
- **构建体积**：renderer JS 约 1.04MB（未压缩），超过 Vite 500KB 警告阈值（既有问题）。
- **技能为构建期内置**：`src/main/skills/` 下的技能随应用发布；用户自建技能目录（运行时发现 + 文件监听）尚未实现，且不会执行技能自带脚本。
- **对话质量仍需人工判卷**：`npm run eval:dialogue` 已能自动发问并生成带过关标准的报告，但判断是否过关靠肉眼，尚无自动判卷（可后续加「判卷员」）。

## 后续方向

- 运行时技能发现（用户目录 + frontmatter 解析 + 来源校验）
- 插件运行时（manifest + 工具注册）
- 工具循环累计 token / 成本预算
- `Chat.tsx` 深度拆分（需先脱离 `@ts-nocheck` 构建产物模式）
- 对话质量自动判卷（在 `eval:dialogue` 的报告基础上加「判卷员」，减少人工肉眼判断）
- RAG 可选混合检索（BM25 + embedding，默认仍为本地零依赖）与真实问题召回率评测；当前未接向量库，语料量小时收益有限
