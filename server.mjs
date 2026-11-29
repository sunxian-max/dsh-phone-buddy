#!/usr/bin/env node
/**
 * dsh-plugin-phone-buddy — 移动端（Android）游戏助手 MCP server
 *
 * 把「截图 / 点击 / 滑动 / 中文输入 / 发送并校验」这五件事做成 MCP 工具，
 * 供 DSH 以 mcp__phone__* 调用。
 *
 * 设计约束（来自实战踩坑）：
 *  1. 中文输入走 ADBKeyboard 广播（adb shell input text 不支持中文，会 NPE）。
 *  2. 发送后必须立刻截图校验：游戏会把违规内容替换成星号，2 分钟内可撤回。
 *  3. 所有 adb 调用带超时，避免卡死宿主的 tool 调用。
 *  4. 零依赖：只用 node 内置模块，不需要 npm install。
 *
 * 环境变量：
 *   ADB_PATH        adb 可执行文件绝对路径（默认走 PATH）
 *   DEVICE_SERIAL   设备序列号（多设备时必填）
 *   ADB_KB_IME      ADBKeyboard 的 IME id（默认 com.android.adbkeyboard/.AdbIME）
 *   PHONE_SHOT_DIR  截图保存目录（默认 <tmp>/phone-buddy）
 */

import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'

const HERE = dirname(fileURLToPath(import.meta.url))
const KB_DIR = join(HERE, 'knowledge')

const ADB = process.env.ADB_PATH || 'adb'
const SERIAL_ENV = process.env.DEVICE_SERIAL || ''
const ADB_KB = process.env.ADB_KB_IME || 'com.android.adbkeyboard/.AdbIME'
const SHOT_DIR = process.env.PHONE_SHOT_DIR || join(tmpdir(), 'phone-buddy')
const PERSONA_ENV = process.env.PERSONA_NAME || ''

mkdirSync(SHOT_DIR, { recursive: true })

/* 当前活动设备。为空时在第一次调用自动挑一台 online 的，
   这样真机（USB 序列号）和模拟器（emulator-5554 / 127.0.0.1:7555）都免配置。 */
let activeSerial = SERIAL_ENV

function looksLikeEmulator(serial) {
  if (!serial) return false
  return /^emulator-/i.test(serial) || /:\d{2,5}$/.test(serial) || /^127\.0\.0\.1[:/]/.test(serial)
}

/* ------------------------------------------------------------------ */
/* adb 执行                                                            */
/* ------------------------------------------------------------------ */

/** 不带 -s 的裸 adb，用于枚举设备 */
function rawAdb(args, { timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ADB, args, { windowsHide: true })
    const out = []
    const err = []
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try { child.kill() } catch {}
      reject(new Error(`adb timeout: ${args.join(' ')}`))
    }, timeout)
    child.stdout.on('data', (c) => out.push(c))
    child.stderr.on('data', (c) => err.push(c))
    child.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); reject(e) } })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

/** 枚举设备，识别模拟器 / 真机 / 未授权 */
async function listDevices() {
  const { stdout } = await rawAdb(['devices', '-l'])
  const rows = stdout.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean)
  return rows.map((line) => {
    const parts = line.split(/\s+/)
    const serial = parts[0]
    const state = parts[1]
    const info = parts.slice(2).join(' ')
    const model = (info.match(/model:(\S+)/) || [])[1] || ''
    const product = (info.match(/product:(\S+)/) || [])[1] || ''
    const emulator = looksLikeEmulator(serial) || /sdk|emulator|vbox|x86/i.test(product + model)
    return { serial, state, emulator, model, product, info }
  })
}

async function ensureSerial() {
  if (activeSerial) return activeSerial
  const devs = await listDevices()
  const online = devs.find((d) => d.state === 'device')
  if (!online) {
    throw new Error(
      '没有可用设备。真机请插 USB 并授权；模拟器请先 `adb connect <ip:port>`（雷电 127.0.0.1:5555 / MuMu 127.0.0.1:7555 / 夜神 127.0.0.1:62001）',
    )
  }
  activeSerial = online.serial
  return activeSerial
}

