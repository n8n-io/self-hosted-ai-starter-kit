import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { run } from '../src'
import { getLogLevel, logger, setLogLevel } from '../src/utils/logger'

const { verifyMock, configMock, modelsMock, secretsMock, machineMock, n8nMock, tiltMock } = vi.hoisted(() => ({ verifyMock: vi.fn(), configMock: vi.fn(), modelsMock: vi.fn(), secretsMock: vi.fn(), machineMock: vi.fn(), n8nMock: vi.fn(), tiltMock: vi.fn() }))

vi.mock('../src/commands/verify', () => ({ verify: verifyMock }))
vi.mock('../src/commands/config', () => ({ config: configMock }))
vi.mock('../src/commands/models', () => ({ models: modelsMock }))
vi.mock('../src/commands/secrets', () => ({ secrets: secretsMock }))
vi.mock('../src/commands/machine', () => ({ machine: machineMock, MACHINE_SUBCOMMANDS: ['info'] }))
vi.mock('../src/commands/n8n', () => ({ n8n: n8nMock }))
vi.mock('../src/commands/tilt', () => ({ tilt: tiltMock }))

let logSpy: ReturnType<typeof vi.spyOn>
let errorSpy: ReturnType<typeof vi.spyOn>
let previousExitCode: typeof process.exitCode

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  verifyMock.mockReset()
  configMock.mockReset()
  modelsMock.mockReset()
  secretsMock.mockReset()
  machineMock.mockReset()
  n8nMock.mockReset()
  tiltMock.mockReset()
  previousExitCode = process.exitCode
})

afterEach(() => {
  logSpy.mockRestore()
  errorSpy.mockRestore()
  setLogLevel('info')
  process.exitCode = previousExitCode
})

test('prints help with --help', async () => {
  await run(['--help'])
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Usage:'))
})

test('prints help with -h before a command', async () => {
  await run(['-h', 'verify'])
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Usage:'))
  expect(verifyMock).not.toHaveBeenCalled()
})

test('prints help when no command is given', async () => {
  await run([])
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Usage:'))
})

test('prints the version with --version', async () => {
  await run(['--version'])
  expect(logSpy).toHaveBeenCalledWith(expect.stringMatching(/^\d+\.\d+\.\d+/))
})

test('runs a command at the info log level by default', async () => {
  await run(['verify'])

  expect(verifyMock).toHaveBeenCalledOnce()
  expect(getLogLevel()).toBe('info')
})

test.each([
  [['verify'], false],
  [['verify', '--json'], true],
  [['--json', 'verify', '-q'], true],
])('%j passes --json to verify', async (argv, json) => {
  await run(argv)

  expect(verifyMock).toHaveBeenCalledWith(process.cwd(), {}, { json })
})

test.each([
  ['-q', 'verify'],
  ['verify', '-q'],
  ['--quiet', 'verify'],
  ['verify', '--quiet'],
])('%s %s runs the command at the error log level', async (...argv) => {
  await run(argv)

  expect(verifyMock).toHaveBeenCalledOnce()
  expect(getLogLevel()).toBe('error')
})

test.each([
  [['verify', '--log-level', 'debug'], 'debug'],
  [['verify', '--log-level=silent'], 'silent'],
  [['--log-level', 'warn', 'verify'], 'warn'],
])('%j sets the log level to %s', async (argv, level) => {
  await run(argv)

  expect(verifyMock).toHaveBeenCalledOnce()
  expect(getLogLevel()).toBe(level)
})

test('an explicit --log-level wins over --quiet', async () => {
  await run(['verify', '--log-level', 'warn', '--quiet'])

  expect(verifyMock).toHaveBeenCalledOnce()
  expect(getLogLevel()).toBe('warn')
})

test.each([
  ['verify', '--log-level', 'nope'],
  ['verify', '--log-level', 'INFO'],
  ['verify', '--log-level'],
  ['verify', '--no-log-level'],
])('%s %s %s rejects the log level without running the command', async (...argv) => {
  await run(argv)

  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid --log-level'))
  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('silent, error, warn, info, debug'))
  expect(process.exitCode).toBe(1)
  expect(verifyMock).not.toHaveBeenCalled()
})

