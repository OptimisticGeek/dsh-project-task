/**
 * Keep stderr machine-readable on Node versions where `node:sqlite` still
 * prints `ExperimentalWarning: SQLite is an experimental feature...`.
 *
 * ptask's `--json` contract reserves stderr for the single error document.
 * Node writes warnings straight to stderr, which breaks consumers parsing that
 * document. Filter only that one known warning; all other warnings pass
 * through unchanged. Set PTASK_SHOW_SQLITE_WARNING=1 to restore it for
 * debugging.
 */
const originalEmitWarning = process.emitWarning

if (!process.env.PTASK_SHOW_SQLITE_WARNING) {
  process.emitWarning = function emitWarning(warning, ...args) {
    const text = typeof warning === 'string' ? warning : warning && warning.message ? warning.message : ''
    const second = typeof warning === 'string' ? args[0] : warning && warning.name
    const type = typeof second === 'string' ? second : second && second.type
    if (type === 'ExperimentalWarning' && /SQLite is an experimental feature/i.test(text)) return
    return originalEmitWarning.call(this, warning, ...args)
  }
}