function adb(args, { timeout = 20000, binary = false } = {}) {
  return new Promise(async (resolve, reject) => {
    let serial
    try { serial = await ensureSerial() } catch (e) { reject(e); return }

    const full = ['-s', serial, ...args]
    const child = spawn(ADB, full, { windowsHide: true })
    const out = []
    const err = []
    let done = false

    const timer = setTimeout(() => {
      if (done) return
      done = true
      try { child.kill() } catch {}
      reject(new Error(`adb timeout: ${args.join(' ')}`))
    }, timeout)

    child.stdout.on('data', (c) => out.push(c))
    child.stderr.on('data', (c) => err.push(c))
    child.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      const so = Buffer.concat(out)
      const se = Buffer.concat(err)
      if (code !== 0) {
        const msg = se.toString('utf8').trim() || `adb exit ${code}`
        reject(new Error(msg))
        return
      }
      resolve(binary ? so : so.toString('utf8'))
    })
  })
}

const sh = (cmd, opts) => adb(['shell', cmd], opts)

/* ------------------------------------------------------------------ */
/* 基础动作                                                            */
/* ------------------------------------------------------------------ */

/** 从 PNG 头读尺寸：IHDR 的 width/height 在字节 16..23 */
function pngSize(buf) {
  if (!buf || buf.length < 24) return null
  if (buf.readUInt32BE(0) !== 0x89504e47) return null
  try {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  } catch {
    return null
  }
}

async function shot(tag = 'shot') {
  const remote = `/sdcard/_${tag}.png`
  await sh(`screencap -p ${remote}`, { timeout: 30000 })
  const local = join(SHOT_DIR, `${tag}-${Date.now()}.png`)
  await adb(['pull', remote, local], { timeout: 30000 })
  let size = null
  try { size = pngSize(readFileSync(local)) } catch {}
  return {
    path: local,
    serial: activeSerial,
    emulator: looksLikeEmulator(activeSerial),
    ...(size || {}),
    hint: size
      ? `坐标要按 ${size.width}x${size.height} 实际分辨率量。看图界面的预览通常被缩放过，换算比例 = ${size.width} / 预览宽。`
      : '未能读取尺寸，坐标请以实际分辨率为准。',
  }
}

const tap = (x, y) => sh(`input tap ${Math.round(x)} ${Math.round(y)}`)
const swipe = (x1, y1, x2, y2, ms = 300) =>
  sh(`input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(ms)}`)
const key = (code) => sh(`input keyevent ${code}`)
const longPress = (x, y, ms = 800) =>
  sh(`input swipe ${Math.round(x)} ${Math.round(y)} ${Math.round(x)} ${Math.round(y)} ${Math.round(ms)}`)

/* ------------------------------------------------------------------ */
/* 中文输入（ADBKeyboard 广播）                                        */
/* ------------------------------------------------------------------ */

async function typeText(text) {
  const b64 = Buffer.from(text, 'utf8').toString('base64')
  await sh(`am broadcast -a ADB_INPUT_B64 --es msg ${b64}`)
  return { ok: true, length: text.length }
}

async function ensureIme() {
  const cur = await sh('settings get secure default_input_method')
  if (!cur.includes('adbkeyboard')) {
    await sh(`ime set ${ADB_KB}`)
    return { switched: true, from: cur.trim() }
  }
  return { switched: false, current: cur.trim() }
}

/* ------------------------------------------------------------------ */
/* 发送 + 星号校验                                                     */
/* ------------------------------------------------------------------ */

/**
 * 输入文本并点击发送，随后截图。
 * 返回截图路径，调用方需要自己看图判断是否被替换成星号。
 * 为什么不在服务端判断：星号是渲染结果，需要视觉确认；服务端无 OCR。
 */
async function sendAndVerify({ text, sendX, sendY, tapX, tapY }) {
  if (tapX != null && tapY != null) {
    await tap(tapX, tapY)
    await new Promise((r) => setTimeout(r, 900))
  }
  const typed = await typeText(text)
  await new Promise((r) => setTimeout(r, 900))
  if (sendX != null && sendY != null) {
    await tap(sendX, sendY)
    await new Promise((r) => setTimeout(r, 2000))
  }
  const shotInfo = await shot('after-send')
  return {
    typed,
    shot: shotInfo,
    reminder: '立刻看图：若显示为连续星号，必须在 2 分钟内单击该气泡 → 点「撤回」',
  }
}

/* ------------------------------------------------------------------ */
/* 话术知识库（knowledge/ 下的四份 markdown）                          */
/* ------------------------------------------------------------------ */

