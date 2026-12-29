<p align="center"><img src="assets/icon-rounded.png" width="80" alt="Pi Halo 图标"></p>

<h1 align="center">Pi Halo · 星环</h1>

<p align="center">基于 Pi 的 Windows 桌面工作区，在同一个窗口里对话、改代码、看预览、跑终端。</p>

<p align="center">
  <a href="https://github.com/13075061852/WebPi/releases/latest">下载 Windows x64 版</a> ·
  <a href="docs/USAGE.md">使用指南</a> ·
  <a href="docs/DEVELOPMENT.md">开发指南</a> ·
  <a href="docs/README.md">全部文档</a>
</p>

## 开始使用

1. 下载并运行 Windows x64 安装包。安装版内置 Pi 和 Node.js，支持[自动更新](docs/app-updates.md)。
2. 在设置中登录模型账户或填写 API Key。
3. 添加项目文件夹，新建对话，描述要完成的任务。

星环可以用当前用户的权限读写项目文件、执行命令。请确认项目与工具来源可信。模型费用和额度以服务商为准，网页订阅与 API 额度可能分开计算。

## 主要功能

- **项目与对话**　按项目管理会话，切换对话时任务可继续运行，随时查看工具调用、用量和文件改动。
- **预览与终端**　预览本地网页、图片、视频、Markdown、PDF 和 Office 文档，使用多标签终端运行项目。
- **模型与创作**　切换账户和模型，使用内置办公技能、语音、图像、[视频](docs/video-providers.md)和[数字人](docs/DIGITAL-HUMAN.md)工具。

部分工具需要 Git、Python 等依赖，详见[环境配置](docs/ENVIRONMENT-SETUP.md)。

## 从源码运行

准备 Node.js ≥ 22.19.0、npm 和 Git，在仓库根目录执行以下命令。

```sh
npm ci
npm start
```

首次安装会下载 Electron。运行 `npm run check:source` 检查源码，运行 `npm run test:regressions` 执行离线回归。

- [src](src/) 存放 Electron 主进程、预加载桥接、界面与共享逻辑。[native](native/) 提供 Windows 桌面引擎，[assets](assets/) 存放技能和资源。
- [test](test/) 包含自动化验证。[build](build/) 和 [scripts](scripts/) 管理构建与[发布](docs/RELEASING.md)。
- [website](website/) 是独立静态官网，见[维护指南](docs/WEBSITE.md)。

[MIT 许可证](LICENSE)
