# Windows 环境自动配置

「设置 → 环境配置」检查 Python 3、Node.js 和 Git。GitHub 和 Cloudflare 需要单独授权，不影响这三项的就绪判定。

## 一键配置环境

1. 重新检测可用命令，跳过已能运行的工具。检测 Python 时关闭启动器的自动下载。应用会将 Windows 持久化 PATH 中新增的目录同步到自身进程，检测不会改写注册表。
2. 工具已安装但目录缺失时，页面显示「待配置 PATH」。点击配置后只向当前用户 PATH 追加已验证的目录。即使无法下载软件，也可以单独修复路径。
3. Python 和 Git 优先使用 WinGet 的当前用户安装。缺少 WinGet、旧版不支持应用代理，或安装源和下载异常时，使用官方备用安装包。Node.js 优先使用官方 ZIP，避免需要管理员权限的 MSI。
4. 每个安装步骤结束后重新检测。最终需要三个工具都可用才能报告完成。重新打开已有终端以获取新 PATH。

| 现象 | 如何处理 |
| --- | --- |
| PATH 冲突 | 同名命令优先命中了异常程序。根据卡片上的两个位置核对路径顺序。星环不会擅自更改优先级或重复安装。手动调整后重新打开应用并检测。 |
| 安装程序结束但工具仍不可用 | 检查详细日志和安装目录，确认安装器已退出，再重新检测。仅有成功退出码不会判定为安装成功。 |
| 取消、超时、校验异常、系统策略限制、安装器忙、空间不足或需重启 | 当前队列停止。根据提示处理原因后，重新点击「一键配置环境」。 |
| 无法下载 | 检查应用的代理或直连模式、网络和可用磁盘空间。点击「复制诊断」可保留检测信息和近期安装日志。 |

检测会检查 PATH、标准安装目录、Store 包专属 Python 目录和星环管理的 Node.js 目录，不遍历任意自定义位置。某些电脑可能需要手动处理权限、系统策略或不可用的 PowerShell。环境就绪仅涵盖所列工具的版本探测，项目依赖、pip、npm 及账号授权需按任务另行确认。

## AI 修复

需要诊断时点击「AI 修复」。一键配置失败不会自动调用模型。

- 先在本机复检。环境已就绪、仅修复路径就能解决，或上次安装遇到必须停止的情况时，均不调用模型。
- 仍需分析时，使用已选的默认模型或上次选择的模型。每次点击至多发起一次诊断请求，模型等待上限为 60 秒。请求包括系统版本、架构、安装器能力、异常工具和相关失败日志摘要。不加载日常对话、项目指令、内置技能或扩展，不创建修复会话文件。
- 模型可以给出建议，或为当前缺失项选择一次内置安装方案。应用验证工具名、目标和来源。模型无法自行指定命令、下载网址或安装路径。PATH 冲突需用户确认路径顺序。
- 「停止修复」会取消待处理的模型请求或下载。已经运行的安装器会等待当前步骤安全结束，之后不再启动新步骤。再次打开设置可以查看当前任务。
- 结果以本地复检为准。部分修复会列出已修复项和剩余项。模型认证、访问权限、额度和超时等问题会单独提示。

「复制诊断」会隐藏常见认证头、代理口令和密钥，保留本地路径用于排错。分享前请检查路径和日志中是否还有个人信息。AI 请求没有 GitHub 或 Cloudflare 账号字段，发送前对安装日志再次脱敏并截取首尾。

## 安装来源与维护

- 官方备用安装适用于 Windows x64 和 ARM64。Python 和 Git 按当前用户安装。Node.js 位于 `%LOCALAPPDATA%\Pi Halo\environment\node-v<version>-win-<arch>`。
- 备用下载使用应用当前配置的全局 fetch，按每一次 HTTPS 跳转核对目标域名。不要改回无法返回手动跳转响应的 Electron 会话 fetch。执行前检查大小和固定 SHA-256，失败即清理临时文件。
- 安装包 URL 和 SHA-256 一起维护于 `src/main/environment/environment-fallback.mjs`，更新时与官方清单或发布校验文件核对。

参考 [WinGet 安装参数](https://learn.microsoft.com/windows/package-manager/winget/install)、[WinGet 错误码](https://github.com/microsoft/winget-cli/blob/master/src/AppInstallerSharedLib/Public/AppInstallerErrors.h)、[Python 当前用户安装参数](https://docs.python.org/3.14/using/windows.html#installing-without-ui)和 [Git 官方静默安装](https://gitforwindows.org/silent-or-unattended-installation)。

## 源码回归

在项目根目录串行运行下列命令。

```powershell
Remove-Item Env:HALO_PACKAGED_EXE -ErrorAction SilentlyContinue
Remove-Item Env:HALO_TEST_EXECUTABLE -ErrorAction SilentlyContinue
node test/verify-environment-detection.mjs
node test/verify-environment-manager.mjs
node test/verify-environment-fallback.mjs
node test/verify-environment-repair.mjs
node test/e2e/e2e-environment-download.mjs
node test/e2e/e2e-environment-compatibility.mjs
node test/e2e/e2e-environment-settings.mjs
```

这些测试通过模拟安装器、内存注册表、隔离的 Pi 认证目录、本地代理和测试模型响应验证流程。Windows 实机首次安装、重启及真实组织策略仍需在可回滚的单独环境中验证。
