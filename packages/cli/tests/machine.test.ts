import type { DockerRunner } from '../src/utils/docker'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { machine, MACHINE_SUBCOMMANDS, machineInfo } from '../src/commands/machine'
import { machineInfoSchema } from '../src/schemas/machine'
import { AI_RUNTIMES } from '../src/schemas/config'
import { detectPlatform, DOCKER_INFO_FORMAT } from '../src/utils/platform'

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  log: { success: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), message: vi.fn() },
}))

const clack = await import('@clack/prompts')
const GB = 1024 ** 3

/** A DGX Spark: the daemon discovered the CDI devices, one of them named after the uuid of the gpu */
const SPARK_INFO = JSON.stringify({
  ServerVersion: '29.6.2',
  Name: 'spark',
  Architecture: 'aarch64',
  MemTotal: 130660777984,
  NCPU: 20,
  OperatingSystem: 'Ubuntu 24.04.5 LTS',
  Runtimes: { 'io.containerd.runc.v2': {}, 'runc': {} },
  DiscoveredDevices: [{ Source: 'cdi', ID: 'nvidia.com/gpu=0' }, { Source: 'cdi', ID: 'nvidia.com/gpu=GPU-e8a5cd40-7401-847c-a56e-3f8fcbda045f' }, { Source: 'cdi', ID: 'nvidia.com/gpu=all' }],
})

function fakeInfo(info: string): DockerRunner {
  return async (args) => {
    expect(args).toEqual(['info', '--format', DOCKER_INFO_FORMAT])
    return info
  }
}

const SPARK = {
  run: fakeInfo(SPARK_INFO),
  arch: 'arm64',
  os: 'linux' as const,
  totalmem: 122 * GB,
  hostname: 'spark',
  exists: async (path: string) => path === '/dev/nvidiactl',
  exec: async (file: string) => file === 'nvidia-smi' ? 'NVIDIA GB10, [N/A], 580.178.04\n' : 'NVIDIA Container Toolkit CLI version 1.20.1\n',
  cpus: { count: 20 },
}

/** An Apple silicon laptop whose daemon does not answer */
const DOWN = {
  run: (async () => {
    throw new Error('Cannot connect to the Docker daemon')
  }) as DockerRunner,
  arch: 'arm64',
  os: 'darwin' as const,
  totalmem: 24 * GB,
  hostname: 'laptop',
  exists: async () => false,
  exec: async () => Promise.reject(new Error('not installed')),
  cpus: { count: 10, model: 'Apple M4' },
}

let logSpy: ReturnType<typeof vi.spyOn>
let previousExitCode: typeof process.exitCode

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  previousExitCode = process.exitCode
  vi.clearAllMocks()
})

afterEach(() => {
  logSpy.mockRestore()
  process.exitCode = previousExitCode
})

test('machine info --json prints one document: host, docker, gpus and every runtime with its checks', async () => {
  await machine(['info'], { json: true }, SPARK)

  expect(logSpy).toHaveBeenCalledTimes(1)
  const info = machineInfoSchema.parse(JSON.parse(logSpy.mock.calls[0]![0] as string))
  expect(info).toEqual({
    host: { os: 'linux', arch: 'arm64', cpus: 20, memoryGb: 122 },
    // the device named after the uuid of the gpu is left out, and so is the hostname of the daemon
    docker: { version: '29.6.2', arch: 'aarch64', cpus: 20, memoryGb: 122, os: 'Ubuntu 24.04.5 LTS', runtimes: ['io.containerd.runc.v2', 'runc'], devices: ['nvidia.com/gpu=0', 'nvidia.com/gpu=all'] },
    gpus: [{ vendor: 'nvidia', name: 'NVIDIA GB10', driver: '580.178.04', docker: 'cdi', memory: { kind: 'unified', gb: 122 } }],
    runtimes: [
      { runtime: 'cpu-arm64', present: true, available: true, detail: 'native', checks: [] },
      { runtime: 'cpu-x86-64', present: false, available: false, detail: 'docker runs arm64, emulation only', checks: [] },
      { runtime: 'gpu-nvidia', present: true, available: true, detail: 'cdi', checks: [
        { name: 'nvidia driver', ok: true, found: '580.178.04 (NVIDIA GB10)' },
        { name: 'nvidia container toolkit', ok: true, found: '1.20.1' },
        { name: 'nvidia gpu in docker', ok: true, found: '(cdi device)' },
      ] },
      { runtime: 'gpu-amd', present: false, available: false, detail: 'no /dev/kfd', checks: [
        { name: 'rocm devices', ok: false, fix: '/dev/kfd and /dev/dri not found, install the AMD gpu driver with ROCm support' },
      ] },
    ],
    runtime: 'gpu-nvidia',
  })
  expect(info.runtimes.map(status => status.runtime)).toEqual([...AI_RUNTIMES])
  expect(JSON.stringify(info)).not.toContain('spark')
  expect(clack.log.info).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(previousExitCode)
})

