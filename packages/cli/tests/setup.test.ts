import type { DockerRunner } from '../src/utils/docker'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as clack from '@clack/prompts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DOCKER_NETWORKS, findEnvTemplates, generateEnvFiles, setup } from '../src/commands/setup'
import { parseEnvContent } from '../src/utils/env'
import { nextSteps, READY, renderBanner } from '../src/utils/logo'

// Silence the clack output so the command can run end-to-end in tests
vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  confirm: vi.fn(),
  log: { success: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), message: vi.fn() },
}))

const ROOT_TEMPLATE = '# The hardware supported ai runtime\nAI_RUNTIME=cpu-arm64\nAI_ENGINE=ollama\nAI_MODELS=\nN8N_VARIANT=dev\nDOMAIN=n8n.localhost\n'
const X86_LINE = JSON.stringify({ Architecture: 'x86_64', MemTotal: 33566629888, NCPU: 12, OperatingSystem: 'Docker Desktop', Runtimes: { 'io.containerd.runc.v2': {}, runc: {} } })
const DAEMON_VERSION = '27.0.3\n'
/** Fixed host values so the detection does not depend on the machine running the tests */
const HOST = { arch: 'x64', os: 'linux' as const, totalmem: 64 * 1024 ** 3, exists: async () => false, exec: async () => Promise.reject(new Error('not installed')) }

/** Both networks present, the daemon an x86 one unless `info` says otherwise */
function fakeDocker({ networks = ['n8n-starter-public', 'n8n-starter-private', 'n8n-starter-socket'], info = X86_LINE } = {}): DockerRunner {
  return async (args) => {
    if (args[0] === 'version')
      return DAEMON_VERSION
    if (args[1] === 'ls')
      return networks.map(name => `${name}\n`).join('')
    if (args[0] === 'info')
      return info
    throw new Error(`Unexpected docker call: ${args.join(' ')}`)
  }
}

let rootDir: string

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'n8n-starter-setup-'))
  vi.clearAllMocks()
})

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true })
})

async function addTemplate(dir: string, content = 'KEY=value\n') {
  const fullDir = join(rootDir, dir)
  await mkdir(fullDir, { recursive: true })
  await writeFile(join(fullDir, '.env.template'), content)
  return fullDir
}

test('finds .env.template files recursively', async () => {
  await addTemplate('.')
  await addTemplate('compose/n8n')
  await addTemplate('compose/storage/postgres')

  const templates = await findEnvTemplates(rootDir)

  expect(templates.sort()).toEqual([
    join(rootDir, '.env.template'),
    join(rootDir, 'compose/n8n/.env.template'),
    join(rootDir, 'compose/storage/postgres/.env.template'),
  ].sort())
})

test('ignores node_modules, dist and hidden directories', async () => {
  await addTemplate('node_modules/some-pkg')
  await addTemplate('dist')
  await addTemplate('.archive')
  await addTemplate('compose')

  const templates = await findEnvTemplates(rootDir)

  expect(templates).toEqual([join(rootDir, 'compose/.env.template')])
})

test('generates a .env file next to each template', async () => {
  await addTemplate('compose/n8n', 'N8N_VERSION=1.0.0\n')
  await addTemplate('compose/postgres', 'POSTGRES_USER=changeUser\n')

  const results = await generateEnvFiles(rootDir)

  expect(results).toHaveLength(2)
  expect(results.every(r => r.status === 'created')).toBe(true)
  expect(await readFile(join(rootDir, 'compose/n8n/.env'), 'utf-8')).toBe('N8N_VERSION=1.0.0\n')
  expect(await readFile(join(rootDir, 'compose/postgres/.env'), 'utf-8')).toBe('POSTGRES_USER=changeUser\n')
})

test('does not overwrite an existing .env file', async () => {
  const dir = await addTemplate('compose/n8n', 'KEY=template\n')
  await writeFile(join(dir, '.env'), 'KEY=user-edited\n')

  const results = await generateEnvFiles(rootDir)

  expect(results).toEqual([
    expect.objectContaining({ status: 'skipped' }),
  ])
  expect(await readFile(join(dir, '.env'), 'utf-8')).toBe('KEY=user-edited\n')
})

