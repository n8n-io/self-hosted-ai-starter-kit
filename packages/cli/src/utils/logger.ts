import { styleText } from 'node:util'
import { cancel, intro, log, outro } from '@clack/prompts'

export const LOG_LEVELS = ['silent', 'error', 'warn', 'info', 'debug'] as const

export type LogLevel = typeof LOG_LEVELS[number]

export const DEFAULT_LOG_LEVEL: LogLevel = 'info'

let currentLevel: LogLevel = DEFAULT_LOG_LEVEL

/** The symbol of a hint line; the Tiltfile marks the hints of the verify report the same way (see ../../../../SPEC.md) */
export const HINT_SYMBOL = '💡'

export function parseLogLevel(value: unknown): LogLevel | undefined {
  return LOG_LEVELS.find(level => level === value)
}

export function setLogLevel(level: LogLevel): void {
  currentLevel = level
}

export function getLogLevel(): LogLevel {
  return currentLevel
}

/** The symbol clack puts in front of a warning, repeated on the summary line that follows the closed guide */
export const WARNING_SYMBOL = '▲'

/** The warnings logged since the last reset: only the ones the log level let through, the others were never shown */
let warningCount = 0

export function getWarningCount(): number {
  return warningCount
}

/** A new command starts counting from zero (see run in ../index.ts) */
export function resetWarningCount(): void {
  warningCount = 0
}

function enabled(level: Exclude<LogLevel, 'silent'>): boolean {
  return LOG_LEVELS.indexOf(level) <= LOG_LEVELS.indexOf(currentLevel)
}

/**
 * Process-wide, level-gated wrapper around the clack log output. Interactive
 * prompts are not part of it: they are input, not output, and are never
 * silenced.
 */
export const logger = {
  intro(title: string): void {
    if (enabled('info'))
      intro(title)
  },
  outro(message: string): void {
    if (enabled('info'))
      outro(message)
  },
  /** Lines after the outro, written as they are: the guide is closed there, so no bar and no symbol in front of them */
  banner(lines: string[]): void {
    if (enabled('info'))
      log.message(lines, { withGuide: false, spacing: 0 })
  },
  success(message: string): void {
    if (enabled('info'))
      log.success(message)
  },
  info(message: string): void {
    if (enabled('info'))
      log.info(message)
  },
  step(message: string): void {
    if (enabled('info'))
      log.step(message)
  },
  warn(message: string): void {
    if (enabled('warn')) {
      warningCount++
      log.warn(message)
    }
  },
  /**
   * The last line of a command that logged a warning: how many there were, in yellow, so one that scrolled away
   * above the summary is not missed. Written like a banner, since the guide is closed by then, and silent
   * wherever the warnings were (below the warn level, or a command that logged none).
   */
  warningSummary(): void {
    if (warningCount > 0 && enabled('warn'))
      log.message(styleText('yellow', `${WARNING_SYMBOL}  ${warningCount} warning${warningCount === 1 ? '' : 's'}`), { withGuide: false, spacing: 0 })
  },
  cancel(message: string): void {
    if (enabled('warn'))
      cancel(message)
  },
  error(message: string): void {
    if (enabled('error'))
      log.error(message)
  },
  /** A fix for a reported error: logged at the error level so a `--log-level error` run still names it, marked 💡 instead of the red error square */
  hint(message: string): void {
    if (enabled('error'))
      log.message(message, { symbol: HINT_SYMBOL })
  },
  debug(message: string): void {
    if (enabled('debug'))
      log.message(message, { symbol: '○' })
  },
}
