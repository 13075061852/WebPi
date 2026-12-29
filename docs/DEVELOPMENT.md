# 开发指南

[返回项目首页](../README.md) · [全部文档](README.md)

## 环境与启动

源码开发需要 Node.js ≥ 22.19.0、npm 和 Git。当前主要支持 Windows x64；其他平台的终端和系统集成需单独验证。

```bash
npm ci
npm start
```

依赖版本由 `package-lock.json` 固定。首次运行需能下载 Electron 二进制。Windows 启动器通过 Electron 包初始化运行时，再生成带开发图标的可执行文件。应用优先使用随包内核。需要调试其他 Pi SDK 时，可通过 `PI_HALO_PI_PATH` 显式指定入口。

已有 Pi 用户共用 `~/.pi/agent/` 下的认证、模型、技能和扩展。测试应使用隔离配置，避免改动个人账户及真实项目。

### 本机文件

| 目录 | 用途与清理范围 |
| --- | --- |
| `.local/` | 可选的便携 Rust（`rust/cargo`、`rust/rustup`）和 GitHub CLI（`gh/bin/gh.exe`）。未安装系统工具时请保留。 |
| `.cache/rust-build/` | Cargo 编译缓存，停止构建后可清理。 |
| `tmp/` | 测试、基准和实验文件。清理前检查是否有原稿或旧工具链。旧路径 `tmp/rust-local`、`tmp/tools/gh` 仍兼容。 |
| `build/generated/` | 原生引擎和安装器生成物。保留 `build/` 中的源码、配置与受校验的 DLL。 |
| `dist/`、`test/results/` | 安装包、解包产物、验证及发布报告，按[发布流程](RELEASING.md)管理。 |

### Windows 桌面观察引擎

Windows x64 开发机可用稳定版 Rust 工具链（MSVC 或 GNU）执行 `npm run build:desktop`。Cargo 按 `native/desktop/Cargo.lock` 构建，输出到 `build/generated/halo-desktop.exe`。修改 Rust 后需要重新构建。开发启动不会自动下载工具链或等待编译。没有生成物时沿用 WinApp CLI。Windows 安装包构建会自动编译该组件。

首次查询窗口才启动助手。它通过匿名管道处理窗口枚举、状态、可见文字匹配和任务栏位置查询。前台窗口及控件身份发生变化时中止批次。助手不可用时只回退只读查询，已经发出的点击和键盘输入不会重放。会话结束或空闲 30 秒时关闭进程。

语音字幕固定到任务栏时使用独立的原生助手实例。开发环境需要已构建的 `halo-desktop.exe`。固定期间约每 1.5 秒读取一次任务栏和控件的矩形，按显示器缩放换算空位。该请求不读取按钮文字或窗口标题，退出固定或挂断即释放实例。

- `npm run test:desktop-engine` 编译并检查原生程序、进程退出、超时、取消和回退。
- `node test/e2e/e2e-desktop-engine.mjs` 在两个临时 Windows 窗口核对可见文字、中英文输入和连续点击。会使用真实键鼠，请在交互桌面空闲时串行运行。
- `node test/e2e/e2e-desktop-excel.mjs` 需要桌面版 Microsoft Excel 和已构建的观察引擎。新建独立空白工作簿，单次调用按键逐格输入 45 条乘法口诀。仅在第 90 步后截图并只读核对 A1 至 I9、公式状态和剪贴板序号，测试簿关闭时不保存。
- `node test/e2e/e2e-desktop-paint.mjs` 使用真实 Windows 画图，请先关闭画图并使用默认画笔。测试 24 笔小象和 45 笔加细节的版本，核对实际笔迹并撤销。可追加 `tmp/` 内可信的基线源码目录（需含 `src/main` 和 `src/shared`），同一画布交替对照各三次。记录中的绘制、截图与调用耗时不含模型响应时间。
- `node test/e2e/e2e-desktop-handoff.mjs` 在临时窗口用独立的 Windows 输入事件测试用户插手。先运行 `npm run test:desktop-engine`，等待交互桌面空闲，串行执行。核对 1.5 秒空闲期、二次介入、回执与焦点字段匹配、绘画断点、失焦等待、轻微移动和 Esc。截图及记录写入 `test/results/`。

启动与聚焦使用单独的等待策略。`open` 和 `focus` 共用单次调用 10 秒的总时限，连续键鼠活动时单次让渡最多等 3.5 秒。还原最小化窗口前只检查输入是否空闲以及用户是否切走。超时不重启应用，返回当前阶段和已知窗口句柄。`node test/verify-desktop-opening.mjs` 验证异常路径，`node test/e2e/e2e-tool-timeline.mjs` 验证状态展示。

桌面协作共用系统指针。让渡前先释放 AI 按下的按键。目标重新回到前台且键鼠空闲后，核对窗口身份、坐标、焦点和结果，只继续未执行部分。按下 Esc 会终止当前对话的桌面操作，直到下一条用户消息。绘制、点击等动作让渡超过两分钟时要求重新观察。手动点按缺少新增回执、输入值不完全相符、拖放途中被打断或窗口布局变化时，不自动重放。引擎只判断当前可见且非密码的焦点输入框是否与给定文本完全一致，不将字段值返回给调用方。