test('returns no results when there are no templates', async () => {
  const results = await generateEnvFiles(rootDir)
  expect(results).toEqual([])
})

test('is idempotent across runs', async () => {
  await addTemplate('compose/n8n')

  const first = await generateEnvFiles(rootDir)
  const second = await generateEnvFiles(rootDir)

  expect(first.map(r => r.status)).toEqual(['created'])
  expect(second.map(r => r.status)).toEqual(['skipped'])
})

test('setup creates the n8n docker networks that are missing', async () => {
  await addTemplate('compose/n8n')
  const created: string[] = []
  const run: DockerRunner = async (args) => {
    if (args[0] === 'version')
      return DAEMON_VERSION
    if (args[1] === 'ls')
      return 'bridge\nn8n-starter-private\n'
    if (args[1] === 'create') {
      created.push(args.at(-1)!)
      return 'f1e2d3c4b5a6\n'
    }
    throw new Error(`Unexpected docker call: ${args.join(' ')}`)
  }

  await setup(rootDir, { run, ...HOST })

  expect(DOCKER_NETWORKS).toEqual(['n8n-starter-public', 'n8n-starter-private', 'n8n-starter-socket'])
  expect(created).toEqual(['n8n-starter-public', 'n8n-starter-socket'])
  expect(await readFile(join(rootDir, 'compose/n8n/.env'), 'utf-8')).toBe('KEY=value\n')
})

test('setup creates the bind-mount folders of the compose files as the current user, once', async () => {
  await addTemplate('compose/n8n')
  await writeFile(join(rootDir, 'compose/n8n/docker-compose.yml'), '      - ${VOLUMES_PATH:-../../.volumes}/n8n/data:/home/node/.n8n\n')
  const previous = process.env.VOLUMES_PATH
  delete process.env.VOLUMES_PATH

  try {
    await setup(rootDir, { run: fakeDocker(), ...HOST })
    await setup(rootDir, { run: fakeDocker(), ...HOST })
  } finally {
    if (previous !== undefined)
      process.env.VOLUMES_PATH = previous
  }

  expect((await stat(join(rootDir, '.volumes/n8n/data'))).uid).toBe(process.getuid?.())
  expect(vi.mocked(clack.log.success).mock.calls.filter(([line]) => String(line).includes('bind-mount'))).toEqual([['Created 1 bind-mount folder(s) in .volumes']])
  expect(clack.outro).toHaveBeenLastCalledWith(expect.stringContaining('0 folder(s) and 0 docker network(s) created.'))
})

test('setup signs off with the n8n logo, the ready line and the next steps after the summary', async () => {
  await addTemplate('compose/n8n')

  await setup(rootDir, { run: fakeDocker(), ...HOST })

  expect(clack.log.message).toHaveBeenCalledExactlyOnceWith(renderBanner(), { withGuide: false, spacing: 0 })
  expect(vi.mocked(clack.log.message).mock.calls[0]![0]).toEqual(expect.arrayContaining([READY, ...nextSteps()].map(line => `   ${line}`)))
  expect(vi.mocked(clack.log.message).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(clack.outro).mock.invocationCallOrder[0]!)
})

test('setup fails with a non-zero exit code when docker is unavailable', async () => {
  const previousExitCode = process.exitCode
  const run: DockerRunner = async () => {
    throw new Error('Cannot connect to the Docker daemon')
  }

  await setup(rootDir, { run, ...HOST })

  expect(process.exitCode).toBe(1)
  // a failed run ends on its errors, not on the logo
  expect(clack.outro).toHaveBeenCalledOnce()
  expect(clack.log.message).not.toHaveBeenCalled()
  process.exitCode = previousExitCode
})

