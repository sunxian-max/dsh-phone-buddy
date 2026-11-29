import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.cwd()
const pkg = JSON.parse(readdirSync(ROOT).includes('package.json') ? (await import('node:fs')).readFileSync(join(ROOT, 'package.json'), 'utf8') : '{}')
const patterns = pkg.files || []

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const full = join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else out.push(relative(ROOT, full).split('\\').join('/'))
  }
  return out
}

function globToRe(pat) {
  const esc = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')
  return new RegExp('^' + esc + '$')
}

const all = walk(ROOT)
const included = all.filter((f) =>
  patterns.some((p) => (p.endsWith('/') ? f.startsWith(p) : globToRe(p).test(f))),
)

console.log('=== 将进入 npm 包 ===')
for (const f of included.sort()) console.log('  ' + f)

const excludedPersonas = all.filter((f) => f.startsWith('knowledge/personas/') && !f.endsWith('TEMPLATE.md'))
console.log('\n=== 被排除的真实人设卡 ===')
if (excludedPersonas.length) excludedPersonas.forEach((f) => console.log('  ' + f))
else console.log('  (none found)')

console.log('\n=== 检查:真实人设卡是否泄漏进包 ===')
const leak = included.filter((f) => f.startsWith('knowledge/personas/') && !f.endsWith('TEMPLATE.md'))
console.log(leak.length ? '  ❌ 泄漏: ' + leak.join(', ') : '  ✅ 没有泄漏')
