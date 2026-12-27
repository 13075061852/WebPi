# 使用指南

[返回项目首页](../README.md) · [全部文档](README.md)

## 开始第一个任务

1. 安装并打开 Pi Halo，在设置中完成所用供应商的登录或 API Key 配置。
2. 添加本地项目文件夹，在该项目下新建对话。
3. 描述任务，或从文件树把文件添加到当前对话；生成的文件可在项目目录和预览区查看。

安装版已包含 Pi 内核和 Electron 的 Node 运行时，普通对话不要求预装全局 Pi 或 Node。任务使用的外部工具按需准备，见 [Windows 环境配置](ENVIRONMENT-SETUP.md)。

在「设置 → 环境配置」中点击「一键配置环境」可补齐 Python、Node.js 和 Git。如果仍有缺项，可点「AI 修复」分析原因。模型仅在需要时接收脱敏的诊断摘要，最终结果以本机复检为准。

## 实时语音

打开「设置 → 实时语音 → 语音方案」。可以直接用预设，也可以分别选择「语音识别」和「语言输出」，共 20 种组合。前者把你说的话转成文字，后者把星环的回复读出来。旧配置保留原来的密钥、音色和响应模式。

| 方案 | 语音识别 | 语言输出 | 所需配置 |
| --- | --- | --- | --- |
| 日常均衡 | Fun-ASR Realtime | CosyVoice V3 Flash | 百炼北京 |
| 智能增强 | Qwen-Audio 3.1 ASR Flash Streaming | Qwen-Audio 3.1 TTS Flash | 百炼北京 |
| 拟人助理 | Qwen-Audio 3.1 ASR Flash Streaming | MiniMax Speech 2.8 Turbo | 百炼北京、MiniMax 中国区 |
| 情感交流 · 3.0 | Fun-ASR Realtime | 豆包语音 3.0 | 百炼北京、火山引擎 |
| 情感交流 · 2.0 | Fun-ASR Realtime | 豆包语音 2.0 | 百炼北京、火山引擎 |
| 经济节能 | SenseVoiceSmall INT8 | CosyVoice V3 Flash | 本地模型、百炼北京 |