test('setup fills the secrets of the .env files once and copies the links', async () => {
  const postgres = await addTemplate('compose/storage/postgres', 'POSTGRES_USER=changeUser\nPOSTGRES_PASSWORD=\n')
  await writeFile(join(postgres, '.env.json'), JSON.stringify({ secrets: { POSTGRES_PASSWORD: { source: 'generate', description: 'db' } } }))
  const n8n = await addTemplate('compose/n8n', 'N8N_VERSION=1\nDB_POSTGRESDB_PASSWORD=\n')
  await writeFile(join(n8n, '.env.json'), JSON.stringify({ secrets: { DB_POSTGRESDB_PASSWORD: { source: 'link', from: '../storage/postgres', key: 'POSTGRES_PASSWORD' } } }))
  const run = fakeDocker()

  await setup(rootDir, { run, ...HOST })
  const first = await readFile(join(n8n, '.env'), 'utf-8')
  await setup(rootDir, { run, ...HOST })

  expect(await readFile(join(postgres, '.env'), 'utf-8')).toMatch(/^POSTGRES_USER=changeUser\nPOSTGRES_PASSWORD=[0-9a-f]{64}\n$/)
  expect(first).toBe(`N8N_VERSION=1\nDB_POSTGRESDB_PASSWORD=${(await readFile(join(postgres, '.env'), 'utf-8')).match(/PASSWORD=(.*)/)![1]}\n`)
  expect(await readFile(join(n8n, '.env'), 'utf-8')).toBe(first)
})

test('setup keeps a password beside the .env, derives its hash and says where to read it', async () => {
  const app = await addTemplate('compose/app', 'OWNER_PASSWORD_HASH=\n')
  await writeFile(join(app, '.env.json'), JSON.stringify({ secrets: {
    OWNER_PASSWORD: { source: 'generate', file: '.env.secrets', description: 'password' },
    OWNER_PASSWORD_HASH: { source: 'generate', generator: { type: 'bcrypt', input: 'OWNER_PASSWORD', rounds: 4 }, description: 'hash' },
  } }))
  const run = fakeDocker()

  await setup(rootDir, { run, ...HOST })
  const first = [await readFile(join(app, '.env'), 'utf-8'), await readFile(join(app, '.env.secrets'), 'utf-8')]
  vi.mocked(clack.log.success).mockClear()
  await setup(rootDir, { run, ...HOST })

  expect(first[0]).toMatch(/^OWNER_PASSWORD_HASH='\$2[aby]\$04\$[./A-Za-z0-9]{53}'\n$/)
  expect(first[1]).toMatch(/\nOWNER_PASSWORD=[0-9a-f]{64}\n$/)
  expect(clack.log.info).toHaveBeenCalledWith('Read the secrets of compose/app with `pnpm run secrets read compose/app`')
  expect(clack.outro).toHaveBeenCalledWith(expect.stringContaining('2 secret(s) generated, 0 linked.'))
  // the second run generates nothing: the hash still fits its password
  expect([await readFile(join(app, '.env'), 'utf-8'), await readFile(join(app, '.env.secrets'), 'utf-8')]).toEqual(first)
  expect(vi.mocked(clack.log.success).mock.calls.flat().join()).not.toContain('Generated')
})

test('setup writes the detected runtime into the root .env it created', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  await addTemplate('compose/n8n')

  await setup(rootDir, { run: fakeDocker(), ...HOST })

  const root = await readFile(join(rootDir, '.env'), 'utf-8')
  expect(parseEnvContent(root)).toEqual({ AI_RUNTIME: 'cpu-x86-64', AI_ENGINE: 'ollama', AI_MODELS: '', N8N_VARIANT: 'dev', DOMAIN: 'n8n.localhost' })
  // the comment stays, the template is untouched
  expect(root).toContain('# The hardware supported ai runtime')
  expect(await readFile(join(rootDir, '.env.template'), 'utf-8')).toBe(ROOT_TEMPLATE)
  expect(await readFile(join(rootDir, 'compose/n8n/.env'), 'utf-8')).toBe('KEY=value\n')
  expect(clack.log.info).toHaveBeenCalledWith('Detected docker x86_64, 12 cpus, 31 GB memory (Docker Desktop), host linux/x64 64 GB, no gpu')
  expect(clack.log.success).toHaveBeenCalledWith('AI_RUNTIME=cpu-x86-64 (detected)')
  expect(clack.log.warn).not.toHaveBeenCalled()
})