const KB_FILES = {
  playbook: 'yinyang_playbook.md',   // 战法总库：原理/技法/金句/禁用/实战记录
  deep: 'yinyang_deep_study.md',     // 原理层：反语分类、鲁迅方法论、诡辩术、造公式
  drill: 'formula_drill.md',         // 公式推演表：真实台词 → 生成
  memes: 'memes_lexicon.md',         // 网络梗与黑话：可用/慎用/禁用 + 改写
  runbook: 'MODEL_AGNOSTIC_RUNBOOK.md', // 模型无关执行手册：决策树 + 生成器 + 自检
  roster: 'CONTACT_ROSTER.md',       // 人物档案：谁是谁、哪边的、怎么打
  mechanics: 'GAME_MECHANICS.md',    // 玩法/时间观/表情系统：坐标与清单
}
const PERSONA_DIR = join(KB_DIR, 'personas')

/** 列出 knowledge/personas/*.md。文件名即人设标识。 */
function listPersonas() {
  try {
    return readdirSync(PERSONA_DIR)
      .filter((f) => f.toLowerCase().endsWith('.md'))
      .map((f) => {
        const name = f.replace(/\.md$/i, '')
        return { name, template: name.toUpperCase() === 'TEMPLATE' }
      })
  } catch {
    return []
  }
}

/** 解析要读哪一份人设：显式指定 > 环境变量 > 第一份非模板 */
function resolvePersonaName(want) {
  const usable = listPersonas().filter((p) => !p.template)
  if (!usable.length) {
    throw new Error('knowledge/personas 下没有可用人设。复制 TEMPLATE.md 改成 <你的名字>.md')
  }
  const pick = (n) => usable.find((p) => p.name.toLowerCase() === String(n).toLowerCase())
  if (want) {
    const hit = pick(want)
    if (!hit) throw new Error(`没找到人设「${want}」。可用：${usable.map((p) => p.name).join(', ')}`)
    return hit.name
  }
  if (PERSONA_ENV) {
    const hit = pick(PERSONA_ENV)
    if (hit) return hit.name
  }
  return usable[0].name
}

function readPersona(want, maxChars) {
  const name = resolvePersonaName(want)
  const text = readFileSync(join(PERSONA_DIR, `${name}.md`), 'utf8')
  return { persona: name, chars: text.length, truncated: text.length > maxChars, text: text.slice(0, maxChars) }
}

