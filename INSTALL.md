# 安装指南

三种场景，按需选：

---

## 场景 A：本机已经装好了，只差生效

我今天已经把插件放在了 `~/.dsh/plugins/phone-buddy/`，也在
`~/.dsh/profiles/desktop/cordis.patch.yml` 里加了挂载行。

**唯一没做的一步：重启 DSH。**

重启后可以在工具列表里看到 `mcp__phone__*` 共 14 个工具，用 `phone_status` 验证。

---

## 场景 B：拷到另一台机器

### 1. 拷贝整个目录

```
phone-buddy/
├── server.mjs
├── README.md
├── INSTALL.md
├── install.ps1
└── knowledge/
```

放到目标机器的：

```
%USERPROFILE%\.dsh\plugins\phone-buddy\
```

（Linux/macOS 是 `~/.dsh/plugins/phone-buddy/`）

### 2. 跑安装脚本

```powershell
cd "$env:USERPROFILE\.dsh\plugins\phone-buddy"
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

脚本会自动：
- 找 adb（PATH 里、rea-bundle 内置、`%LOCALAPPDATA%\Android\Sdk\platform-tools`）
- 找 node（DSH 运行时、rea-bundle 内置、PATH）
- 检查设备连接
- 幂等写入 `cordis.patch.yml`（重复运行不会重复插行）
- 打印还需要手动做哪几步

### 3. 装 ADBKeyboard（必做，做不到就没有中文输入）

```bash
adb install ADBKeyboard.apk
adb shell ime enable com.android.adbkeyboard/.AdbIME
```

**注意**：`ime set` 不要提前设死，插件在 `phone_type` 时会按需切换并保留原输入法 id。

### 4. 重启 DSH

---

## 场景 C：做成可分发的 npm 包

如果要多机分发或上架插件市场，按 DSH 的插件规范打包：

```
dsh-plugin-phone-buddy/
├── package.json      # 必须声明 main/exports，否则 dsh-market 判定"无入口"会回滚
├── index.mjs         # cordis 插件入口，导出 name 和 apply()
├── cordis.patch.yml  # 注册 mcp-client 行
├── server.mjs
└── knowledge/
```

`package.json` 关键字段：

```json
{
  "name": "dsh-plugin-phone-buddy",
  "version": "1.0.0",
  "type": "module",
  "main": "./index.mjs",
  "exports": { ".": "./index.mjs" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

`cordis.patch.yml`：

```yaml
- insert:
    - id: mcp-phone
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: phone
        transport: stdio
        command: !!js process.execPath
        args:
          - !!js "(process.env.DSH_HOME || (process.env.USERPROFILE || '') + '/.dsh') + '/plugins/phone-buddy/server.mjs'"
        env:
          ELECTRON_RUN_AS_NODE: '1'
        failOnStartupError: false
```

**踩过的坑**（写在 rea 插件的注释里，引用一下）：

- `command` 用 `process.execPath` 而不是写死路径，这样不依赖 PATH
- YAML 单引号标量里的反斜杠会被 JavaScript 吃掉（`'\bin'` 变成退格符），**路径一律用正斜杠**
- 包必须声明 `main`/`exports`，否则 dsh-market 的 `hasLoadableEntry` 检查会判成"无入口"并回滚
- `!!js` 表达式里没有 `path`/`require`，只能字符串拼接

---

## 依赖清单

| 依赖 | 必需 | 说明 |
|---|---|---|
| Node.js | ✅ | DSH 自带，或任何 18+ |
| adb | ✅ | platform-tools；rea-bundle 里自带一份 |
| ADBKeyboard.apk | ✅ | 中文输入的唯一通道，`input text` 不支持中文 |
| 设备/模拟器 | ✅ | 真机开 USB 调试，模拟器先 `adb connect` |
| root | ❌ | 本插件不需要；截图/点击/输入都是普通 shell 权限 |

---

## 卸载

1. 删掉 `cordis.patch.yml` 里的 `mcp-phone` 行（或整段注释掉）
2. 重启 DSH
3. 删掉 `~/.dsh/plugins/phone-buddy/`

手机上如果不想留 ADBKeyboard：

```bash
adb shell ime set <你原来的输入法>
adb uninstall com.android.adbkeyboard
```

---

## 验证清单

装完按顺序跑一遍：

```
phone_status          # 看到 activeSerial 和 deviceKind 就通了
phone_devices         # 多设备时确认选对了
phone_shot            # 拿到截图路径和分辨率
phone_type {text:"测试"}   # 找个输入框试中文
banter_quick          # 话术库通了
banter_personas       # 看到人设列表
```

六条都过，插件就完全可用。
