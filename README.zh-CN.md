# dsh-phone-buddy

[English](README.md) | **简体中文**

给 DeepSeek Harness 用的 **安卓设备控制 + 话术知识库**，共 **14 个 MCP 工具**。

真机或模拟器都能控制：截图、点击、滑动、长按、按键、中文注入，以及「打字 → 发送 → 截图校验」一步到位。旁边挂一个检索层，读四份 markdown 知识文件（人格卡、战法总库、原理教材、公式推演表）。

## 为什么需要它

两个坑，都是踩出来的：

1. **`adb shell input text` 打不了中文**——任何非 ASCII 输入直接抛 `NullPointerException: Attempt to get length of null array`。唯一可靠通道是 ADBKeyboard 广播 + base64，插件把它包好了。
2. **聊天平台会静默改写内容**——被拦的消息变成一排星号，而撤回窗口往往只有 2 分钟。所以发送工具返回的是截图加一句提醒，因为服务端没有 OCR，判断只能由调用方做。

## 工具

### 设备（10 个）

| 工具 | 用途 |
|---|---|
| `phone_status` | 活动设备、类型（真机/模拟器）、前台窗口、输入法、分辨率 |
| `phone_devices` | 列出全部 adb 设备并标注类型 |
| `phone_use` | 切换活动设备 |
| `phone_shot` | 截图到本地，返回路径、序列号、真实分辨率 |
| `phone_tap` | 点击坐标 |
| `phone_swipe` | 两点滑动 |
| `phone_long_press` | 长按（唤出消息菜单） |
| `phone_key` | 按键（4=返回 3=Home 26=电源 82=解锁） |
| `phone_type` | 向焦点输入框注入文本（任意 Unicode） |
| `phone_send` | 点输入框 → 注入 → 点发送 → 截图，一步完成 |

### 知识库（4 个）

| 工具 | 用途 |
|---|---|
| `banter_quick` | 速查：能过的句式、会挂的句式、五条公式、撤回流程、铁律 |
| `banter_personas` | 列出全部人格卡 |
| `banter_search` | 按关键词检索 |
| `banter_read` | 读某一份库或某一张人格卡 |

## 依赖

| 依赖 | 必需 | 说明 |
|---|---|---|
| Node.js | ✅ | DSH 自带 |
| adb | ✅ | platform-tools |
| ADBKeyboard 输入法 | ✅ | 中文输入的唯一通道 |
| 设备或模拟器 | ✅ | 开 USB 调试，或 `adb connect` |
| root | ❌ | 截图/点击/输入都只需普通 shell 权限 |

## 真机 vs 模拟器

不填 `DEVICE_SERIAL` 就自动选第一台在线设备，两种都能用。

| | 真机 | 模拟器 |
|---|---|---|
| 序列号 | USB 序列号 | `emulator-5554` 或 `127.0.0.1:7555` |
| 连接 | 插 USB + 手机上点授权 | 先 `adb connect <ip:port>` |
| 常见端口 | — | 雷电 5555 / MuMu 7555 / 夜神 62001 / 逍遥 21503 |
| 识别 | `emulator: false` | `emulator: true` |

`phone_shot` 会返回真实分辨率并给出换算提示，因为多数看图界面的预览是缩放的。

## 安装

```bash
npm i -g dsh-phone-buddy
# 或在 DSH profile 内
dsh plugin add dsh-phone-buddy
```

`postinstall` 会把 `server.mjs` 和 `knowledge/` 镜像到 `<DSH_HOME>/plugins/phone-buddy/`，并且**保留你已经写过的人格卡文件**。装完重启 DSH。

然后每台设备启用一次输入法：

```bash
adb install ADBKeyboard.apk
adb shell ime enable com.android.adbkeyboard/.AdbIME
```

## 配置

| 变量 | 默认 | 含义 |
|---|---|---|
| `ADB_PATH` | `adb` | adb 可执行文件绝对路径 |
| `DEVICE_SERIAL` | 空 | 锁定设备；空=自动选第一台在线 |
| `ADB_KB_IME` | `com.android.adbkeyboard/.AdbIME` | ADBKeyboard 的 IME id |
| `PHONE_SHOT_DIR` | `<tmp>/phone-buddy` | 截图输出目录 |
| `PERSONA_NAME` | 第一份非模板 | 默认人格卡 |

## 人格卡

`knowledge/personas/` 下每个 `.md` 是一份人设，**文件名就是标识**。`TEMPLATE.md` 是填空模板。换账号只需加一张卡——代码里没有任何地方假定某个游戏昵称。

## 已知限制

- **没有 OCR**：`phone_send` 返回截图路径，判断由调用方完成
- **坐标必须现量**：不同分辨率、不同界面都要重新量
- **输入法会被切换**：`phone_type` 需要时启用 ADBKeyboard，不会自动切回
- **单设备假设**：每次调用针对一台设备，虽然支持切换

## 许可

MIT