也可以在「语音识别」里选择 [Paraformer Realtime V2](https://help.aliyun.com/zh/model-studio/websocket-for-paraformer-real-time-service)。使用本地识别搭配 MiniMax 或豆包时，只需配置对应的输出服务。切换识别或输出服务会结束当前通话，重新点击声波按钮即可按新配置连接。后台项目任务继续执行。

### 语音网络

在「设置 → 实时语音 → 语音方案 → 网络模式」中选择。旧配置默认使用「智能分流」。变更网络模式后需重新连接语音，已在执行的项目任务继续运行。

- **智能分流**优先直连百炼北京、豆包和 MiniMax 中国区。全局代理已开启时，直连握手超时或网络连接失败会通过该代理再尝试一次。鉴权失败、限流和已经开始的播报不会自动重试。
- **强制直连**让云端语音始终绕过星环代理。
- **跟随全局**沿用星环的全局代理或直连设置。

语音识别、语言输出和试听共用此选项。SenseVoice 本地识别、主模型和后台任务的网络设置保持不变。对话模型思考期间，星环会提前准备输出连接，未使用的连接会自动释放。预热不会提交合成文本，也不会唤醒休眠中的语音识别。

### 服务配置

展开「服务配置」，选择服务商即可保存或移除对应的密钥。缺少密钥时，点「语音方案」下的配置按钮可以直接定位到输入框。星环通过系统密钥服务在本机加密保存 API Key。未保存时可以使用相应环境变量。

- [阿里云百炼北京](https://bailian.console.aliyun.com/)填写业务空间 ID 和 API Key，或同时设置 `DASHSCOPE_WORKSPACE_ID` 和 `DASHSCOPE_API_KEY`。按需开通 [Fun-ASR](https://help.aliyun.com/zh/model-studio/fun-asr-realtime-websocket-api)、[CosyVoice](https://help.aliyun.com/zh/model-studio/cosyvoice-websocket-api)、[Qwen 识别](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api)和 [Qwen 语言输出](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-websocket-api)等权限。
- [MiniMax 中国区](https://platform.minimax.cn/user-center/basic-information/interface-key)填写支持[双向流式合成](https://platform.minimax.cn/docs/api-reference/speech-t2a-websocket-bidi)的 API Key，或设置 `MINIMAX_API_KEY`。
- [火山引擎语音控制台](https://console.volcengine.com/speech/new/setting/apikeys?projectName=default)填写新版语音 API Key，或设置 `DOUBAO_API_KEY`。豆包 3.0 和 2.0 共用同一把密钥，分别记住音色。请在密钥所属项目的[开通管理](https://console.volcengine.com/speech/new/setting/activate?projectName=default)确认所选版本已开通。[3.0 接口](https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-websocket?lang=zh)使用 `doubao-seed-tts-3.0`，[2.0 接口](https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-text-to-speech-websocket?lang=zh)使用 `seed-tts-2.0`。
- 选「SenseVoice 本地」后，如尚未安装，点「安装本地模型」。约 240 MB 的模型和词表保存在应用数据目录，加载前校验完整性。缺失或损坏时可重新安装。识别在本机运行，模型问答和语言输出仍使用所选服务。

本地识别使用阿里巴巴 FunAudioLLM / FunASR 团队的 [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)，采用 [sherpa-onnx 的 INT8 版本](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)。使用前请查阅[模型许可](https://github.com/QwenAudio/SenseVoice/blob/main/MODEL_LICENSE.md)。

### 试听与通话

保留当前识别服务时，在「语言输出」选择「豆包语音 3.0」，点「试听」即可。首次选用时，普通话默认用团子，粤语用粤语小洁，英语用 Sarah。通话时可以说「换成云舟」或「换成温柔小雅」。[3.0 音色](https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1?lang=zh)和 2.0 音色分开选择，星环不会在两个版本间自动切换。

想比较音色，可固定语言、语速和音量，只更改「语言输出」并点「试听」。想比较识别效果，可保持输出服务不变，每次切换识别后重新通话，说同一句话，对比字幕、停顿和打断响应。

进入项目对话，点击发送键左侧的声波按钮，允许使用麦克风。通话中可以展开回看字幕、隐藏字幕、静音或继续打字。点击红色电话按钮挂断。

点击通话栏里的音色名或语言可打开选择窗口。手动打开时不会自动播放，点「试听」即可听到对应的声音。

在「设置 → 实时语音」里选语言和音色，点「试听」播放一条示例，再点一次可停止。可选普通话、英语、粤语、日语和韩语，音色随语言筛选。每个输出服务分别记住每种语言的音色，[角色头像](VOICE-AVATARS.md)随音色切换。语速（0.5–2 倍）和音量（0–100%）共用。修改会自动保存，下一次播报生效。音量设为零时保留字幕并停止合成，麦克风仍可用。

通话时说「换个女生的声音」会弹出女声音色列表，角色依次用自己的声音做简短介绍。说「切换语言」会打开语言列表，用每种语言已保存的音色试听。可暂停、单独试听、点击「选用」，或说「就这个」「第二个」或具体名称。编号以当前筛选结果为准。按 Esc 或关闭弹窗保留原设置，90 秒未选会自动关闭。

也可以直接说「换成英语」「换回刚才的语言」「换成龙安灵」「语速调到 1.2 倍」「音量调到百分之四十」。这些设置操作不会排进项目任务。临时翻译或要求用某种语言写文档时，星环会保留通话语言。

试听使用固定短句，按所选输出服务计费。弹窗逐项合成，暂停或插话会停止后续试听，语音选用时由当前模型理解你的选择。设置页的单独试听会暂时关闭通话麦克风，播放结束后恢复。

星环说话时可以直接插话。检测到疑似人声时，星环会短暂压低音量，结合持续人声和识别结果判断是否停播。孤立的临时短词不会打断播报，识别定稿的单字指令仍可使用。插话、静音和挂断都不会自动取消项目任务。要中止执行，请说“停止当前任务”或点击对话的停止按钮。

### 对话模型与响应模式

语音方案只切换「语音识别」和「语言输出」。要试用 DeepSeek V4.1 Flash，可在「设置 → 模型登录 → 管理登录账号」配置 DeepSeek，然后在对话里选择该模型。比较不同语音方案时建议保持对话模型和响应模式一致。

在「设置 → 实时语音」里选择响应模式。默认「智能」结合本轮问题、最近的追问和任务状态调整推理强度。问候、查时间和问进度用最低可用档，简单操作用低档，解释和比较用中档，故障排查、架构分析和复杂权衡用高档。明确说“深入分析”时使用你选的推理强度。自动调整以当前模型支持的档位和你选的强度为限。

星环先在本机判断问题类型，不额外调用模型分类。遇到需要多步推理的模糊问题，当前模型可以在开口或执行操作前申请一次更高强度的回答。这会多用一次模型请求，可能增加等待时间和用量。两次请求共用同一个超时限制，都可以随时打断。

「极速」使用最低推理档，「深度」跟随当前对话的推理强度。三个模式都使用当前选中的模型，保留已关闭的推理设置。普通回答边生成边显示字幕，首句完整后即可开始朗读。

后台项目任务始终使用对话中选择的模型和推理强度。可以先说“检查项目测试”，再问“进度怎么样”，或补充“改成只检查登录模块”。星环会等模型完整返回操作指令并通过校验后再执行。说完马上补充时，前一条语音请求可能已经发给模型，星环会取消它并合并重发，这可能产生额外的模型用量。

日期、星期和时区按本轮刚读取的设备时钟回答。任务运行中可以同时问「这个项目的版本号是多少」「这台电脑有多少内存」。星环可另开最多两项只读查询，使用对话选定的模型和推理强度，结果直接在通话中答复。可以继续聊天，也可以说「取消刚才查内存的那一项」。挂断会取消未完成的查询。

独立查询可按需将设备信息、允许读取的本地项目文本或当前已绑定的服务预览正文发送给选定模型，按模型用量计费。项目查询仅限项目内常见文本，跳过隐藏路径、链接和常见凭据文件。独立查询不能运行命令、修改文件或操作桌面。

启用桌面工具后，可以接着问“刚才打开的 QQ 现在显示哪个页面”。查看指定桌面窗口仍通过当前对话执行，任务忙时排队。星环不会持续录屏。查看时窗口内容或截图可能发送给当前模型。

云端识别服务接收用于转写的音频，SenseVoice 在本机转写。选中的输出服务接收需要朗读的文字。每次说完话，星环把识别结果、最近的语音交流、部分项目对话和任务状态交给当前选中的模型，由它回答或决定如何处理任务。语音问答可以和项目任务同时进行。独立的新任务会排队，补充要求可以交给进行中的任务。切换对话自动挂断，临时字幕随之清空，已提交的项目任务和结果保留在项目对话中。

已显示的临时字幕连续 8 秒未更新也未定稿、当前模型处理失败、等待超过 45 秒或回复前切换了模型时，可以点击「转为草稿」，把识别的文字追加到输入框，核对后手动发送。星环不会自动重发指令。朗读失败时仍可查看回复字幕。

「本地聆听」时麦克风仍在本机检测人声，暂停上传音频。直接开口即可继续对话，无需唤醒词。星环在内存里保留最近 640 毫秒的声音，开口时补上句首，停顿时保留约 1 秒尾音供云端断句。静音和设置页试听会清空本地暂存，已开始的识别只补必要的静音。短暂停顿可复用连接，暂停上传约 5 秒后释放空闲识别连接。重新连接时会暂存语音，网络慢时首段字幕可能稍晚出现。

云端识别时，环境噪声可能触发上传，本地检测不可用时星环会优先保留非静音音频。Fun-ASR 和 Paraformer 按音频时长计费，Qwen-Audio 按 Token 计费，CosyVoice、MiniMax 和豆包按合成字符计费。具体以[百炼计费说明](https://help.aliyun.com/zh/model-studio/model-pricing)和所选服务的账户套餐为准。语音问答和项目执行按所选模型的规则另计。连续 5 分钟没有交谈时星环会自动挂断。

## 项目、对话与预览

- 左侧管理项目、对话和文件，右侧显示消息与任务进度，中间预览区按需展开。
- 在左侧「项目」或「仓库」中，点击文件夹名称、图标或箭头只会展开或收起列表，当前对话和草稿保持不变。点击具体对话即可切换。没有对话时，点击文件夹右侧的「新建对话」。
- 在「仓库」页点「··· → 移除仓库」，核对本地目录后点「移到回收站」。整个文件夹会一起移走，包括未提交的文件和未推送的提交。GitHub 远端仓库不受影响。「项目」页的「移除项目」仍然只移除列表条目。
- 切换项目、服务器或对话时，未发送的文字、光标位置、文件和图片分别留在当前窗口内存里。切回原对话即可继续编辑。关闭或重新加载窗口后草稿会消失。
- 切换对话时后台任务继续执行。按 Esc 优先关闭当前浮层。没有浮层时，Esc 可中止当前任务。删除执行中的对话前需要先停止任务。
- 当前项目的对话超过 8 条时，可在对话菜单按标题搜索，包括尚未展开的历史。默认显示前 40 条，并保留当前和运行中的对话，点击「加载更多对话」可查看更早的记录。
- 用键盘操作时，聚焦对话菜单按钮，按 ↓、Enter 或空格打开。方向键可切换分类和项目，按 → 进入搜索框或对话列表，Home 和 End 跳到列表首尾。聚焦「加载更多对话」后按 Enter，焦点移到新加载的第一条。按 Esc 关闭菜单并回到按钮。
- 首次选择服务器会创建独立的服务器对话，再次选择时恢复该服务器的历史。切回本地项目不会把本地对话绑定到服务器。
- 文件树支持打开预览、添加到当前对话及文件操作。预览通过本地 `halo-preview://` 协议读取项目文件。
- 标题栏可切换明暗外观；主题图片见 [主题图片说明](THEME-IMAGES.md)。

## 操作 Windows 桌面

在对话中说明要操作的窗口和具体任务。画图、记事本和计算器支持直接打开或复用已有窗口。星环直接执行桌面操作，无需逐窗确认。**蓝色边框**标出当前窗口，**AI 操控中**提示条显示这一步要做什么，例如「绘制大象轮廓」「给大象上色」。连续操作和绘画会显示步骤或笔画进度。等待时会提示下一步尚未开始。

提示跟随窗口移动和缩放，不接收鼠标点击。最小化后暂时隐藏，任务结束、点击停止或切换对话时清除。模型未提供具体说明时，提示条显示对应的操作名称。

可以让星环单击、双击、右键、悬停、长按、横向或纵向滚动，也可以移动窗口、调整大小、最大化、最小化或还原。使用鼠标时，蓝色圆圈会提前标出点击位置，按住后变成紫色，移动时有轨迹，松开后短暂显示绿色提示。直接读取或填写控件时仍有窗口边框和操作提示，不显示鼠标轨迹。

同一窗口内位置稳定的操作可以连续执行，每组最多 12 步。比如「把会议主题填成 星环 Demo 2026，地点填 Studio B，人数填 36，点预览后停下」。中英文混输无需手动切换输入法。若要看清每次落点，可以要求放慢鼠标操作。连续操作期间移动鼠标可中断，已执行的步骤会保留。遇到窗口切换或目标变化，星环会停下来重新观察。

试着说「用鼠标把桌面上的‘演示资料’文件夹拖到 Codex 输入框，确认出现附件后停下，不发送」。请让桌面图标与目标区域同时可见。拖拽时会标出起点和落点。按 Esc 或移动鼠标可中断拖拽。**已松开**只表示鼠标动作完成，还需核对接收窗口。文件夹出现在输入框里表示已添加附件，打开项目是另一个操作。

也可以说「在 Windows 画图里用画笔画一架客机，画出弧形机身、舷窗和发动机」。星环支持连续画直线、曲线和椭圆，同一画笔一次最多画 40 笔。绘制期间请保持画布可见，不要改变缩放或工具。中途接管后，已经画出的部分会留在画布上。

目标窗口的控件内容和截图可能发送给当前模型。操作前请收起无关的敏感信息。窗口移动、失焦或点击位置被其他窗口遮住时，旧截图不能再用于点击，需要重新观察窗口。

## 插件技能

### 使用内置技能

在「设置 → 插件技能 → 内置」中按用途、文件格式或技能名称搜索。展开「用法示例」能看到一条可选中复制的完整指令。也可以直接用自然语言描述任务，或在对话框输入 `/排错`、`/字幕` 等关键词，从候选项选择技能再补充要求。选中指令不会自动发送。

| 分组 | 适用任务 |
| --- | --- |
| 文档处理 | Word 报告、Excel 数据与公式核对、PowerPoint 演示文稿、PDF 合并与页面检查。 |
| 图片与视频 | 图片生成或参考图编辑、视频提示词增强、为已有视频制作中文字幕。仅写提示词不会提交视频生成任务。 |
| 开发与验证 | 网页与界面设计、项目排错与回归、网页交互验收。排错时可以明确要求只查原因。检查网页交互时请展开要测试的预览。 |

切换技能后，新建对话使用新设置。要让已打开的会话一起更新，等待运行中的任务结束后点击「立即重载」。重载保留当前对话、草稿和项目。关闭内置技能不会禁用同名的项目技能。

技能开关用于控制模型可见的技能说明及其专用工具。图片生成和视频字幕有各自的工具。四项文档技能共用一个文档工具，全部关闭后才会移除它。关闭视频提示词增强不会关闭视频生成或跳过生成前确认。项目排错和网页验收利用已有工具，启用它们不会新增系统权限。

### 浏览插件市场

在「设置 → 插件技能」中浏览市场，按名称搜索，或切换到「内置」和「已安装」查看本机内容。市场优先加载 Pi 官网。如果官网要求浏览器验证、限流或暂时不可用，应用会使用 npm 公共目录，页码旁显示「npm 目录」。两个目录的收录范围、分类和排序可能不同。

使用 npm 目录时，搜索词会发送给 npm。应用从最多 250 个相关候选中按包名筛选，只展示标有 `pi-package` 的包。找不到目标时可输入更完整的包名。如果两个目录都无法连接，检查网络和代理配置后点击「重新加载」。浏览目录不会自动安装插件。

## 多账户与额度

在「设置 → 模型登录」里，同一个服务商可以保存多个订阅账户或 API Key。订阅登录成功后会自动保存，也可以点击「存为账户」。单击账户可切换身份并同步模型列表，双击可重命名，点两次 × 可删除。登出后已保存的账户仍然保留。

点击供应商的「API Key」后，选择输入框旁的「获取 API Key ↗」。默认浏览器会打开对应站点的密钥页或控制台，部分平台需要先选项目、团队或工作区。MiniMax 套餐用户请点「订阅 Key ↗」。这些链接只使用[预设的官网地址](../src/renderer/js/provider-portals.mjs)，不会附加输入框内容。创建密钥后回到星环粘贴并保存。

登录配置逐个显示已保存账户的额度，对话输入框显示当前模型的额度。悬停可查看重置时间等详情。点击对话额度可查看星环本地记录的用量和预估费用。「官网用量 ↗」使用浏览器当前登录的账户，多账户用户请核对身份。

| 账户 | 可以查看的内容 |
| --- | --- |
| ChatGPT 订阅 | Codex 返回的各时间窗剩余百分比和可用重置次数 |
| Kimi Code | 按套餐显示 5 小时、7 天或月度剩余比例。加量包有完整用量时单独显示，与 Moonshot API 余额分开 |
| GitHub Copilot | 按套餐显示 AI 积分、高级请求、对话或代码补全的个人剩余比例。企业共享、无限制等账户可能没有个人额度，数据可能延迟 |
| Claude 订阅 | 仅在已有对话返回用量时显示 5 小时或 7 天剩余比例。到达重置时间或 15 分钟未更新后隐藏，不额外发送模型请求 |
| Google AI Ultra plan | 仅支持订阅登录。获批应用在有效授权下可查询月度剩余比例、重置时间和服务商返回的分模型用量占比。所有参与试点的应用和模型共享同一账户的月度额度 |
| Gemini API Key | 限额按项目计算。点击「查看项目限额」或用量明细里的 AI Studio 按钮，在浏览器里选择密钥所属项目。星环不会向该链接附加密钥 |
| [DeepSeek](https://api-docs.deepseek.com/api/get-user-balance/)、Moonshot [中国站](https://platform.kimi.com/docs/api/balance)和[国际站](https://platform.kimi.ai/docs/api/balance) | 显示各自接口返回的余额，代金券信息可在详情查看 |
| MiniMax [中国站](https://platform.minimax.cn/docs/m-plan/usage-rules)和[国际站](https://platform.minimax.io/docs/m-plan/usage-rules) | [按量密钥查余额](https://github.com/MiniMax-AI/cli/blob/95de8fee916b1f1ae1d96069b31b9d7be05ed391/src/client/endpoints.ts#L57-L94)。订阅密钥按套餐显示 5 小时和周剩余比例，M4 和 DeepSeek Flash 只显示周额度 |
| StepFun | [账户余额](https://platform.stepfun.com/docs/zh/api-reference/accounts/get)和 [Step Plan](https://platform.stepfun.com/docs/zh/step-plan/usage) 分别计量。登录配置可同时显示两项，对话使用按量接口时显示余额 |
| 小米 MiMo | [可用余额](https://mimo.mi.com/docs/zh-CN/api/asset/balance-get)扣除冻结金额。[个人 Token Plan](https://mimo.mi.com/docs/zh-CN/api/asset/credits-get) 根据中国、新加坡、阿姆斯特丹接入区查询，团队密钥请到官网查看 |
| [智谱、Z.AI](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs) 和 [OpenCode Go](https://opencode.ai/docs/console/go#usage) | 按实际返回的时间窗显示剩余比例 |
| [OpenRouter](https://openrouter.ai/docs/api_reference/limits) | 可读取账户时显示可用余额。只允许查密钥限额时标注为 Key，无限额时不推算余额 |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance) | 团队余额和 Token Pass 分开显示 |
| [Hugging Face](https://huggingface.co/docs/huggingface_hub/en/package_reference/hf_api#huggingface_hub.HfApi.get_credits) | 个人余额，需要令牌具备 Billing 读取权限 |
| [Novita](https://docs.novita.ai/api-reference/basic-get-user-balance)、[AI/ML API](https://docs.aimlapi.com/api-references/service-endpoints/account-balance) | 使用对应官网域名及 `novita`、`novita-ai`、`aimlapi` 或 `ai-ml-api` 自定义供应商标识时显示可用美元额度 |
| OpenAI API | 仅显示接口允许查询的赠金。其他用量可前往[官方用量页](https://platform.openai.com/usage)查看 |
| [NaiveAI](https://platform.naive.ai/usage?lang=zh)、通义 Token Plan [中国站](https://help.aliyun.com/zh/model-studio/token-plan-api-overview)和[国际站](https://docs.qwencloud.com/token-plan/token-plan-permissions-and-usage) | 通过「官网用量 ↗」查看。暂未确认普通模型密钥可以直接读取余额的公开接口 |

暂时无法查询不代表额度用尽。网络故障时可能保留该账户上一次读数，最终以服务商控制台为准。切换账户会更新与 Pi CLI 共用的 `~/.pi/agent/auth.json`。如指定了 `PI_CODING_AGENT_DIR`，使用该目录下的配置。请妥善保管该文件及同目录的 `halo-accounts.json`。

### Google AI Ultra 试点

「订阅」里的 Google AI Ultra plan 适用于具备试点资格的个人订户或付费家庭管理员。请先核对 [Google 支持的应用和账户](https://aistudio.google.com/docs/google-ai-plan-in-other-apps#eligible-coding-agents)。服务商列表中出现登录按钮不代表应用已经获批。点击对话底部的月度额度可查看用量构成，各模型的占比表示其在已用额度中所占的份额。「API Key」里的 Google · Gemini API 独立使用项目限额。

根据 [Pi 的接入说明](https://github.com/earendil-works/pi#forks-and-the-google-ai-ultra-plan-sign-in)，星环需使用 Google 单独批准的桌面应用 OAuth 客户端。维护者获批后，在启动星环的进程中设置 `PI_HALO_GOOGLE_ULTRA_CLIENT_ID` 和 `PI_HALO_GOOGLE_ULTRA_CLIENT_SECRET`，重启后通过星环的「订阅登录」授权。不要把这些值写入官网或代码仓库。未配置、凭据来自其他客户端或账户无权使用时，星环不会自动拿共享登录文件中的其他授权查询月度额度。查询使用 Google 的 alpha 接口，返回字段可能变更。

## 项目终端与快捷键

预览栏右上角的终端按钮可打开或隐藏控制台。每个项目支持最多 8 个独立 CMD 终端，所有项目合计最多 24 个。通过「＋」新建、标签切换、「◫」平铺多个终端。隐藏控制台或切换项目时进程继续运行。标签上的「×」会结束该终端及其子进程，并删除它的本地记录。退出应用会结束进程，再次打开时恢复标签、工作目录和布局，启动新的 CMD，旧命令不会自动执行。

- 终端默认在本机加密保存新命令、输出和终端索引，密钥由当前系统账号保护。系统加密不可用或无法解密时暂停记录，请先恢复系统密钥服务再重启应用。使用同一系统账号的人仍可能在应用内看到回放。
- 如果此前已关闭记录，升级后仍沿用该偏好。所有项目均停止保存新命令和输出，重启时不回放，已有记录保留。
- **旧版日志可能仍为明文**。为避免意外丢失，升级不会自动删除旧日志。关闭对应标签可以删除该终端的记录。
- 每个终端的新输出最多保留 16 MiB，超限时轮换。重启时最多回放最近 4 MiB。命令历史最多保留最近 500 条，合计不超过 256 KiB。升级前的旧记录单独保留，不计入新记录上限。

终端使用 Windows ConPTY，支持方向键编辑、命令历史、Tab 补全和 Ctrl+C 中断。Ctrl+Shift+C 复制选中内容，Ctrl+Shift+V 粘贴；输入 `cls` 清屏。输出采用批量传输和背压控制，回滚历史限制为 5000 行。

运行 `npm run test:terminals` 可验证多终端隔离、分屏、隐藏恢复、大量输出和 Ctrl+C。

| 按键                                             | 作用                                        |
| ---------------------------------------------- | ----------------------------------------- |
| `Enter`                                        | 发送 / 运行中插入引导（steer）                       |
| `Alt+Enter`                                    | 排队追加（follow-up）                           |
| `Shift+Enter`                                  | 换行                                        |
| `Esc`                                          | 中止当前任务 / 关闭弹层                             |
| `/new` `/model` `/thinking` `/compact` `/help` | 内置命令；其余 `/` 命令与 `/skill:name` 由 pi 引擎原生处理 |
| 拖拽 / 粘贴图片                                      | 附加到输入框                                    |

## 办公文档与文件预览

应用启动后自动向每个 AI 会话加载 `halo-word`、`halo-excel`、`halo-powerpoint`、`halo-pdf`。使用自然语言提出文档任务即可；通过 `office_document` 工具执行本地脚本、检查产物或渲染 PDF，无需安装系统 Node/Python 或 Microsoft Office。

- 文档技能：`assets/skills/`；共享流程包含环境、单位、数据核验和视觉检查要求。
- 可运行示例：`assets/office-examples/`；正式任务应复制并改成真实内容。
- 工具支持 `status` / `run` / `inspect` / `render_pdf`。run 在单独进程中执行，有超时和取消，权限等同本地 bash，不是沙箱。
- Word 使用 docx，Excel 使用 ExcelJS，PPT 使用 PptxGenJS，PDF 使用 PDFKit/pdf-lib，PDF 页面渲染使用 Mozilla PDF.js 与 @napi-rs/canvas；依赖随应用打包。
- 中文 PDF 优先使用 Windows 黑体，可用 `HALO_DOCUMENT_FONT` 指定自己的中文 TTF。字体不随项目重分发。
- XLSX 公式并非由 ExcelJS 重算；检查会报告缺失缓存和错误，技能要求独立校验关键数字。有 Office/LibreOffice 时可进一步重算与渲染。Word/PPT 原生版式视觉检查需要已有 Office/LibreOffice；本项目不把结构检查假称为视觉检查。
- 保留第三方包自带许可证。当前 PptxGenJS 的传递 image-size 依赖有未发布修复的解析器公告，文档 worker 已限制到 PNG/JPEG/GIF/SVG/WebP/BMP，禁用 ICNS/JXL/HEIF 等复杂类型；仍应跟踪上游更新。ExcelJS 的 uuid 依赖已覆盖到修复版本 11.1.1。

验证：`node test/verify-office.mjs`、`node test/verify-office-runtime.mjs`；构建后 `node test/e2e/verify-office-packaged.mjs` 验证打包内四种生成与 PDF 渲染。

### 内置文件预览

点击文件树中的 PDF、DOCX、XLSX、PPTX 可直接在中间区域只读预览，不上传文件。PDF 采用连续滚动阅读，支持选择和复制文字；Excel 支持工作表切换，展示缓存公式结果（不计算公式），上限 2000 行 / 100 列；Word 使用 HTML 版式；PPT 使用本地渲染库，无法解析时退回基础 OOXML 文字、图片与布局预览。复杂 Office 图表、动画、母版及特殊排版不保证与 Office 完全一致。旧 DOC、XLS、PPT 需先转换成现代格式，文件大小上限 64 MB。

预览依赖存放在 `src/renderer/vendor/office`，使用 `node scripts/build-office-viewer.mjs` 重建；附带依赖许可证。运行 `node test/e2e/e2e-office-preview.mjs` 会生成四种样例并在 Electron 中验证。

## 图像、视频与数字人

在设置中配置相应模型后，通过对话提出生成任务。各平台的模型、参数、任务恢复及连接测试说明见 [视频模型](video-providers.md)；声音样本与数字人流程见 [数字人方案](DIGITAL-HUMAN.md)。平台订阅与 API 额度可能不同，以对应账户实际权限为准。

## 网络与环境

优先在应用的网络设置中选择直连或代理，并使用连接测试确认。环境变量也可为启动进程提供代理地址；修改 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 或 `NO_PROXY` 后需完全退出并重新启动应用。Windows 的 `setx` 不会修改已运行进程的环境。

外部 Python、Node.js、Git 的检测、安装与 PATH 修复见 [Windows 环境配置](ENVIRONMENT-SETUP.md)。已安装的可用工具不会因配置流程被重复安装。

## 软件更新

安装版启动后立即检查更新，此后每 2 小时检查一次。窗口重新聚焦且距上次检查超过 30 分钟时也会检查。发现新版后会在后台下载，左下角显示进度。下载完成后，弹窗展示更新说明，可选择「立即安装」或「跳过此版本」。关闭弹窗可以稍后从左下角「查看更新」重新打开。开发模式不自动更新，详见 [软件更新说明](app-updates.md)。

## 安全与配置

- **沙箱与 CSP**：渲染层 `sandbox: true` + Content-Security-Policy（仅本地脚本、`halo-preview:` 框架/图片、`data:` 图片），外链只放行 `https://`。
- **命令注入防护**：`pi install/remove/update` 的包源参数经严格白名单校验（无空格/无 shell 元字符），且不再经 `shell: true` 执行。
- **凭据加密**。多账户保管库 `~/.pi/agent/halo-accounts.json` 通过 Electron `safeStorage` 加密凭据。系统加密不可用时拒绝写入新凭据，暂时无法解密时保留原密文。恢复系统密钥服务后再试。首次读取账户列表时会尝试加密旧版明文记录，失败时保留原文件，后续成功保存时再迁移。Pi CLI 共用的当前登录文件 `auth.json` 独立管理，请妥善保护这两个文件。
- **配置恢复**。应用设置或保管库文件无法读取、格式异常时，星环会提示并停止写入对应文件。请先备份原文件，检查文件格式、权限与可用空间，修复后重启。
- **环境变量**：`HALO_AUTOCLAW_APP_ID` / `HALO_AUTOCLAW_APP_KEY` 可覆盖 AutoClaw 控制台签名密钥（也支持在设置里写 `autoclawAppId/autoclawAppKey`）；`halo.toasts=all`（localStorage）可恢复全部操作提示（错误/警告提示默认始终显示）。

本地工具和生成脚本具有当前用户的文件与命令执行权限。预览渲染的隔离不等于任务执行沙箱。