test('setup leaves an existing root .env alone and warns when its runtime does not fit the platform', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  const existing = ROOT_TEMPLATE.replace('AI_RUNTIME=cpu-arm64', 'AI_RUNTIME=gpu-amd')
  await writeFile(join(rootDir, '.env'), existing)

  await setup(rootDir, { run: fakeDocker(), ...HOST })

  expect(await readFile(join(rootDir, '.env'), 'utf-8')).toBe(existing)
  expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('AI_RUNTIME=gpu-amd does not match the detected platform'))
  expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('run `pnpm run config AI_RUNTIME cpu-x86-64`'))
  expect(clack.log.success).not.toHaveBeenCalledWith(expect.stringContaining('AI_RUNTIME'))
})

test('setup keeps the template runtime when it already fits, and picks a gpu runtime from the nvidia docker runtime', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  const arm = JSON.stringify({ Architecture: 'aarch64', MemTotal: 17179869184, NCPU: 8, OperatingSystem: 'Docker Desktop', Runtimes: { 'io.containerd.runc.v2': {}, runc: {} } })
  await setup(rootDir, { run: fakeDocker({ info: arm }), ...HOST, arch: 'arm64' })
  expect(parseEnvContent(await readFile(join(rootDir, '.env'), 'utf-8')).AI_RUNTIME).toBe('cpu-arm64')
  expect(clack.log.success).not.toHaveBeenCalledWith(expect.stringContaining('AI_RUNTIME'))
  expect(clack.log.warn).not.toHaveBeenCalled()

  await rm(join(rootDir, '.env'))
  const nvidia = JSON.stringify({ Architecture: 'x86_64', MemTotal: 67353571328, NCPU: 16, OperatingSystem: 'Ubuntu', Runtimes: { 'io.containerd.runc.v2': {}, nvidia: {}, runc: {} } })
  await setup(rootDir, { run: fakeDocker({ info: nvidia }), ...HOST, exec: async (file: string) => file === 'nvidia-smi' ? 'NVIDIA GeForce RTX 4090, 24564, 570.133.07\n' : 'NVIDIA Container Toolkit CLI version 1.20.1\n' })
  expect(parseEnvContent(await readFile(join(rootDir, '.env'), 'utf-8')).AI_RUNTIME).toBe('gpu-nvidia')
  expect(clack.log.success).toHaveBeenCalledWith('AI_RUNTIME=gpu-nvidia (detected)')
})

/** A DGX Spark whose root .env still names the cpu runtime an earlier setup wrote */
const SPARK_LINE = JSON.stringify({ Architecture: 'aarch64', MemTotal: 130660777984, NCPU: 20, OperatingSystem: 'Ubuntu 24.04.3 LTS', Runtimes: { runc: {} }, DiscoveredDevices: [{ Source: 'cdi', ID: 'nvidia.com/gpu=all' }] })
const SPARK_HOST = { ...HOST, arch: 'arm64', exec: async (file: string) => file === 'nvidia-smi' ? 'NVIDIA GB10, [N/A], 580.178.04\n' : 'NVIDIA Container Toolkit CLI version 1.20.1\n' }

