/**
 * Package entry — makes this package loadable as a Cordis plugin.
 *
 * The real work is not here: `cordis.patch.yml` inserts one
 * `@deepseek-ai/dsh-mcp-client` row that launches `server.mjs`, which is where
 * the fourteen MCP tools live. This file exists because a package that declares
 * no entry is judged as "has no loadable entry" by the market's update check and
 * gets rolled back.
 *
 * `apply()` is deliberately inert. Everything this plugin does happens in the
 * MCP child process, so there is nothing to mount on the host and nothing to
 * dispose. Registering anything here (a second MCP row, a web route) would
 * duplicate what the bundle patch already does.
 */

/** Cordis plugin name. Matches the package name, which is what the loader expects. */
export const name = 'dsh-phone-buddy'

/** No host-side effects: the MCP row is the whole plugin. */
export function apply() {
  return undefined
}