test.each([
  [['config'], []],
  [['config', 'N8N_VARIANT'], ['N8N_VARIANT']],
  [['config', 'N8N_VARIANT', 'enterprise'], ['N8N_VARIANT', 'enterprise']],
  // N8N_ASSISTANT takes the model as a third argument, a cloud one with its slashes
  [['config', 'N8N_ASSISTANT', 'true', 'openrouter/deepseek/deepseek-v4-pro'], ['N8N_ASSISTANT', 'true', 'openrouter/deepseek/deepseek-v4-pro']],
  // positionals stay strings and an empty value survives, whatever the flag position
  [['config', 'DOMAIN', '123'], ['DOMAIN', '123']],
  [['config', 'AI_MODELS', ''], ['AI_MODELS', '']],
  [['--log-level', 'error', 'config', 'AI_MODELS', 'a,b'], ['AI_MODELS', 'a,b']],
  [['config', '--log-level=error', 'AI_ENGINE', '-q', 'vllm'], ['AI_ENGINE', 'vllm']],
])('%j passes the sub-command and value %j to config', async (argv, rest) => {
  await run(argv)

  expect(configMock).toHaveBeenCalledWith(process.cwd(), rest)
})

test('passes the sub-command and value to tilt', async () => {
  await run(['tilt', 'resources', '--log-level', 'error'])

  expect(tiltMock).toHaveBeenCalledWith(process.cwd(), ['resources'])
})

test.each([
  [['machine', 'info'], false],
  [['machine', 'info', '--json'], true],
  [['--json', 'machine', 'info', '-q'], true],
])('%j passes the sub-command and --json to machine', async (argv, json) => {
  await run(argv)

  expect(machineMock).toHaveBeenCalledWith(['info'], { json })
})

test('machine needs its sub-command and takes nothing after it', async () => {
  await run(['machine'])
  expect(errorSpy).toHaveBeenCalledWith('Missing sub-command for machine. Expected one of: info\n')
  await run(['machine', 'info', 'more'])
  expect(errorSpy).toHaveBeenCalledWith('Unexpected argument "more" for machine\n')
  expect(machineMock).not.toHaveBeenCalled()
})

test.each([
  [['models', 'read'], modelsMock, ['read'], false],
  [['models', 'read', 'vllm', '--json'], modelsMock, ['read', 'vllm'], true],
  [['models', 'select', 'a,b', '-q'], modelsMock, ['select', 'a,b'], false],
  [['models', 'select', ''], modelsMock, ['select', ''], false],
  [['secrets', 'read', 'vllm'], secretsMock, ['read', 'vllm'], false],
  [['secrets', 'read', 'vllm', '--json'], secretsMock, ['read', 'vllm'], true],
  [['--json', 'secrets', 'read', '-q'], secretsMock, ['read'], true],
  [['secrets', 'set', 'VLLM_API_KEY', 'sk-1', '-q'], secretsMock, ['set', 'VLLM_API_KEY', 'sk-1'], false],
])('%j passes the sub-command, value and --json to the command', async (argv, mock, rest, json) => {
  await run(argv)

  expect(mock).toHaveBeenCalledWith(process.cwd(), rest, { json })
})

test.each([
  ['setup', '--json'],
  ['models', 'select', 'a', '--json'],
  ['secrets', 'set', 'VLLM_API_KEY', 'sk-1', '--json'],
])('%s %s rejects --json without running', async (...argv) => {
  await run(argv)

  expect(errorSpy).toHaveBeenCalledWith('--json is only accepted by verify, models read, secrets read and machine info')
  expect(process.exitCode).toBe(1)
  expect(verifyMock).not.toHaveBeenCalled()
  expect(modelsMock).not.toHaveBeenCalled()
  expect(secretsMock).not.toHaveBeenCalled()
})

test.each([
  [['n8n', 'export'], ['export'], false, false],
  [['n8n', 'import'], ['import'], false, false],
  [['n8n', 'import', '--yes'], ['import'], true, false],
  // the short alias takes no value, so it does not swallow the sub-command
  [['n8n', '-y', 'import', '-q'], ['import'], true, false],
  [['n8n', 'export', '--credentials'], ['export'], false, true],
  // the flag takes no value either
  [['n8n', '--credentials', 'import', '--yes'], ['import'], true, true],
])('%j passes the sub-command, --yes and --credentials to n8n', async (argv, rest, yes, credentials) => {
  await run(argv)

  expect(n8nMock).toHaveBeenCalledWith(process.cwd(), rest, { yes, credentials })
})

test.each([
  ['verify', '--credentials'],
  ['secrets', 'read', '--credentials'],
])('%s %s rejects --credentials without running', async (...argv) => {
  await run(argv)

  expect(errorSpy).toHaveBeenCalledWith('--credentials is only accepted by n8n export and n8n import')
  expect(process.exitCode).toBe(1)
  expect(verifyMock).not.toHaveBeenCalled()
  expect(secretsMock).not.toHaveBeenCalled()
})

test.each([
  ['n8n', 'export', '--yes'],
  ['verify', '-y'],
  ['secrets', 'set', 'VLLM_API_KEY', 'sk-1', '--yes'],
])('%s %s rejects --yes without running', async (...argv) => {
  await run(argv)

  expect(errorSpy).toHaveBeenCalledWith('--yes is only accepted by n8n import')
  expect(process.exitCode).toBe(1)
  expect(n8nMock).not.toHaveBeenCalled()
  expect(verifyMock).not.toHaveBeenCalled()
  expect(secretsMock).not.toHaveBeenCalled()
})

