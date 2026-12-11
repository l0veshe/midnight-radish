# 午夜蘑菇 (midnight-radish)

一个面向 Windows 的 Google Antigravity 多账号切换与额度监控工具（v2.0.0 Electron 35 暗色桌面端 + PowerShell CLI），直接读写 Windows 凭据管理器中的 `gemini:antigravity` 凭据，免去反复手动重新登录。

---

## 核心特性

- **系统托盘常驻暗色桌面端（Electron 35）**：无边框暗色控制台，支持单实例锁、关闭隐藏到托盘、托盘菜单快速切号。
- **无感并发额度拨测**：无需切换当前账号或重启客户端，后台并发拨测所有已保存账号的 Gemini 与 Claude / GPT 双池额度（5 小时限额 + 周限额）、订阅套餐（`Pro` / `Ultra` / `Free`）与刷新倒计时；Access Token 过期时自动使用 `refresh_token` 续期并持久化回 `.token`。
- **一键切换与最高额度推荐**：自动汇总账号池最高剩余额度账号，支持点击「一键切最高额度」或单卡片「一键切换」；切换或登出前彻底清理 `Antigravity.exe` 及 `language_server_windows*` 进程，写入凭据后带代理参数重启客户端。
- **Windows 凭据管理器原生读写**：兼容 `go-keyring-base64:` 与原始 UTF-8 JSON 格式，写入时自动剥离 UTF-8 BOM。
- **内置 HTTP 代理与认证隧道**：支持界面开关与配置 HTTP 代理（含用户名/密码认证 HTTP CONNECT 隧道），界面仅展示脱敏标签。

---

## 目录结构

| 模块 / 文件 | 说明 |
| :--- | :--- |
| `electron-app/` | 主力 Windows 桌面端（Electron 35）：`main.js`、`preload.js`、`accounts.js`、`prober.js`、`wincred.js`、`renderer/` |
| `AntigravitySwitcher.bat` / `install.bat` | Windows 一键安装与静默启动脚本 |
| `switcher_windows.ps1` | Windows PowerShell 命令行模式（`-List` / `-Usage` / `-Save` / `-Switch` / `-Logout`） |
| `switcher_core.py` / `menubar-app/` / `editor-extension/` | 上游保留的跨平台与扩展源码 |

---

## 快速开始

### 1. 安装与启动桌面端

首次在干净环境运行请先执行 `install.bat`（自动安装 `electron-app` 依赖并在桌面创建 `AntigravitySwitcher.bat`）。

之后直接双击 `AntigravitySwitcher.bat` 启动 **午夜蘑菇** 桌面控制台：

1. 在 Antigravity 中登录首个账号后，点击底部 **保存当前账号**。
2. 点击 **+ 添加新账号 (登出重登)** 登出并登录下一个账号，再保存进账号池。
3. 随时点击 **立即全部拨测**、**一键切最高额度** 或卡片上的 **一键切换**。
4. 点击底部 **配置代理** 可自定义代理地址与可选的用户名/密码认证。

### 2. PowerShell 命令行模式

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -List
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Usage
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Save
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Switch <account_email>
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Logout
```

---

## 数据存储与安全说明

- 已保存账号列表（`manifest.json`）、`.token` 文件、界面设置（`gui_settings.json`）及额度缓存（`quota_cache.json`）均保存在 `%USERPROFILE%\.gemini\accounts\` 目录下，**与代码仓库隔离**。
- 凭据与 Token 仅在本地读写，仅在查询邮箱与配额时请求 Google 官方接口。

---

## 致谢与协议

- 上游项目：[m4tinbeigi-official/antigravity-account-switcher](https://github.com/m4tinbeigi-official/antigravity-account-switcher)
- 开源协议：遵循 [MIT License](./LICENSE)
