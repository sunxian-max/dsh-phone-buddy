/**
 * postinstall — mirror the runtime files into the location the bundle patch
 * points at.
 *
 * Why not run server.mjs straight out of node_modules? The patch row has to be
 * a plain string expression with no `require`/`path` in scope, so it cannot
 * discover where npm put the package. Mirroring to a fixed DSH path keeps the
 * patch portable and lets the row survive `pnpm` store layout changes.
 *
 * The copy is idempotent and never touches user files: `server.mjs` and
 * `knowledge/` belong to the package, while `knowledge/personas/` may contain
 * files the user wrote. Personas are therefore copied with `force: false`-like
 * semantics — existing persona files are preserved.
 */

import { cpSync, mkdirSync, existsSync, readdirSync, copyFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG = join(HERE, '..')

const DSH_HOME =
  process.env.DSH_HOME && String(process.env.DSH_HOME).trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')

const TARGET = join(DSH_HOME, 'plugins', 'phone-buddy')

function main() {
  // Running from the installed location itself (hand-copied plugin dir): the
  // mirror would be a self-copy, so skip it instead of failing on same-file.
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (norm(PKG) === norm(TARGET)) {
    console.log('[dsh-phone-buddy] already in place, nothing to mirror')
    return
  }

  mkdirSync(TARGET, { recursive: true })

  copyFileSync(join(PKG, 'server.mjs'), join(TARGET, 'server.mjs'))
  console.log('[dsh-phone-buddy] server.mjs ->', TARGET)

  // Shared knowledge: always overwrite, it ships with the package.
  const kbSrc = join(PKG, 'knowledge')
  if (existsSync(kbSrc)) {
    cpSync(kbSrc, join(TARGET, 'knowledge'), { recursive: true })
    console.log('[dsh-phone-buddy] knowledge/ ->', join(TARGET, 'knowledge'))
  }

  // Personas: add missing files only, never clobber what the user wrote.
  const personaSrc = join(kbSrc, 'personas')
  const personaDst = join(TARGET, 'knowledge', 'personas')
  if (existsSync(personaSrc)) {
    mkdirSync(personaDst, { recursive: true })
    let added = 0
    for (const f of readdirSync(personaSrc)) {
      const dst = join(personaDst, f)
      if (!existsSync(dst)) {
        copyFileSync(join(personaSrc, f), dst)
        added += 1
      }
    }
    console.log(`[dsh-phone-buddy] personas: ${added} file(s) added, existing kept`)
  }

  console.log('')
  console.log('[dsh-phone-buddy] done. Restart DSH, then run phone_status to verify.')
  console.log('[dsh-phone-buddy] requires: adb on PATH (or ADB_PATH), ADBKeyboard IME on the device.')
}

main()