test('a command without sub-commands rejects extra arguments with its help', async () => {
  await run(['verify', 'extra'])

  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Unknown sub-command "extra" for verify'))
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Usage:\n  n8n-starter verify [--json] [options]'))
  expect(process.exitCode).toBe(1)
  expect(verifyMock).not.toHaveBeenCalled()
})

test.each([
  [['config', 'AI_ENGINE', 'vllm', 'AI_MODELS'], 'AI_MODELS', 'config'],
  [['config', 'N8N_ASSISTANT', 'true', 'some/model', 'extra'], 'extra', 'config'],
  [['models', 'read', 'a', 'b'], 'b', 'models'],
  [['models', 'add', 'id', 'tag', 'extra'], 'extra', 'models'],
  [['secrets', 'set', 'KEY', 'value', 'extra'], 'extra', 'secrets'],
  [['n8n', 'export', 'extra'], 'extra', 'n8n'],
  [['tilt', 'resources', 'extra'], 'extra', 'tilt'],
])('%j refuses the trailing argument instead of dropping it', async (argv, extra, command) => {
  await run(argv)

  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`Unexpected argument "${extra}" for ${command}`))
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(`n8n-starter ${command}`))
  expect(process.exitCode).toBe(1)
  for (const mock of [configMock, modelsMock, secretsMock, n8nMock, tiltMock])
    expect(mock).not.toHaveBeenCalled()
})

test.each([
  [['config', 'AI_ENGINE', 'vllm'], configMock],
  [['models', 'add', 'id', 'tag'], modelsMock],
  [['secrets', 'set', 'KEY', 'value'], secretsMock],
  [['n8n', 'import'], n8nMock],
])('%j still dispatches with its full set of arguments', async (argv, mock) => {
  await run(argv)

  expect(process.exitCode).not.toBe(1)
  expect(mock).toHaveBeenCalledOnce()
})

test.each([
  ['models', 'read, select', modelsMock],
  ['secrets', 'read, set', secretsMock],
  ['n8n', 'export, import', n8nMock],
  ['tilt', 'resources', tiltMock],
])('%s without a sub-command prints its help with exit code 1', async (command, expected, mock) => {
  await run([command])

  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`Missing sub-command for ${command}. Expected one of: ${expected}`))
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(`Usage:\n  n8n-starter ${command} <`))
  expect(process.exitCode).toBe(1)
  expect(mock).not.toHaveBeenCalled()
})

test('an unknown sub-command prints the help of the command with exit code 1', async () => {
  await run(['secrets', 'nope', 'x'])

  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Unknown sub-command "nope" for secrets. Expected one of: read, set'))
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('n8n-starter secrets <read|set> [options]'))
  expect(process.exitCode).toBe(1)
  expect(secretsMock).not.toHaveBeenCalled()
})

test.each([
  ['secrets', '-h'],
  ['secrets', 'read', '--help'],
  ['-h', 'secrets'],
  ['help', 'secrets'],
])('%s %s prints the help of secrets with exit code 0 without running', async (...argv) => {
  await run(argv)

  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Usage:\n  n8n-starter secrets <read|set> [options]'))
  expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('models select'))
  expect(errorSpy).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(previousExitCode)
  expect(secretsMock).not.toHaveBeenCalled()
})

test('help alone prints the global help', async () => {
  await run(['help'])

  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('n8n-starter <command> [sub-command] [value] [options]'))
  expect(process.exitCode).toBe(previousExitCode)
})

test.each([
  ['help', 'nope'],
  ['hello'],
])('%s %s is an unknown command', async (...argv) => {
  await run(argv)

  expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`Unknown command: ${argv.at(-1)}`))
  expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('n8n-starter <command> [sub-command] [value] [options]'))
  expect(process.exitCode).toBe(1)
})

test('a command that logged warnings ends with their number, counted anew for every run', async () => {
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const written = () => writeSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('')
  try {
    verifyMock.mockImplementationOnce(async () => {
      logger.warn('first')
      logger.warn('second')
      logger.outro('done')
    })
    await run(['verify'])
    expect(written().trimEnd().split('\n').at(-1)).toContain('2 warnings')

    // the next command starts from zero and a command without a warning adds no line
    writeSpy.mockClear()
    await run(['verify'])
    expect(written()).toBe('')

    // hidden warnings are not announced either
    verifyMock.mockImplementationOnce(async () => logger.warn('hidden'))
    await run(['verify', '--log-level', 'error'])
    expect(written()).toBe('')
  } finally {
    writeSpy.mockRestore()
  }
})
