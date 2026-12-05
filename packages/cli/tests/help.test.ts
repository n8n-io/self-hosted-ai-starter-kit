import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { CONFIG_KEYS } from '../src/commands/config'
import { MACHINE_SUBCOMMANDS } from '../src/commands/machine'
import { MODELS_SUBCOMMANDS } from '../src/commands/models'
import { N8N_SUBCOMMANDS } from '../src/commands/n8n'
import { SECRETS_SUBCOMMANDS } from '../src/commands/secrets'
import { TILT_SUBCOMMANDS } from '../src/commands/tilt'
import { commandHelp, COMMANDS, HELP_FOOTER, isCommand, OPTIONS, renderHelp, subcommandNames } from '../src/help'

/** The help without the colour codes of the usage column (present when the test runner forces colours) */
function plain(text: string): string {
  return text.replace(/\u001B\[\d+m/g, '')
}

test('the table lists every command with the sub-commands of its module and the keys of config', () => {
  expect(COMMANDS).toEqual(['setup', 'verify', 'reset', 'config', 'models', 'secrets', 'machine', 'n8n', 'tilt'])
  expect(subcommandNames('models')).toEqual([...MODELS_SUBCOMMANDS])
  expect(subcommandNames('secrets')).toEqual([...SECRETS_SUBCOMMANDS])
  expect(subcommandNames('machine')).toEqual([...MACHINE_SUBCOMMANDS])
  expect(subcommandNames('n8n')).toEqual([...N8N_SUBCOMMANDS])
  expect(subcommandNames('tilt')).toEqual([...TILT_SUBCOMMANDS])
  expect(subcommandNames('setup')).toEqual([])
  expect(subcommandNames('config')).toEqual([])
  for (const key of CONFIG_KEYS)
    expect(commandHelp('config').notes?.join(' '), key).toContain(key)
  expect(isCommand('secrets')).toBe(true)
  expect(isCommand('hello')).toBe(false)
  expect(isCommand('toString')).toBe(false)
  expect(isCommand(undefined)).toBe(false)
})

test('the global help lists every command, sub-command and option in one aligned table, one line each', () => {
  const help = plain(renderHelp())

  expect(help).toContain('Usage:\n  n8n-starter <command> [sub-command] [value] [options]')
  for (const command of COMMANDS) {
    const entry = commandHelp(command)
    for (const row of entry.subcommands ?? [entry])
      expect(help, row.usage).toContain(`\n  ${row.usage} `)
    // the notes and examples of a command are on its own page, which the last line names
    for (const line of [...entry.notes ?? [], ...entry.examples ?? []])
      expect(help, line).not.toContain(line)
  }
  expect(help.endsWith(`\n\n${HELP_FOOTER}\n`)).toBe(true)
  for (const option of OPTIONS)
    expect(help, option.usage).toContain(`\n  ${option.usage}`)
  expect(help).not.toContain('hello')
  // within a block every description (and note) starts in the same column
  const lines = help.split('\n')
  for (const heading of ['Commands:', 'Options:']) {
    const start = lines.indexOf(heading) + 1
    const block = lines.slice(start, lines.indexOf('', start))
    expect(block.length, heading).toBeGreaterThan(2)
    // one line per row: nothing wraps in a terminal of 100 columns
    expect(Math.max(...block.map(line => line.length)), heading).toBeLessThanOrEqual(100)
    // the padding before a description is the last run of two spaces in the line
    expect(new Set(block.map(line => line.lastIndexOf('  ') + 2)).size, heading).toBe(1)
  }
})

test('the help of one command shows its usage, description, notes, sub-commands and examples', () => {
  const secrets = plain(renderHelp('secrets'))
  expect(secrets).toContain('n8n-starter secrets\n\nUsage:\n  n8n-starter secrets <read|set> [options]')
  expect(secrets).toContain('Sub-commands:')
  expect(secrets).toContain('  secrets read [filter] [--json]')
  expect(secrets).toContain('  secrets set KEY [value]')
  expect(secrets).toContain('  --log-level')
  expect(secrets).not.toContain('models select')
  expect(secrets).toContain('Examples:\n  pnpm run secrets read compose/n8n\n')
  expect(secrets.endsWith('\n')).toBe(true)

  const verify = plain(renderHelp('verify'))
  expect(verify).toContain('Usage:\n  n8n-starter verify [--json] [options]')
  expect(verify).not.toContain('Sub-commands:')
  expect(verify).toContain(commandHelp('verify').description)

  const config = plain(renderHelp('config'))
  expect(config).toContain('  KEY: N8N_VARIANT, N8N_ASSISTANT, AI_MODELS, AI_ENGINE, AI_GATEWAY, AI_RUNTIME or DOMAIN')
  // the one key with a third argument
  expect(config).toContain('  N8N_ASSISTANT true [model]: an id of AI_MODELS or a cloud model as provider/model')

  // every page carries the description, the notes and the examples of its command, in that order
  for (const command of COMMANDS) {
    const entry = commandHelp(command)
    const page = plain(renderHelp(command))
    const positions = [entry.description, ...entry.notes ?? [], 'Examples:', ...entry.examples ?? [], 'Options:'].map(line => page.indexOf(`${line}\n`))
    expect(positions, command).not.toContain(-1)
    expect(positions, command).toEqual([...positions].sort((a, b) => a - b))
  }
})

test('the help of one command lists only the options it accepts', () => {
  const usages = (command: Parameters<typeof renderHelp>[0]) => OPTIONS.filter(option => plain(renderHelp(command)).includes(`\n  ${option.usage}`)).map(option => option.usage.trim())
  const everywhere = ['-h, --help', '-v, --version', '-q, --quiet', '--log-level <lvl>']

  expect(usages(undefined)).toEqual([...everywhere, '--json', '-y, --yes', '--credentials'])
  for (const command of ['setup', 'reset', 'config', 'tilt'] as const)
    expect(usages(command), command).toEqual(everywhere)
  for (const command of ['verify', 'models', 'secrets'] as const)
    expect(usages(command), command).toEqual([...everywhere, '--json'])
  expect(usages('n8n')).toEqual([...everywhere, '-y, --yes', '--credentials'])
})

test('every example runs a script of the root package.json', async () => {
  const { scripts } = JSON.parse(await readFile(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf-8')) as { scripts: Record<string, string> }
  for (const command of COMMANDS) {
    const examples = commandHelp(command).examples ?? []
    expect(examples.length, command).toBeGreaterThan(0)
    for (const example of examples) {
      const [, script] = example.match(/^pnpm run (\S+)/) ?? []
      expect(script, example).toBeDefined()
      expect(Object.keys(scripts), example).toContain(script)
    }
  }
})

test('the usage column is highlighted in the accent colour when colours are on and plain when they are off', () => {
  const previous = { FORCE_COLOR: process.env.FORCE_COLOR, NO_COLOR: process.env.NO_COLOR }
  try {
    // FORCE_COLOR wins over NO_COLOR and the missing tty, see util.styleText
    process.env.FORCE_COLOR = '1'
    delete process.env.NO_COLOR
    const coloured = renderHelp('secrets')
    expect(coloured).toContain('  \u001B[95msecrets read [filter] [--json]\u001B[39m  Print')
    expect(coloured).toContain('  \u001B[95m-h, --help\u001B[39m')
    expect(coloured).not.toContain('\u001B[95mUsage:')
    // the padding is computed on the plain usage, so the columns still line up once the codes are gone
    const rows = plain(coloured).split('\n').filter(line => line.startsWith('  secrets '))
    expect(new Set(rows.map(line => line.lastIndexOf('  ') + 2)).size).toBe(1)

    delete process.env.FORCE_COLOR
    process.env.NO_COLOR = '1'
    expect(renderHelp('secrets')).not.toMatch(/\u001B\[/)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined)
        delete process.env[key]
      else
        process.env[key] = value
    }
  }
})
