# 文档导航

[返回项目首页](../README.md)

首次使用从 [使用指南](USAGE.md) 开始；修改代码查看 [开发指南](DEVELOPMENT.md)。

## 使用与配置

| 文档 | 内容 |
| --- | --- |
| [使用指南](USAGE.md) | 对话、附件、预览、终端、快捷键、账户与数据配置 |
| [Windows 环境配置](ENVIRONMENT-SETUP.md) | 工具检测、缺失环境安装、PATH 修复及诊断 |
| [软件更新说明](app-updates.md) | 自动检测、后台下载、安装确认与更新源 |
| [视频模型](video-providers.md) | 平台配置、连接测试、生成参数及任务恢复 |
| [数字人方案](DIGITAL-HUMAN.md) | 数字人视频与声音样本流程 |
| [起始任务示例](STARTER_PROMPTS.md) | 欢迎页任务示例与来源 |
| [主题图片](THEME-IMAGES.md) | 主题资源、加载方式与维护 |

## 开发与维护

| 文档 | 内容 |
| --- | --- |
| [开发指南](DEVELOPMENT.md) | 源码启动、目录职责、测试与构建入口 |
| [官网维护指南](WEBSITE.md) | 本地预览、功能目录、视频素材与静态检查 |
| [Windows 发布流程](RELEASING.md) | 本地打包、发布门禁、产物复用、上传和恢复 |
| [UI 性能](UI-PERFORMANCE.md) | 渲染和交互性能说明 |
| [安装性能](INSTALLATION-PERFORMANCE.md) | 安装过程与优化记录 |
| [构建资源](../build/README.md) | 构建资源与依赖说明 |
| [SignPath 申请](SIGNPATH-APPLICATION.md) | 签名申请资料与流程 |

## 版本记录

在 [GitHub Releases](https://github.com/13075061852/WebPi/releases) 查看正式版本和安装器。离线可查阅[应用内置的版本记录](../src/renderer/js/release-history-data.mjs)，其中 1.0.8 和 1.0.9 的发布说明还包含当时的验证结果。

早期版本的发布说明可直接查阅以下记录。

- [1.0.22](https://github.com/13075061852/WebPi/releases/tag/v1.0.22) · [1.0.21](https://github.com/13075061852/WebPi/releases/tag/v1.0.21) · [1.0.20](https://github.com/13075061852/WebPi/releases/tag/v1.0.20) · [1.0.18](https://github.com/13075061852/WebPi/releases/tag/v1.0.18)
- [1.0.15](https://github.com/13075061852/WebPi/releases/tag/v1.0.15) · [1.0.9](https://github.com/13075061852/WebPi/releases/tag/v1.0.9) · [1.0.8](https://github.com/13075061852/WebPi/releases/tag/v1.0.8) · [1.0.3](https://github.com/13075061852/WebPi/releases/tag/v1.0.3)

## 历史审查与验证

以下记录对应实施时的代码和环境，不能代表当前版本已重新执行同样检查。当前验证应以本次实际运行结果为准。

| 记录 | 内容 |
| --- | --- |
| [2026-09-14 BUG 排查](reports/BUG-REVIEW-2026-09-14.md) | 修复与回归验证 |
| [全面排查报告](reports/AUDIT-REPORT.md) | 历史审查发现 |
| [排查进度](reports/AUDIT-PROGRESS.md) | 历史处理状态 |
| [Office 验证](reports/OFFICE-VALIDATION.md) | 办公文档验证记录 |
| [优化审查](reports/OPTIMIZATION-REVIEW.md) | 优化项复核 |
| [优化手册](reports/OPTIMIZATIONS.md) | 历史优化说明 |
