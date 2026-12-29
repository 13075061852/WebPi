# Windows 发布流程

仅在明确授权后发布。默认本机 Windows x64 构建。已验收的功能不重测，静态检查和全量回归交给 CI。

1. **定版本**　查看 `git status` 和 GitHub 最新正式版。运行 `npm version <新版本> --no-git-tag-version`，补齐 [历史版本](../src/renderer/js/release-history-data.mjs)，写好本次说明。
2. **推送**　运行 `npm run release:preflight` 核对版本、锁文件和历史记录。通过后只提交本次改动，推送到 `main`。
3. **打包**　运行 `npm run release:local`。本机打包与当前提交的 CI 并行。脚本校验安装包、运行依赖和内置 Pi 启动，显示 `READY` 后才能给该提交推送新标签 `v<新版本>`。
4. **发布**　草稿中的 EXE、blockmap、latest.yml 校验通过后公开。匿名比对 latest.yml 哈希，确认上一版能发现更新后，只清理本地 `dist/` 顶层的旧安装包和对应 blockmap。结果记入 `test/results/release-publication.json`。

## 上传与更新检查

通过 [Invoke-GitHub.ps1](../scripts/Invoke-GitHub.ps1) 调用，设置 `RELEASE_TAG` 为新标签、`GITHUB_REPOSITORY` 为 `13075061852/WebPi`。

- 上传草稿用 `-ScriptPath scripts/upload-release.ps1`。
- 公开用 `-GhArguments` 传入 `release edit <标签> --repo 13075061852/WebPi --notes-file <说明文件> --draft=false --latest` 的参数数组。
- 旧版检查用 `node scripts/verify-public-update.mjs --installer dist/Pi-Halo-Setup-<旧版>.exe --from <旧版> --to <新版>`。需要代理时加 `--proxy <本机代理地址>`。

## 按需处理

- **专项检查**　有打包特有风险时，给 `npm run release:local --` 追加 `--office`、`--proxy`（代理与直连）或 `--motion`。安装向导有改动才实测向导。全套检查用 `--full`，仅预览用 `--plan`。
- **失败恢复**　打包阶段重跑原命令，自动复用匹配的预检和产物。上传或更新检查失败只重试该步。保留旧包，不移动标签、不覆盖正式资产。
