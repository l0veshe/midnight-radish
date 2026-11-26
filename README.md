# 午夜蘑菇 (midnight-radish)

一个面向 Windows 的 Google Antigravity 轻量账号切换与配额查看工具（PowerShell + WinForms GUI / CLI），直接读写 Windows 凭据管理器中的登录凭据，免去反复手动重新登录。

---

## 本版本特性与修复

基于 [m4tinbeigi-official/antigravity-account-switcher](https://github.com/m4tinbeigi-official/antigravity-account-switcher) 的 Windows 版本适配改进：

- **凭据目标名适配**：修正 Windows 凭据管理器 Target 为 `gemini:antigravity`。
- **双格式兼容与无 BOM 写入**：同时支持原始 UTF-8 JSON 与 `go-keyring-base64:` 两种凭据格式；读写过程剥离 BOM，避免切换后编码损坏导致反复要求重新登录。
- **空清单边界修复**：修复初次使用尚未生成 `manifest.json` 时 `-List` 报错的问题。
- **本地代理支持**：通过 `AntigravitySwitcher.bat` 注入 `HTTP_PROXY` / `HTTPS_PROXY`，在查询邮箱/配额以及重启 Antigravity 时自动携带 `--proxy-server` 与 `--proxy-bypass-list`。

---

## 快速开始

### 1. 代理配置（按需修改）

默认 `AntigravitySwitcher.bat` 中配置了本地代理 `http://127.0.0.1:7890`。如果你的代理端口不同或不需要代理，请编辑 `AntigravitySwitcher.bat`：

```bat
set "HTTP_PROXY=http://127.0.0.1:7890"
set "HTTPS_PROXY=http://127.0.0.1:7890"
```

### 2. 图形界面使用（推荐）

双击运行 `AntigravitySwitcher.bat`：

1. **Save Current Account**：保存当前已登录的账号凭据。
2. **+ Add New Account (Logout and Sign In)**：清空当前凭据并重启 Antigravity，登录新账号后再次保存。
3. **Switch to Selected**：选中目标账号一键切换并重启客户端。
4. **[*] View Usage and Limits**：在控制台查看当前账号的 Gemini / Claude 配额使用情况。

### 3. 命令行使用

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -List
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Usage
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Save
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Switch <account_email>
powershell -NoProfile -ExecutionPolicy Bypass -File .\switcher_windows.ps1 -Logout
```

---

## 数据存储与安全说明

- 已保存的账号列表与 `.token` 文件保存在 `%USERPROFILE%\.gemini\accounts\` 目录下（**不在项目仓库内**，请注意本地文件权限，勿将 `.token` 文件提交或分享给他人）。
- 所有凭据仅在本地读写，仅在查询邮箱与配额时请求 Google 官方接口。

---

## 致谢与协议

- 上游项目：[m4tinbeigi-official/antigravity-account-switcher](https://github.com/m4tinbeigi-official/antigravity-account-switcher)
- 开源协议：遵循 [MIT License](./LICENSE)