test('setup asks on a terminal before it switches an existing root .env to the detected runtime', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  await writeFile(join(rootDir, '.env'), ROOT_TEMPLATE)
  const confirm = vi.mocked(clack.confirm)

  // a no keeps the value and leaves the usual warning
  confirm.mockResolvedValueOnce(false)
  await setup(rootDir, { run: fakeDocker({ info: SPARK_LINE }), ...SPARK_HOST }, { interactive: true })
  expect(confirm).toHaveBeenCalledWith({ message: 'AI_RUNTIME is cpu-arm64, this machine fits gpu-nvidia. Switch to gpu-nvidia?' })
  expect(await readFile(join(rootDir, '.env'), 'utf-8')).toBe(ROOT_TEMPLATE)
  expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('run `pnpm run config AI_RUNTIME gpu-nvidia`'))

  // so does a cancel
  confirm.mockResolvedValueOnce(Symbol('cancel') as never)
  await setup(rootDir, { run: fakeDocker({ info: SPARK_LINE }), ...SPARK_HOST }, { interactive: true })
  expect(await readFile(join(rootDir, '.env'), 'utf-8')).toBe(ROOT_TEMPLATE)

  // a yes writes the runtime and nothing else
  vi.clearAllMocks()
  confirm.mockResolvedValueOnce(true)
  await setup(rootDir, { run: fakeDocker({ info: SPARK_LINE }), ...SPARK_HOST }, { interactive: true })
  expect(await readFile(join(rootDir, '.env'), 'utf-8')).toBe(ROOT_TEMPLATE.replace('AI_RUNTIME=cpu-arm64', 'AI_RUNTIME=gpu-nvidia'))
  expect(clack.log.success).toHaveBeenCalledWith('AI_RUNTIME=gpu-nvidia (detected)')
  expect(clack.log.warn).not.toHaveBeenCalledWith(expect.stringContaining('does not match the detected platform'))

  // nothing left to ask
  vi.clearAllMocks()
  await setup(rootDir, { run: fakeDocker({ info: SPARK_LINE }), ...SPARK_HOST }, { interactive: true })
  expect(confirm).not.toHaveBeenCalled()
})

test('setup does not ask without a terminal, and never offers a runtime that lacks a dependency', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  await writeFile(join(rootDir, '.env'), ROOT_TEMPLATE)

  await setup(rootDir, { run: fakeDocker({ info: SPARK_LINE }), ...SPARK_HOST })
  expect(clack.confirm).not.toHaveBeenCalled()
  expect(await readFile(join(rootDir, '.env'), 'utf-8')).toBe(ROOT_TEMPLATE)
  expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('run `pnpm run config AI_RUNTIME gpu-nvidia`'))

  // the driver is loaded but the toolkit is missing: cpu-arm64 stays the fitting runtime, and the gap is named
  vi.clearAllMocks()
  const driverOnly = { ...SPARK_HOST, exists: async (path: string) => path === '/dev/nvidiactl', exec: async () => Promise.reject(new Error('not installed')) }
  await setup(rootDir, { run: fakeDocker({ info: SPARK_LINE }), ...driverOnly }, { interactive: true })
  expect(clack.confirm).not.toHaveBeenCalled()
  expect(vi.mocked(clack.log.warn).mock.calls.map(call => call[0])).toEqual([expect.stringContaining('Missing nvidia container toolkit for gpu-nvidia')])
})

test('setup favours neither gpu runtime on a machine with an NVIDIA and an AMD gpu', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  const nvidia = JSON.stringify({ Architecture: 'x86_64', MemTotal: 67353571328, NCPU: 16, OperatingSystem: 'Ubuntu', Runtimes: { nvidia: {}, runc: {} } })
  const both = { ...HOST, exists: async (path: string) => path === '/dev/kfd' || path === '/dev/dri', exec: async (file: string) => file === 'nvidia-smi' ? 'NVIDIA GeForce RTX 4090, 24564, 570.133.07\n' : 'NVIDIA Container Toolkit CLI version 1.20.1\n' }

  // a root .env that already names one of the two is left alone, without a question or a warning
  await writeFile(join(rootDir, '.env'), ROOT_TEMPLATE.replace('AI_RUNTIME=cpu-arm64', 'AI_RUNTIME=gpu-amd'))
  await setup(rootDir, { run: fakeDocker({ info: nvidia }), ...both }, { interactive: true })
  expect(clack.confirm).not.toHaveBeenCalled()
  expect(clack.log.warn).not.toHaveBeenCalled()
  expect(parseEnvContent(await readFile(join(rootDir, '.env'), 'utf-8')).AI_RUNTIME).toBe('gpu-amd')

  // a cpu runtime is pointed at both, and setup does not offer one of them
  await writeFile(join(rootDir, '.env'), ROOT_TEMPLATE.replace('AI_RUNTIME=cpu-arm64', 'AI_RUNTIME=cpu-x86-64'))
  await setup(rootDir, { run: fakeDocker({ info: nvidia }), ...both }, { interactive: true })
  expect(clack.confirm).not.toHaveBeenCalled()
  expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('run `pnpm run config AI_RUNTIME` and pick gpu-nvidia or gpu-amd'))

  // a new .env needs one value: the other one is named beside it
  await rm(join(rootDir, '.env'))
  await setup(rootDir, { run: fakeDocker({ info: nvidia }), ...both })
  expect(clack.log.success).toHaveBeenCalledWith('AI_RUNTIME=gpu-nvidia (detected)')
  expect(clack.log.info).toHaveBeenCalledWith('gpu-amd fits this machine as well, pick with `pnpm run config AI_RUNTIME`')
})

