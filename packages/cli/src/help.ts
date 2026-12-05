import { accent } from './utils/format'

/**
 * The command table of the CLI: one entry per command, rendered as one line per command in the global help
 * (`--help`, `help`) and as the page of one command (`<command> --help`, `help <command>`, or a command called
 * without the sub-command it needs). The behaviour behind every line is in the CLI section of ../../../SPEC.md;
 * the tables of ../README.md repeat the descriptions.
 */
export interface SubcommandHelp {
  name: string
  usage: string
  description: string
}

export interface CommandHelp {
  usage: string
  /** One line, shown in the global help and on the page of the command */
  description: string
  /** Lines under the description on the page of the command, such as the keys config accepts */
  notes?: readonly string[]
  /** How the command is run from the repository root, through the scripts of ../../../package.json */
  examples?: readonly string[]
  /** The sub-commands a command requires; a command without them runs on its own */
  subcommands?: readonly SubcommandHelp[]
}

export const COMMAND_HELP = {
  setup: {
    usage: 'setup',
    description: 'Create the .env files, their secrets and the docker networks',
    notes: ['Also creates the n8n data and logs folders in .volumes/ as your user', 'Safe to re-run: existing files, values, folders and networks are kept'],
    examples: ['pnpm run setup'],
  },
  verify: {
    usage: 'verify [--json]',
    description: 'Check the tools, .env files, secrets and docker networks',
    notes: ['Changes nothing. Exit code 1 when something is missing'],
    examples: ['pnpm run verify', 'pnpm run verify --json'],
  },
  reset: {
    usage: 'reset',
    description: 'Delete every generated .env and .env.secrets file',
    notes: ['Asks first and keeps the templates'],
    examples: ['pnpm run reset'],
  },
  config: {
    usage: 'config [KEY] [value]',
    description: 'Change a setting of the root .env',
    notes: [
      'KEY: N8N_VARIANT, N8N_ASSISTANT, AI_MODELS, AI_ENGINE, AI_GATEWAY, AI_RUNTIME or DOMAIN',
      'Without KEY it asks which setting, without a value it asks for the value',
      'N8N_ASSISTANT true [model]: an id of AI_MODELS or a cloud model as provider/model',
    ],
    examples: ['pnpm run config', 'pnpm run config N8N_VARIANT build', 'pnpm run config N8N_ASSISTANT true anthropic/claude-opus-5-5'],
  },
  models: {
    usage: 'models <read|select|add>',
    description: 'The model catalogue and the models that start with the stack',
    notes: [
      'filter: part of an engine or model id',
      'ids: comma separated, "" clears the list',
    ],
    examples: ['pnpm run models read vllm', 'pnpm run models select', 'pnpm run models select qwen3-5-0-8b,qwen3-5-2b', 'pnpm run models add qwen3-6-35b-a3b qwen3.6:35b-a3b'],
    subcommands: [
      { name: 'read', usage: 'models read [filter] [--json]', description: 'List the model catalogue' },
      { name: 'select', usage: 'models select [ids]', description: 'Choose the models that start with the stack' },
      { name: 'add', usage: 'models add [id] [ollama-tag]', description: 'Add an ollama model for this machine only' },
    ],
  },
  secrets: {
    usage: 'secrets <read|set>',
    description: 'Read and set the secrets of the stack',
    notes: ['filter: part of a directory or key, an exact key prints only its value'],
    examples: ['pnpm run secrets read compose/n8n', 'pnpm run secrets read VLLM_API_KEY', 'pnpm run secrets set N8N_LICENSE_ACTIVATION_KEY'],
    subcommands: [
      { name: 'read', usage: 'secrets read [filter] [--json]', description: 'Print the secrets' },
      { name: 'set', usage: 'secrets set KEY [value]', description: 'Set a secret' },
    ],
  },
  machine: {
    usage: 'machine <info>',
    description: 'What this machine is and which AI_RUNTIME it can run',
    notes: ['Reads no .env and changes nothing; safe to paste into an issue'],
    examples: ['pnpm run machine info', 'pnpm run machine info --json'],
    subcommands: [
      { name: 'info', usage: 'machine info [--json]', description: 'Print the host, docker, the gpus and the usable runtimes' },
    ],
  },
  n8n: {
    usage: 'n8n <export|import>',
    description: 'Move workflows between the running n8n and export/',
    notes: [
      'n8n must be running',
      'import: items with the same id are overwritten, workflows arrive unpublished',
      '--credentials: writes and reads them decrypted, in plain text',
    ],
    examples: ['pnpm run export', 'pnpm run import', 'pnpm run import --credentials --yes'],
    subcommands: [
      { name: 'export', usage: 'n8n export [--credentials]', description: 'Export the workflows of the running n8n to export/' },
      { name: 'import', usage: 'n8n import [--credentials] [--yes]', description: 'Import the workflows of export/ into the running n8n' },
    ],
  },
  tilt: {
    usage: 'tilt <resources>',
    description: 'The resource plan the Tiltfile reads',
    examples: ['pnpm run cli tilt resources'],
    subcommands: [
      { name: 'resources', usage: 'tilt resources', description: 'Print the Tilt resource plan as JSON (read by the Tiltfile)' },
    ],
  },
} as const satisfies Record<string, CommandHelp>

