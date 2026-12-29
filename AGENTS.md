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

仅在用户明确要求时按 [Windows 发布流程](docs/RELEASING.md) 执行。测试包不改正式版本、不发布。默认本机构建，云端须单独指定。

复用已完成的功能验收，仅补测打包特有风险。依次执行 `release:preflight`、获准提交并推送 main、`release:local`。当前提交显示 `READY` 后才推新标签，草稿三项资产通过校验后才公开。确认公开清单和旧版更新发现后再清理旧包。