test('setup stops before writing anything when docker is down or too old', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  const previousExitCode = process.exitCode
  const down: DockerRunner = async () => {
    throw new Error('Cannot connect to the Docker daemon')
  }

  await setup(rootDir, { run: down, ...HOST })

  await expect(readFile(join(rootDir, '.env'), 'utf-8')).rejects.toThrow()
  expect(clack.log.error).toHaveBeenCalledWith('Docker is not running or not reachable (Cannot connect to the Docker daemon). Start Docker and run `pnpm run setup` again.')
  expect(process.exitCode).toBe(1)

  const calls: string[][] = []
  await setup(rootDir, { run: async (args) => {
    calls.push(args)
    return '20.10.0\n'
  }, ...HOST })

  await expect(readFile(join(rootDir, '.env'), 'utf-8')).rejects.toThrow()
  expect(calls.map(args => args[0])).toEqual(['version'])
  expect(clack.log.error).toHaveBeenCalledWith('Docker 20.10.0 is older than the minimum 25.0.0. Update Docker and run `pnpm run setup` again.')
  process.exitCode = previousExitCode
})

test('setup stops before writing anything when the daemon passes the version check but docker info gives no usable answer', async () => {
  await addTemplate('.', ROOT_TEMPLATE)
  await addTemplate('compose/n8n')
  const previousExitCode = process.exitCode
  const calls: string[][] = []
  const run: DockerRunner = async (args) => {
    calls.push(args)
    if (args[0] === 'version')
      return DAEMON_VERSION
    throw new Error('Cannot connect to the Docker daemon')
  }

  await setup(rootDir, { run, ...HOST })

  await expect(readFile(join(rootDir, '.env'), 'utf-8')).rejects.toThrow()
  await expect(readFile(join(rootDir, 'compose/n8n/.env'), 'utf-8')).rejects.toThrow()
  expect(calls.map(args => args[0])).toEqual(['version', 'info'])
  expect(clack.log.error).toHaveBeenCalledWith(expect.stringContaining('No usable answer from `docker info`'))
  expect(process.exitCode).toBe(1)
  process.exitCode = previousExitCode
})

test('setup does not detect the platform without a root template and never touches a root .env without AI_RUNTIME', async () => {
  await addTemplate('compose/n8n')
  const calls: string[][] = []
  const run: DockerRunner = async (args) => {
    calls.push(args)
    if (args[0] === 'version')
      return DAEMON_VERSION
    return args[1] === 'ls' ? 'n8n-starter-public\nn8n-starter-private\nn8n-starter-socket\n' : X86_LINE
  }

  await setup(rootDir, { run, ...HOST })
  expect(calls.map(args => args[0])).toEqual(['version', 'network'])

  await addTemplate('.', 'KEY=value\n')
  await setup(rootDir, { run, ...HOST })
  expect(await readFile(join(rootDir, '.env'), 'utf-8')).toBe('KEY=value\n')
  expect(calls.map(args => args[0])).toEqual(['version', 'network', 'version', 'info', 'network'])
})