function splitSections(text) {
  const sections = []
  let cur = { title: '(前言)', body: [] }
  for (const line of text.split(/\r?\n/)) {
    if (/^##?\s+/.test(line)) {
      if (cur.body.length || cur.title !== '(前言)') sections.push(cur)
      cur = { title: line.replace(/^#+\s*/, '').trim(), body: [] }
    } else {
      cur.body.push(line)
    }
  }
  if (cur.body.length || cur.title !== '(前言)') sections.push(cur)
  return sections
}

function banterSearch({ query = '', file = '', limit = 6 } = {}) {
  const keys = file && KB_FILES[file] ? [file] : Object.keys(KB_FILES)
  const q = String(query).trim()
  const hits = []
  for (const key of keys) {
    let text
    try { text = readFileSync(join(KB_DIR, KB_FILES[key]), 'utf8') } catch { continue }
    for (const sec of splitSections(text)) {
      const body = sec.body.join('\n').trim()
      if (!body) continue
      if (q && !sec.title.includes(q) && !body.includes(q)) continue
      hits.push({ file: key, title: sec.title, body: body.slice(0, 1200) })
    }
  }
  return { query: q, matched: hits.length, sections: hits.slice(0, Math.max(1, Math.min(20, limit))) }
}

function banterRead({ file, persona, maxChars = 8000 } = {}) {
  if (file === 'persona') return readPersona(persona, maxChars)
  const name = KB_FILES[file]
  if (!name) {
    throw new Error(`unknown file: ${file}; expected one of persona, ${Object.keys(KB_FILES).join(', ')}`)
  }
  const text = readFileSync(join(KB_DIR, name), 'utf8')
  return { file, chars: text.length, truncated: text.length > maxChars, text: text.slice(0, maxChars) }
}

/** 短速查：过滤规则 + 五条公式 + 撤回流程。每次发言前看这个就够。 */
function banterQuick() {
  return {
    过滤会过的: ['纯提问', '陈述+提问', '短句', '认错式', '只用事实陈述'],
    过滤会挂的: ['祈使句开头(你先…)', '数字点算(你回了X条)', '复述对方贬词', '直接评价智力/眼力', '冒犯词'],
    五条公式: {
      命名式: '你一直在做的事，这不叫A，叫B',
      偷换式: '你说的那个词，在你这儿是另一个意思',
      归谬式: '按你说的推到底，那就荒谬了',
      降维式: '你不是一个人，你是一种现象',
      二选一: '你是A，还是B',
    },
    撤回: '见星号 → 单击气泡 → 点「撤回」；硬性 2 分钟，超时只提示"仅可撤回2分钟内的消息"',
    铁律: ['不编造，只命名', '只问不判', '只说事不说人', '单句≤25字', '不解释自己'],
  }
}

async function status() {
  const devs = await listDevices()
  const online = devs.filter((d) => d.state === 'device')
  const active = activeSerial || (online[0] && online[0].serial) || ''
  if (!activeSerial && active) activeSerial = active

  let focus = ''
  let ime = ''
  let resolution = ''
  if (active) {
    try {
      const dump = await sh('dumpsys window | grep -E "mCurrentFocus|mFocusedApp"', { timeout: 15000 })
      focus = dump.replace(/\s+/g, ' ').trim()
    } catch { /* 部分机型无权限 */ }
    try { ime = (await sh('settings get secure default_input_method')).trim() } catch {}
    try { resolution = (await sh('wm size')).replace(/\s+/g, ' ').trim() } catch {}
  }

  return {
    activeSerial: active,
    deviceKind: active ? (looksLikeEmulator(active) ? 'emulator' : 'physical') : 'none',
    devices: devs,
    onlineCount: online.length,
    focus,
    ime,
    imeIsAdbKeyboard: /adbkeyboard/i.test(ime),
    resolution,
    shotDir: SHOT_DIR,
  }
}

/* ------------------------------------------------------------------ */
/* MCP 协议（零依赖手写，newline-delimited JSON-RPC）                  */
/* ------------------------------------------------------------------ */

const TOOLS = [
  {
    name: 'phone_status',
    description: '查看 adb 设备、当前前台窗口、默认输入法、截图目录。任何操作前先调用它确认设备在线。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'phone_devices',
    description:
      '列出所有 adb 设备并识别是模拟器还是真机。多设备时用返回的 serial 传给 phone_use 切换。模拟器需先 adb connect。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'phone_use',
    description: '切换当前活动设备。传 serial（真机序列号或模拟器如 127.0.0.1:7555）。传空字符串则自动选第一台在线设备。',
    inputSchema: {
      type: 'object',
      properties: { serial: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_shot',
    description: '截取设备当前屏幕到本地 PNG，返回绝对路径。用于读屏、确认界面、校验发送结果。',
    inputSchema: {
      type: 'object',
      properties: { tag: { type: 'string', description: '文件名标签，便于区分' } },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_tap',
    description: '在指定坐标点击一次。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_swipe',
    description: '两点之间滑动，用于滚动列表、翻页。',
    inputSchema: {
      type: 'object',
      properties: {
        x1: { type: 'number' }, y1: { type: 'number' },
        x2: { type: 'number' }, y2: { type: 'number' },
        ms: { type: 'number', description: '滑动时长毫秒，默认 300' },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_long_press',
    description: '在坐标处长按，用于唤出消息菜单（撤回、复制等）。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' }, y: { type: 'number' },
        ms: { type: 'number', description: '按压时长，默认 800' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_key',
    description: '发送按键事件。常用：4=返回 3=Home 26=电源 82=解锁。',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'number' } },
      required: ['code'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_type',
    description: '向当前获得焦点的输入框注入中文文本（走 ADBKeyboard 广播，支持任意 Unicode）。需先点击输入框取得焦点。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_send',
    description:
      '一步完成：可选点击输入框 → 注入中文 → 可选点击发送 → 截图。返回截图路径，调用方必须立刻看图确认是否出现星号（游戏敏感词过滤会整条替换成 ***，且只有 2 分钟撤回窗口）。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        tapX: { type: 'number', description: '输入框坐标 X（可选）' },
        tapY: { type: 'number', description: '输入框坐标 Y（可选）' },
        sendX: { type: 'number', description: '发送按钮坐标 X（可选）' },
        sendY: { type: 'number', description: '发送按钮坐标 Y（可选）' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'banter_quick',
    description:
      '阴阳话术速查：哪些句式能过审核、哪些会被过滤、五条造公式、撤回流程、五条铁律。每次发言前看一眼，只需要这一个工具就够日常用。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'banter_personas',
    description: '列出 knowledge/personas 下所有可用人设。文件名就是人设标识，TEMPLATE 是模板。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'banter_search',
    description:
      '在话术知识库里按关键词检索。可以查场景（如"机器""战力""追着咬"）、技法（如"命名式""偷换"）、立场（如"打盟"）。返回匹配的章节内容。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词' },
        file: {
          type: 'string',
          enum: ['playbook', 'deep', 'drill', 'persona'],
          description: '限定某个库：playbook=战法总库 deep=原理 drill=推演表 persona=人格卡',
        },
        limit: { type: 'number', description: '最多返回几节，默认 6' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'banter_read',
    description:
      '完整读取某一份话术库。persona=人格卡（身份/立场/发言规范），playbook=战法总库，deep=原理教材，drill=公式推演表。',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', enum: ['playbook', 'deep', 'drill', 'persona'] },
        maxChars: { type: 'number', description: '最多返回多少字符，默认 8000' },
      },
      required: ['file'],
      additionalProperties: false,
    },
  },
]

async function callTool(name, args = {}) {
  switch (name) {
    case 'phone_status': return await status()
    case 'phone_devices': return { devices: await listDevices(), activeSerial }
    case 'phone_use': {
      const want = String(args.serial ?? '').trim()
      if (!want) { activeSerial = ''; const s = await ensureSerial(); return { switchedTo: s, auto: true } }
      const devs = await listDevices()
      const hit = devs.find((d) => d.serial === want)
      if (!hit) throw new Error(`没有这个设备：${want}。可用：${devs.map((d) => d.serial).join(', ') || '无'}`)
      if (hit.state !== 'device') throw new Error(`设备 ${want} 状态是 ${hit.state}，不可用（未授权/离线）`)
      activeSerial = want
      return { switchedTo: want, emulator: hit.emulator, model: hit.model }
    }
    case 'banter_personas': return { personas: listPersonas(), defaultPersona: (() => { try { return resolvePersonaName('') } catch { return null } })() }
    case 'phone_shot':   return await shot(args.tag || 'shot')
    case 'phone_tap':    await tap(args.x, args.y); return { ok: true }
    case 'phone_swipe':  await swipe(args.x1, args.y1, args.x2, args.y2, args.ms ?? 300); return { ok: true }
    case 'phone_long_press': await longPress(args.x, args.y, args.ms ?? 800); return { ok: true }
    case 'phone_key':    await key(args.code); return { ok: true }
    case 'phone_type':   { const ime = await ensureIme(); return { ...(await typeText(args.text)), ...ime } }
    case 'phone_send':   return await sendAndVerify(args)
    case 'banter_quick': return banterQuick()
    case 'banter_search': return banterSearch(args)
    case 'banter_read':  return banterRead(args)
    default: throw new Error(`unknown tool: ${name}`)
  }
}

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}

function replyError(id, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: String(message) } }) + '\n')
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

/* 挂起计数：stdin 关闭时若还有请求在跑，必须等它跑完再退出，
   否则 ipc 调用（截图、adb）会被硬切断，宿主拿不到结果。 */
let pending = 0
let stdinEnded = false

function maybeExit() {
  if (stdinEnded && pending === 0) process.exit(0)
}

rl.on('line', async (line) => {
  const s = line.trim()
  if (!s) return
  let msg
  try { msg = JSON.parse(s) } catch { return }

  const { id, method, params } = msg
  pending += 1

  try {
    if (method === 'initialize') {
      reply(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'phone-buddy', version: '1.0.0' },
      })
      return
    }
    if (method === 'tools/list') {
      reply(id, { tools: TOOLS })
      return
    }
    if (method === 'tools/call') {
      const out = await callTool(params?.name, params?.arguments || {})
      reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] })
      return
    }
    if (method === 'notifications/initialized' || method === 'initialized') return
    if (id != null) replyError(id, `unsupported method: ${method}`)
  } catch (e) {
    if (id != null) replyError(id, e && e.message ? e.message : e)
  } finally {
    pending -= 1
    maybeExit()
  }
})

process.stdin.on('end', () => {
  stdinEnded = true
  maybeExit()
})