- `node test/e2e/e2e-long-history.mjs` 用离线 300 轮会话检查切换、向前翻页、图片、滚动锚点和窗口尺寸。以 `HALO_HISTORY_BASELINE` 指向旧版源码根目录可采集相同负载的基准。
- `node test/e2e/e2e-history-rail.mjs` 在同一夹具中检查左侧历史刻度、悬停预览、书签、滚轮与键盘跳转、连续补页、跨页图片和流式回复。与其他桌面检查串行运行。
- `npm run test:workspace-endurance` 检查八个并发任务、草稿和重启。设置 `HALO_ENDURANCE_ROUNDS=25` 或更高可比较多轮垃圾回收后的 DOM 节点、事件监听器及堆用量。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `src/main/` | 窗口、Pi SDK、账户、项目服务、文件、IPC 模块与更新逻辑 |
| `src/shared/` | 主进程/预加载/测试共享的 IPC 通道清单等公共契约 |
| `src/preload/` | 渲染层可调用的受控 IPC API |
| `src/renderer/` | 原生 HTML/CSS/JavaScript 界面与本地文件预览 |
| `assets/` | 图标、技能、主题及办公示例 |
| [`website/`](../website/) | 独立静态官网，目录和自检入口见[官网维护指南](WEBSITE.md) |
| `scripts/` | 启动、检查、构建及发布工具 |
| `test/` | 离线回归、Electron 验证与调试工具 |
| `docs/` | 使用、开发、发布说明及历史验证记录 |

`node_modules/`、`dist/`、`tmp/` 及可再生成的测试截图和日志不纳入版本管理。

## 检查与测试

```bash
npm run check:source   # 并行执行语法、ESLint、夹具可移植性和两组类型检查
npm run check:types    # 检查 src 下的自有代码，再对共享契约、设置存储等启用严格模式，不生成文件
npm run check          # 全量语法检查（node --check 遍历 src/scripts/test）
npm run lint           # eslint 静态检查
npm run test:inject    # 预览注入脚本语法（离线）
npm run test:regressions # 离线功能回归：项目/账户隔离、用量、输入消息和文档预览，无需模型账户
npm run test:render    # 注入模拟 pi 事件流 + DOM 断言 + 截图（test/e2e/）
npm run test:workspace-safety # 项目不可用、草稿隔离、历史搜索与重命名、Esc 和真实 DOM 增量渲染
npm run test:workspace-memory # 重启后项目与对话恢复
npm run test:workspace-endurance # 8 个并发流式任务、跨项目切换、草稿与重启，用本机模拟模型
npm run test:terminal-memory # 终端恢复、暂停记录和确认清除
npm run test:terminal-input-history # 真实键盘回显、命令历史与迁移
npm run test:desktop-control # Windows 交互桌面，两个临时窗口，实测常规与小窗的操作提示、截图隔离、鼠标轨迹、滚动、跨窗口 OLE 拖放、中途取消和窗口管理
node test/e2e/e2e-bundled-pi.mjs --electron --desktop-target # 本地模型夹具通过真实 Pi 检查拖放、轨迹、分笔绘制、连续点击、中英混输和局部截图
node test/e2e/verify-stream-render.mjs  # 流式 markdown 增量渲染与全量渲染等价性
node test/tools/bench-stream-render.mjs # Node 模拟 DOM 写入量与耗时，不含布局和绘制
node test/verify-environment-repair.mjs # 模拟故障、取消、动态模型和受限修复工具
node test/e2e/e2e-environment-download.mjs # Electron 本地跳转、代理切换和校验
node test/e2e/e2e-environment-compatibility.mjs # PATH 冲突、修复结果和切换设置页
node test/e2e/e2e-environment-settings.mjs # 实际 Electron 检测和模拟安装交互，不安装系统软件。加 --packaged 检查打包版
npm run test:treewatch # 文件树 watcher：外部改动自动刷新
npm run test:multisession    # 多会话并发：A 后台执行中切 B 发任务，验证不中断 + 徽标 + 切换保留（真实模型）
npm run test:multisession-ui # 多会话 UI 级：执行中新建会话、running 徽标、切回后结果渲染（真实模型）
npm run test:reallink  # 真实链路：真实 prompt → IPC → 实时渲染（需已登录模型）
npm run test:workspace # 真实链路：agent 创建页面 → 自动预览 + 文件树 + 改动标记
```

- `test/e2e/`：维护中的端到端/单元验证套件（npm scripts 入口）
- `test/tools/`：手动诊断、性能基准与安装器预览。先阅读[测试说明](../test/README.md)，使用隔离环境。
- 截图输出到 `test/shot-*.png`，测试日志输出到 `test/results/`；这些可再生成的文件不纳入版本管理。CI（GitHub Actions）执行源码检查及离线回归；具体范围以 `.github/workflows/ci.yml` 为准。

