# Pi Halo 星环官网

官网源码位于 [website](../website/)。HTML、样式、脚本和图片均使用相对路径。无需构建，也不依赖桌面客户端、模型账户或 API 密钥。

## 预览

双击 [website/index.html](../website/index.html) 即可预览。也可以在仓库根目录运行以下命令，打开 [本机预览](http://127.0.0.1:4286/)。

```powershell
python -m http.server 4286 --bind 127.0.0.1 --directory website
```

部署到静态托管时，使用 `website/` 作为站点根目录，入口为 `index.html`。只需要这一目录里的文件。当前页面没有绑定域名。

## 目录结构

站内路径均以 `website/` 为起点。首页内容与资源入口集中在 [index.html](../website/index.html)，其余代码和素材按用途归档。

| 目录 | 维护内容 |
| --- | --- |
| [shared/](../website/shared/) | 全站布局与导航、下载、通用界面和媒体函数、页面动效 |
| [features/demo/](../website/features/demo/) | 首屏任务、项目对话、文件预览与模型品牌入口 |
| [features/workspace/](../website/features/workspace/) | SSH、Git 仓库、本地项目与任务演示。[pulse.html](../website/features/workspace/pulse.html) 内嵌样式和脚本，保证双击首页时沙箱内也能显示看板 |
| [features/models/](../website/features/models/) | 第三方订阅、API Key、账户切换与额度示例 |
| [features/tour/](../website/features/tour/) | 软件操作实录播放器、章节与字幕提示 |
| [features/studio/](../website/features/studio/) | 文生视频和图生视频演示、自动生成的视频模型目录 |
| [assets/](../website/assets/) | `images/` 放站点图片，`brands/` 放品牌图标和许可，`tour/` 放操作实录，`samples/` 放生成样片。封面与视频同名同目录 |

新增功能时，把专用脚本和样式放在同一个功能目录，跨功能复用的代码放在 `shared/`。为支持双击预览，首页使用按顺序执行的 `defer` 脚本。先载入公共函数，再载入使用它们的功能脚本。HTML 里的链接相对当前页面解析，CSS 中的 `url()` 相对样式文件解析。

在仓库根目录运行 `node test/verify-website.mjs`，可检查本地资源路径及大小写、页内锚点、脚本语法和视频模型数据是否同步。

## 下载链接

- HTTPS 环境会请求 [GitHub 最新正式版接口](https://api.github.com/repos/13075061852/WebPi/releases/latest)。只接受正式标签 `vX.Y.Z`、符合仓库命名规则的已上传 EXE，以及该仓库下完全匹配的下载地址。请求不携带凭据。
- 直接打开本地文件、HTTP 预览、接口超时或返回异常时，页面使用 HTML 中已核对的 [v1.0.50 安装包](https://github.com/13075061852/WebPi/releases/tag/v1.0.50)。发版后可一起更新 `data-version`、`data-download` 和 `#size`，文件大小按字节数除以 1,048,576 后四舍五入。若安装包命名或架构发生变化，还需同步修改 `shared/site.js` 中的 `refreshRelease` 和页面文案。

## 画面与交互

- `website/assets/images/pi-halo.png` 来自应用的 `assets/icon-rounded.png`。
- 顶部导航在整页固定显示。滚动后收窄并标出当前章节。`shared/site.css` 中的 `--header` 和 `--pinned` 分别控制两种高度，页内跳转使用 `scroll-padding-top` 避开顶栏。
- `shared/motion.js` 在画布尺寸变化时绘制倾斜星环与微粒。`shared/motion.css` 控制星环明暗、窗口过渡、示例切换和中转动效。离开视口、切换到后台或打开实录时暂停星环动画。
- [功能演示](../website/index.html#demo) 以网页开发、多助手协作、办公文档、桌面操作、实时语音、图像与视频六个场景展示需求和结果。示例不会读取电脑、使用麦克风或调用模型。场景按钮和侧栏对话的 `aria-controls` 分别指向同一组面板。手机省略项目栏，改为上下排列预览和对话。模型品牌链接跳转到对应服务商，视频入口切换到图生模式。
- 办公和对账演示参考 [客户端示例](../src/renderer/js/starter-prompts.mjs)。选址示例用每年 360 个营业日和每单 14 元的贡献毛利计算首年结余，扣除 12 个月固定成本和一次性开店投入。图表与 [快速上手](../website/index.html#start) 的示例指令应一起维护。
- 网页动效默认开启，系统启用「减少动态效果」时使用静态展示。视频播放控件独立工作。
- 开发运维演示使用虚构的 Pulse 项目。服务器对话、服务版本、SSH 命令结果、Git 状态和 AI 建议均为预设内容。勾选项、模拟推送、传输反馈和对话草稿只在内存里保存，刷新即可恢复。示例不访问 GitHub 仓库、SSH 主机或模型。
- [模型接入](../website/index.html#models) 展示客户端的订阅登录、API Key 接入和同一服务商内的账户切换。每个服务的个人、工作账户选择只在当前页面有效。官网不收集密钥，也不发起登录或查询。可选服务在 `index.html` 中列出，`features/models/models.js` 配置示例数据，`features/models/models.css` 负责品牌选中样式、连线动效与两份账户的额度对比。更新时对照当前 Pi 依赖的登录方式、`src/main/pi-bridge.mjs` 和 `src/main/quota/quota-providers.mjs`。ChatGPT 订阅在 OpenAI Codex 下展示时间窗，OpenAI 的 API Key 示例只展示赠金，两者分开。
- [品牌图标](../website/assets/brands/) 取自 [Lobe Icons](https://github.com/lobehub/lobe-icons) 的 `@lobehub/icons-static-svg@1.107.0`，随站点保留 [MIT 许可](../website/assets/brands/LICENSE.txt)。ChatGPT 和 OpenAI 共用同一标识，以底色和接入方式区分。
- `features/workspace/workspace.js` 管理服务器与项目切换，`features/workspace/git.js` 管理仓库示例。服务预览使用本地 `features/workspace/pulse.html`，加 `?metrics` 显示分区域曲线和节点明细，加 `?metrics&raw` 让总览的 P95 读数使用秒。窗口底部的操作提示根据当前服务器、端口和工作区切换。实录对应端口预览、仓库操作、本地预览三个场景。
- [用 AI 管理代码和服务器](../website/index.html#workflows) 在页内演示三类任务。`features/workspace/workflows.css` 负责样式。简版文件列表和完整仓库界面共享 `pulse-web` 的选中状态，简版的「恢复示例文件」只恢复此仓库。提交说明根据所选示例改动在本地拼接。版本对比、文件中转与上方服务器演示共用数据和动画，上方完整版本表不受「只看差异」过滤。
- [视频生成](../website/index.html#video) 使用原创的 [星环掠影](../website/assets/samples/orbit.mp4) 和 [极光之湖](../website/assets/samples/aurora.mp4) 演示文生视频和图生视频。两段影片均为本地程序渲染的 8 秒无声 H.264，WebP 封面取自各自的第一帧。首屏短片共用极光样片。仅在播放、拖动进度或完成模拟任务时加载对应 MP4。官网用播放速度模拟选定的时长，用画面裁切模拟比例，素材本身不随平台或分辨率改变。测试连接、排队、生成和下载均为本地演示，无需提交密钥。
- `features/studio/studio.js` 和 `features/studio/studio.css` 负责视频示例。平台、模型和参数来自 `src/main/video/video-providers.mjs`，示例价由 `src/main/video/video-pricing.mjs` 按仓库的历史测试报价 `test/fixtures/apimart-video-pricing.json` 换算。参数取与两段样片匹配的子集，图生仅演示横版首帧。客户端能力变动时在仓库根目录运行 `node scripts/sync-website-video.mjs` 更新静态目录 `website/features/studio/catalog.generated.js`，加 `--check` 只检查一致性。同步核对页面中的平台数与常见问题。
- 约 42 秒的 [操作实录](../website/assets/tour/desktop.mp4) 来自隔离运行的星环源码界面。使用测试仓库状态、回环服务、模拟 SSH 连接与示例对话，展示真实的端口切换、工具详情展开、差异预览、文件选择和本地预览操作。没有调用在线模型，也没有向远端推送。视频含局部放大、光标提示、中文字幕和合成配乐。窄屏竖向播放使用同一组画面单独剪辑的 [手机版](../website/assets/tour/mobile.mp4)。
- 更换录屏时清理真实路径、账户、凭据和私人数据。一起更新 `assets/tour/desktop.webp` 和 `assets/tour/mobile.webp` 封面、`index.html` 内的时长和章节、`features/tour/player.js` 里的 `cues` 时间点与文字。使用支持 MP4 和 HTTP Range 的静态托管可直接拖动进度。上述 Python 本地预览会在首次播放时把当前版本的视频（横屏约 12.4 MiB，竖屏约 10 MiB）读入浏览器，保证章节跳转。
- 首屏和上手区仅在点击复制按钮时写入剪贴板，受限时显示已选中的完整指令供手动复制。

## 验收要点

1. 在 1366×768、360×800、短横屏和 200% 缩放下检查主导航、下载、展示区和十五条问答。切换 3000 与 9090，核对 86 ms 和 0.086 s，再切换东京和香港对话。
2. 检查三个仓库状态和红绿差异。点击待提交文件名应同时切换勾选。只模拟推送实现和测试，确认 README 与本地配置仍在，随后模拟同步文档并恢复示例。
3. 在两条项目对话分别写草稿，切换并核对预览宽度。分别从首屏与各场景进入录屏，测试章节、倍速、静音、拖动、全屏、关闭、重开和重播。
4. 在六个导航锚点间跳转并返回页首，检查标题和首个操作是否可见。确认顶栏无动效开关，曾在旧页面暂停后刷新也能自动播放。对照普通模式与系统减少动态效果模式，核对星轨、节点脉冲、曲线、代码差异和文件中转动画。检查「观看演示」按钮和弹层的播放控制。
5. 分别从首屏、导航、快速上手和问答进入模型接入。依次试用五个订阅和三个 API Key 示例，检查品牌图标与账户面板一致。切换两个示例账户并返回，确认各自的选择保留。核对 Codex 和 Claude 的 5 小时及 7 天剩余、Kimi Code 的三个可选周期、Copilot 的 AI 积分、DeepSeek 和 MiniMax 的余额、OpenAI 的赠金。Claude 仅随对话响应更新。Google 在官网只展示 Google AI Ultra plan 订阅，核对个人账户、月度剩余和试点资格链接，切到其他服务后应隐藏该链接。不要将 Google AI Studio 的项目限额用于 Ultra 订阅。刷新后恢复默认值。正式发布前对照 [Google 试点资格](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) 和客户端各项额度能力，更新对应提示与问答。
6. 从首页「图像与视频」里的「试试图生视频」或导航「视频创作」进入。展开接入步骤并切换平台，核对说明、模拟连接状态和模型参数。APIMart 的 MiniMax-H3 在 768P、6 秒下应预估 3.4272 积分。切到 Google Veo 的 4K 应只能选 8 秒。验证图生首帧、文生横竖比例、停止演示、确认生成、播放、重播、拖动进度、全屏与加载失败重试。打开软件操作实录时样片应暂停。
7. 在「用 AI 管理代码和服务器」区勾选文件、清空选择、选择本地配置，核对提交说明和提醒。打开仓库改动，在完整演示模拟推送后回到本区，验证已推送行、恢复示例和仓库间的状态隔离。勾选「只看差异」仅显示前端行，进入「查看执行命令」应展开两台服务器的版本信息。文件中转应能重播，参数链接应展示来源和新目标路径。
8. 用鼠标和方向键切换首屏任务，确认侧栏、预览、对话与复制内容一致。展开徒步路线，切换手机预览，检查测试文件、对账重播、语音字幕与极光样片暂停。切换订单假设后，首选应从写字楼变为社区店，地铁口为负 0.896 万元，条形在零线左侧。检查首次加载无视频流量，切换场景时短片暂停。

## 图片制作记录

[Ridge 徒步示例](../website/assets/images/ridge.webp) 使用内置 imagegen 生成，转换为 WebP，只用作预览窗口里的网页背景。生成提示词如下。

```text
Use case: photorealistic-natural. Create a wide 16:10 photograph only for a premium alpine trekking publication. A monumental dramatic snow-streaked jagged alpine massif with one very recognizable angular triangular rocky summit just to the right of center, bathed in a brilliant peach-gold alpenglow, cold cobalt-blue shadowed snow gullies. A small single hiker in a vivid orange shell on a dark rocky foreground ridge at bottom right, looking at the mountain, very small scale. Atmospheric layers of blue mountain ridges, wisps of mist and dark terrain at lower left, rich deep indigo blue sky fading to soft dusky apricot with streaks of glowing clouds. Peak at 65 percent width, upper third; left third of image moody and softer for white text overlay added separately. Immersive, authentic high-altitude expedition landscape photography, detailed textures, bold contrast, elegant film color grading. Full bleed. No typography, lettering, logo, interface, borders or watermarks.
```

[页尾下载区背景](../website/assets/images/horizon.webp) 使用内置 imagegen 生成，随后转为 WebP。以下是原始提示词。

```text
Use case: stylized-concept. A wide 2.25:1 cinematic wallpaper for the dark Pi Halo desktop app website. Only the seamless background plate. Absolutely no text, graphics, logos or UI. A vast near-black midnight sky in deep space with delicate sparse pinpricks of white and blue starlight. A single colossal elegant arc of a planet's luminous atmosphere crowns the lower half of the frame, like a radiant halo. Zoomed in so far that you ONLY see this enormous thin curved planetary horizon spanning all the way edge to edge. Its crest at x=50%, y=56% of the image height, edges descending gracefully to touch both sides at y=83%. The space ABOVE the arc is negative space, very dark navy to near black in the upper half, plenty of empty space in the middle. Crystalline intense electric blue-white atmospheric edge, broad diffuse rich ultramarine light scattered above the curved edge into the dark sky, on the right transitions into deep periwinkle violet. On the left shoulder of this arc at x=17%, a small brilliant backlit point of white-blue sunrise with a soft horizontal optical flare. Very subtle wispy cobalt cosmic dust and stars toward the outer edges. Below the thin rim is almost black shadow with very subtle midnight blue wispy cloud texture seen from orbit. High-end, photoreal, pristine, refined, dramatic and minimal. No obvious continents, no cities, no satellites, no moons, no spacecraft, no other planets, no floating shapes, no text, no illustrations or graphical UI. Extra wide landscape.
```