test('machine info prints the same as blocks of key=value lines, with the checks of the hardware that is there', async () => {
  await machine(['info'], {}, SPARK)

  expect(logSpy).toHaveBeenCalledTimes(1)
  expect(stripVTControlCharacters(logSpy.mock.calls[0]![0] as string)).toBe([
    'host\nos=linux\narch=arm64\ncpus=20\nmemory=122 GB',
    'docker\nversion=29.6.2\narch=aarch64\ncpus=20\nmemory=122 GB\nos=Ubuntu 24.04.5 LTS\nruntimes=io.containerd.runc.v2,runc\ndevices=nvidia.com/gpu=0,nvidia.com/gpu=all',
    'gpu\nvendor=nvidia\nname=NVIDIA GB10\ndriver=580.178.04\ndocker=cdi\nmemory=122 GB unified memory',
    'runtimes\ncpu-arm64=detected (native)\ncpu-x86-64=unavailable (docker runs arm64, emulation only)\ngpu-nvidia=detected (cdi), recommended\ngpu-amd=unavailable (no /dev/kfd)',
    'checks\nnvidia driver=ok 580.178.04 (NVIDIA GB10)\nnvidia container toolkit=ok 1.20.1\nnvidia gpu in docker=ok (cdi device)',
  ].join('\n\n'))
})

test('machine info answers without docker: the daemon is part of the answer, not a failure', async () => {
  await machine(['info'], { json: true }, DOWN)

  const info = machineInfoSchema.parse(JSON.parse(logSpy.mock.calls[0]![0] as string))
  expect(info).toMatchObject({ host: { os: 'darwin', arch: 'arm64', cpus: 10, cpuModel: 'Apple M4', memoryGb: 24 }, docker: null, gpus: [], runtime: 'cpu-arm64' })
  expect(process.exitCode).toBe(previousExitCode)

  logSpy.mockClear()
  await machine(['info'], {}, DOWN)
  const text = stripVTControlCharacters(logSpy.mock.calls[0]![0] as string)
  expect(text).toContain('host\nos=darwin\narch=arm64\ncpus=10\ncpu=Apple M4\nmemory=24 GB\n\ndocker\nstatus=no usable answer from `docker info`\n\nruntimes\ncpu-arm64=detected (native)\n')
  expect(text).not.toContain('checks')
})

test('machineInfo lists a gpu docker cannot pass, and names what its runtime is missing', async () => {
  const unreachable = JSON.stringify({ ...JSON.parse(SPARK_INFO), DiscoveredDevices: null })
  const platform = await detectPlatform({ ...SPARK, run: fakeInfo(unreachable) })
  const info = machineInfo(platform, SPARK.cpus)

  expect(info.gpus).toEqual([{ vendor: 'nvidia', name: 'NVIDIA GB10', driver: '580.178.04', docker: null, memory: { kind: 'unified', gb: 122 } }])
  expect(info.runtime).toBe('cpu-arm64')
  expect(info.runtimes.find(status => status.runtime === 'gpu-nvidia')).toMatchObject({
    present: true,
    available: false,
    detail: 'docker cannot pass the gpu',
    checks: [{ ok: true }, { ok: true }, { name: 'nvidia gpu in docker', ok: false, fix: expect.stringContaining('sudo nvidia-ctk cdi generate') }],
  })
})

test('machine fails on a missing or unknown sub-command without detecting anything', async () => {
  const run = vi.fn()

  await machine([], {}, { ...SPARK, run })
  expect(clack.log.error).toHaveBeenCalledWith('Missing sub-command for machine. Expected one of: info')
  await machine(['doctor'], {}, { ...SPARK, run })
  expect(clack.log.error).toHaveBeenCalledWith('Unknown sub-command "doctor" for machine. Expected one of: info')

  expect(process.exitCode).toBe(1)
  expect(run).not.toHaveBeenCalled()
  expect(logSpy).not.toHaveBeenCalled()
})

test('machine stays a read-only description: one sub-command, no .env, and the Tiltfile does not read it', async () => {
  // facts only, and no sub-command that changes the machine: a fix needs sudo, so a failed check prints its command
  expect([...MACHINE_SUBCOMMANDS]).toEqual(['info'])
  const source = await readFile(fileURLToPath(new URL('../src/commands/machine.ts', import.meta.url)), 'utf-8')
  expect(source).not.toMatch(/readRootConfig|parseEnvContent|writeFile/)

  // `verify --json` is the only gate of the Tiltfile (see ../../../SPEC.md)
  const tiltfile = await readFile(fileURLToPath(new URL('../../../Tiltfile', import.meta.url)), 'utf-8')
  expect(tiltfile).toContain('verify --json')
  expect(tiltfile).not.toMatch(/\bmachine\b/)
})
