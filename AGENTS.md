# Pi Halo 工作约定

## 日常开发

- 先看 `git status` 和相关入口，保留已有改动。日常只改源码、文档并验证，不升版本、不打包、不提交或推送。
- 主进程模块放 `src/main/`，界面模块放 `src/renderer/js/`，按功能归类。移动文件时检查动态导入、Worker、资源路径、类型声明、测试和打包清单。
- 本机工具放 `.local/`，可重建缓存放 `.cache/`，临时实验放 `tmp/`。保护 `dist/` 的版本产物和 `test/results/` 的发布记录。
- 变更依赖或 Pi 内核时同步锁文件、真实导出、模型行为和测试替身。

## 验证

- 按影响范围实测，入口见 [开发指南](docs/DEVELOPMENT.md)。跨模块改动运行 `npm run check:source` 和 `npm run test:regressions`。桌面引擎另跑 `npm run test:desktop-engine`。
- 离线测试隔离 HOME、认证和 Git。代理测试使用应用保存的代理及直连设置。平台夹具按注入的平台和架构构造，覆盖 x64、arm64 和不支持的架构。仅真实平台集成可按宿主跳过。
- 源码 GUI 测试先清除 `HALO_PACKAGED_EXE`，前台串行。动效需开启动画、显示窗口并备好中文字体和 PowerShell。键盘测试确认焦点和实际回显。
- 恢复功能按需验证重启与迁移，使用 `test:website-storage`、`test:terminal-memory`、`test:terminal-input-history` 或 `test:workspace-memory`。

## 发布

仅在用户明确要求时执行，先读 [Windows 发布流程](docs/RELEASING.md)。测试包不改正式版本、不发布。默认本机 Windows 构建，云端构建须单独明确指定。

1. 检查工作区、远端正式版、已有报告及网络。先实测新功能，再定版本、补更新历史和说明。
2. 运行一次 `npm run release:preflight`，通过后按授权提交并推送 main。用 `npm run release:local` 等待对应提交的 CI、构建并校验安装包，再补测受影响功能。
3. 全部通过才推新标签、上传草稿。核对三件资产后正式发布。匿名清单及旧版更新发现都通过，才清理旧安装包并记录结果。

只用仓库脚本。失败从对应阶段恢复，按输入指纹和哈希复用产物，不跳过检查、不移动标签、不覆盖正式资产。