export type Command = keyof typeof COMMAND_HELP

/** Every command, in help order */
export const COMMANDS = Object.keys(COMMAND_HELP) as Command[]

export interface OptionHelp {
  usage: string
  description: string
  /** The commands that accept the option; without it every command does */
  commands?: readonly Command[]
}

export const OPTIONS: readonly OptionHelp[] = [
  { usage: '-h, --help', description: 'Show help, also for one command (config --help)' },
  { usage: '-v, --version', description: 'Show the version' },
  { usage: '-q, --quiet', description: 'Only log errors' },
  { usage: '    --log-level <lvl>', description: 'silent, error, warn, info (default) or debug' },
  { usage: '    --json', description: 'Print JSON (verify, models read, secrets read, machine info)', commands: ['verify', 'models', 'secrets', 'machine'] },
  { usage: '-y, --yes', description: 'Skip the confirmation (n8n import)', commands: ['n8n'] },
  { usage: '    --credentials', description: 'Include the credentials, in plain text (n8n export, n8n import)', commands: ['n8n'] },
]

/** Where the global help sends a reader for the notes and examples of a command */
export const HELP_FOOTER = 'Details and examples: n8n-starter <command> --help'

export function isCommand(value: string | undefined): value is Command {
  return value !== undefined && (COMMANDS as string[]).includes(value)
}

export function commandHelp(command: Command): CommandHelp {
  return COMMAND_HELP[command]
}

/** The sub-command names a command requires, empty for a command that runs on its own */
export function subcommandNames(command: Command): string[] {
  return commandHelp(command).subcommands?.map(subcommand => subcommand.name) ?? []
}

interface Row {
  usage: string
  description: string
}

/**
 * Two-column rows, the descriptions aligned two spaces after the longest usage. The usage column is highlighted
 * in the accent colour; it stays plain without a tty or with NO_COLOR, and the padding counts the plain length.
 */
function table(rows: readonly Row[]): string[] {
  const width = Math.max(...rows.map(row => row.usage.length)) + 2
  return rows.map(row => `  ${accent(row.usage)}${''.padEnd(width - row.usage.length)}${row.description}`)
}

/** A heading with its indented lines and a closing blank line, nothing for no lines */
function section(heading: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [heading, ...lines, '']
}

/**
 * The global help (one line per command, every option, where the details are) or the page of one command
 * (its description and notes, its sub-commands, its examples and the options it accepts); both end with a
 * trailing newline.
 */
export function renderHelp(command?: Command): string {
  if (command === undefined) {
    const rows = COMMANDS.flatMap((name): Row[] => {
      const help = commandHelp(name)
      return help.subcommands?.map(({ usage, description }) => ({ usage, description })) ?? [help]
    })
    return [
      'n8n-starter',
      '',
      'Usage:',
      '  n8n-starter <command> [sub-command] [value] [options]',
      '',
      ...section('Commands:', table(rows)),
      ...section('Options:', table(OPTIONS)),
      HELP_FOOTER,
      '',
    ].join('\n')
  }
  const help = commandHelp(command)
  const options = OPTIONS.filter(option => option.commands === undefined || option.commands.includes(command))
  return [
    `n8n-starter ${command}`,
    '',
    'Usage:',
    `  n8n-starter ${help.usage} [options]`,
    '',
    help.description,
    ...(help.notes ?? []).map(note => `  ${note}`),
    '',
    ...section('Sub-commands:', table(help.subcommands ?? [])),
    ...section('Examples:', (help.examples ?? []).map(example => `  ${example}`)),
    ...section('Options:', table(options)),
  ].join('\n')
}