离线回归不需要个人模型账户。标注「真实模型」或「需已登录模型」的检查可能产生模型用量。源码 GUI 测试前清除 `HALO_PACKAGED_EXE`，按顺序执行，避免窗口抢占焦点。Windows CI 还会从干净依赖初始化 Electron，并用隔离配置串行运行工作区安全、重启恢复和并发切换检查。

`npm run test:workspace-endurance` 使用临时项目和本机回环服务，默认执行 4 轮。可在 PowerShell 中临时设置 `$env:HALO_ENDURANCE_ROUNDS='100'` 做较长验证，结束后执行 `Remove-Item Env:HALO_ENDURANCE_ROUNDS`。脚本检查回复归属、后台完成、空白会话被回收后的草稿以及重启后的历史，并记录渲染器垃圾回收后的 JS 堆、DOM 节点和事件监听器数量。采样范围不包含主进程及系统总内存。

## 内置技能维护

- `assets/skills/<name>/SKILL.md` 的目录名和 frontmatter 的 `name` 保持一致。用单行 `description` 写明任务范围和容易混淆的场景，一级标题用作中文名称。将较长的参考资料放到按需读取的文件里。
- `src/shared/builtin-skill-info.mjs` 管理设置页的顺序、分组、简述、搜索词和示例。这些展示信息不会附加到每轮模型提示中。涉及专用工具时，在 `src/main/pi-bridge.mjs` 中按同一份会话设置注册，并在 `src/main/builtin-skills.mjs` 核对共用策略的过滤范围。通用授权与收费确认规则应始终保留。
- `npm run test:regressions` 包含技能清单、相对链接、开关、真实 Pi 资源与工具注册测试。使用 `npm run test:workspace-safety` 检查前端与真实 SDK 的重载、草稿和中文斜杠指令。用 `node test/e2e/e2e-environment-settings.mjs` 复核窄屏、搜索和设置持久性。

## 运行架构与原生依赖

```
src/
  main/
    main.mjs             应用启动、窗口与工作区路由
    pi-bridge.mjs        Pi SDK、会话调度和事件广播
    conversation/        会话索引、元数据、流式进度与快照
    desktop/             原生引擎接入与桌面控制
    environment/         环境检测、安装与修复
    live/                实时语音、字幕和本地识别 Worker
    office/              文档工具
    quota/               账户额度查询
    terminal/            终端进程、恢复与加密存储
    video/               视频服务、计费与历史
    ipc/、inject/         IPC 注册与预览帧注入
  shared/                IPC 契约及跨进程共用逻辑
  preload/               contextBridge 受控 API
  renderer/
    js/app.js            界面入口与事件调度
    js/                  composer、conversation、live、media、terminal、video 等功能目录
    css/app.css          按顺序载入功能样式并定义响应式规则
```

渲染层使用原生 HTML/CSS/JavaScript，无需前端框架构建步骤。主进程通过 Pi SDK 管理会话，并经受控 IPC 向界面转发事件。`tsconfig.json` 检查 `src/` 中的自有 JavaScript 和声明文件，排除第三方 vendor。`tsconfig.strict.json` 对共享模块、配置与会话元数据存储、终端加密、输入草稿等另外启用严格模式。两者均检查依赖的声明文件。离线回归（`npm run test:regressions`）按每测试独立沙盒目录并发执行，GitHub Actions 同时运行 Ubuntu 全量回归与 Windows 冒烟检查（`.github/workflows/ci.yml`）。

### Windows 原生模块与打包验证

Windows x64 包使用 node-pty 自带的 Node-API 预编译模块（保留 asarUnpack），关闭 electron-builder 的重复编译，避免 SSH 可选 CPU 检测模块要求本机安装 Visual Studio。升级原生依赖后应重新验证打包产物：

```powershell
npm run dist:dir # 仅在明确需要本地测试包时执行
$env:HALO_PACKAGED_EXE = "dist/win-unpacked/Pi Halo.exe"
node test/e2e/e2e-terminals.mjs
Remove-Item Env:HALO_PACKAGED_EXE
```

## 构建与发布入口

日常修复只修改源码并运行相关检查，不修改正式版本号、不生成安装器、不推送或发布。只有明确要求测试安装包或正式发布时，才进入对应流程。

- 测试包：按请求使用 `npm run dist:dir` 或 `npm run dist:local`，不更改正式版本、不上传。
- 正式发布：先阅读 [Windows 发布流程](RELEASING.md)，使用检查入库的预检和本地发布入口。
- 构建产物位于 `dist/`，正式安装器名称为 `Pi-Halo-Setup-<版本>.exe`。
- 打包包含固定版本 Pi SDK 与生产依赖，原生模块和运行依赖放在 `resources/app.asar.unpacked/node_modules`。
- 安装额外 npm/Git 来源插件仍需相应工具；普通对话不要求全局 Pi。

发布验证失败时，按发布指南判断哪些阶段需要重跑；不要仅因上传或网络失败而重建相同安装器。
