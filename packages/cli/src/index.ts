#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from '@bomb.sh/args'
import { config } from './commands/config'
import { machine } from './commands/machine'
import { models } from './commands/models'
import { n8n } from './commands/n8n'
import { reset } from './commands/reset'
import { secrets } from './commands/secrets'
import { setup } from './commands/setup'
import { tilt } from './commands/tilt'
import { verify } from './commands/verify'
import { isCommand, renderHelp, subcommandNames } from './help'
import { DEFAULT_LOG_LEVEL, logger, LOG_LEVELS, parseLogLevel, resetWarningCount, setLogLevel } from './utils/logger'

function getVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'))
  return pkg.version
}

/**
 * The command, its sub-command and value as given: the parser coerces positionals (123 to a number,
 * "" dropped, everything after -- dropped), so they are read from argv, skipping the flags and the
 * value of --log-level
 */
export function positionals(argv: string[]): string[] {
  const result: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--log-level')
      i++
    else if (!token.startsWith('-'))
      result.push(token)
  }
  return result
}

/** The commands that take positional arguments: config its key and value, the others a sub-command and a value */
function takesPositionals(command: string): boolean {
  return command === 'config' || (isCommand(command) && subcommandNames(command).length > 0)
}

/**
 * The most positionals a command takes after its name: config KEY value (and the model of N8N_ASSISTANT), a
 * sub-command alone for machine, n8n and tilt, a sub-command and a value for models and secrets, two values for
 * models add and secrets set
 */
function maxPositionals(command: string, [first]: string[]): number {
  if (command === 'config')
    return first === 'N8N_ASSISTANT' ? 3 : 2
  if (command === 'machine' || command === 'n8n' || command === 'tilt')
    return 1
  return first === 'add' || first === 'set' ? 3 : 2
}

/** A usage error: the reason on stderr, the help of the command (or the global one) on stdout, exit code 1 */
function usageError(reason: string, help: string) {
  console.error(`${reason}\n`)
  console.log(help)
  process.exitCode = 1
}

export async function run(argv: string[]) {
  const args = parse(argv, {
    // The parser types a flag by its raw key before resolving aliases, so a
    // short alias that is not listed here would swallow the next token as its value
    boolean: ['help', 'version', 'quiet', 'json', 'yes', 'credentials', 'h', 'v', 'q', 'y'],
    string: ['log-level'],
    alias: { h: 'help', v: 'version', q: 'quiet', y: 'yes' },
  })

  const [command, ...rest] = positionals(argv)

  if (args.version) {
    console.log(getVersion())
    return
  }

  // `--help` and `help` show the help of the command they name, the global one otherwise
  if (args.help || command === undefined || command === 'help') {
    const target = command === 'help' ? rest[0] : command
    if (target !== undefined && !isCommand(target)) {
      usageError(`Unknown command: ${target}`, renderHelp())
      return
    }
    console.log(renderHelp(target))
    return
  }

  // A bare `--log-level` parses to "" and `--no-log-level` to false; both are rejected below
  const rawLevel = args['log-level'] as unknown
  const level = rawLevel === undefined
    ? (args.quiet ? 'error' : DEFAULT_LOG_LEVEL)
    : parseLogLevel(rawLevel)

  if (level === undefined) {
    console.error(`Invalid --log-level "${rawLevel}". Expected one of: ${LOG_LEVELS.join(', ')}`)
    process.exitCode = 1
    return
  }

  setLogLevel(level)
  resetWarningCount()

  if (!isCommand(command)) {
    usageError(`Unknown command: ${command}`, renderHelp())
    return
  }

  if (!takesPositionals(command) && rest.length > 0) {
    usageError(`Unknown sub-command "${rest[0]}" for ${command}`, renderHelp(command))
    return
  }

  // a command that needs a sub-command shows its own help when called without one or with an unknown one
  const subcommands = subcommandNames(command)
  if (subcommands.length > 0 && rest[0] === undefined) {
    usageError(`Missing sub-command for ${command}. Expected one of: ${subcommands.join(', ')}`, renderHelp(command))
    return
  }
  if (subcommands.length > 0 && !subcommands.includes(rest[0]!)) {
    usageError(`Unknown sub-command "${rest[0]}" for ${command}. Expected one of: ${subcommands.join(', ')}`, renderHelp(command))
    return
  }

  // a trailing argument is refused, never dropped: `config AI_ENGINE vllm AI_MODELS` must not write one value and ignore the rest
  const max = maxPositionals(command, rest)
  if (rest.length > max) {
    usageError(`Unexpected argument "${rest[max]}" for ${command}`, renderHelp(command))
    return
  }

  const json = args.json === true
  if (json && !(command === 'verify' || ((command === 'models' || command === 'secrets') && rest[0] === 'read') || command === 'machine')) {
    console.error('--json is only accepted by verify, models read, secrets read and machine info')
    process.exitCode = 1
    return
  }

  const yes = args.yes === true
  if (yes && !(command === 'n8n' && rest[0] === 'import')) {
    console.error('--yes is only accepted by n8n import')
    process.exitCode = 1
    return
  }

  const credentials = args.credentials === true
  if (credentials && command !== 'n8n') {
    console.error('--credentials is only accepted by n8n export and n8n import')
    process.exitCode = 1
    return
  }

  switch (command) {
    case 'setup':
      await setup()
      break
    case 'verify':
      await verify(process.cwd(), {}, { json })
      break
    case 'reset':
      await reset()
      break
    case 'config':
      await config(process.cwd(), rest)
      break
    case 'models':
      await models(process.cwd(), rest, { json })
      break
    case 'secrets':
      await secrets(process.cwd(), rest, { json })
      break
    case 'machine':
      await machine(rest, { json })
      break
    case 'n8n':
      await n8n(process.cwd(), rest, { yes, credentials })
      break
    case 'tilt':
      await tilt(process.cwd(), rest)
      break
  }

  // whatever the command: the number of warnings it logged is its last line
  logger.warningSummary()
}

/** Whether this file is the process entry: argv[1] is the bin symlink of the package manager, so compare canonical paths */
function isEntryPoint(): boolean {
  const entry = process.argv[1]
  if (!entry)
    return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  }
  catch {
    return false
  }
}

if (isEntryPoint()) {
  run(process.argv.slice(2))
}
