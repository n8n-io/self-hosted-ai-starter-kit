import type { DockerRunner } from '../src/utils/docker'
import type { HostRunner } from '../src/utils/platform'
import { expect, test } from 'vitest'
import { AMD_GPU_DEVICE, AMD_RENDER_DEVICE, bytesToGb, detectPlatform, DOCKER_INFO_FORMAT, dockerDownWarning, formatPlatform, formatRuntimeCheck, memoryBudget, normaliseArch, recommendedRuntimes, NVIDIA_DRIVER_DEVICE, NVIDIA_SMI_ARGS, parseDockerInfo, parseNvidiaSmi, relevantChecks, runtimeCheckWarnings, runtimeMismatch, suggestRuntime } from '../src/utils/platform'

const GB = 1024 ** 3

/** The line of this repository's development machine (OrbStack on Apple silicon) */
const ORBSTACK = JSON.stringify({ Architecture: 'aarch64', MemTotal: 14709911552, NCPU: 6, OperatingSystem: 'OrbStack', Runtimes: { 'io.containerd.runc.v2': {}, runc: {} } })
/** A Linux workstation with the NVIDIA Container Toolkit */
const NVIDIA = JSON.stringify({ ServerVersion: '29.6.2', Architecture: 'x86_64', MemTotal: 67353571328, NCPU: 16, OperatingSystem: 'Ubuntu 24.04.1 LTS', Runtimes: { 'io.containerd.runc.v2': {}, nvidia: {}, runc: {} } })
/** A DGX Spark: DGX OS ships the CDI spec of the NVIDIA Container Toolkit without registering the nvidia runtime */
const DGX_SPARK = JSON.stringify({ Architecture: 'aarch64', MemTotal: 130660777984, NCPU: 20, OperatingSystem: 'Ubuntu 24.04.3 LTS', Runtimes: { 'io.containerd.runc.v2': {}, runc: {} }, DiscoveredDevices: [{ Source: 'cdi', ID: 'nvidia.com/gpu=0' }, { Source: 'cdi', ID: 'nvidia.com/gpu=all' }] })
/** The same machine before a CDI spec or the nvidia runtime: the driver is loaded, docker passes no gpu */
const DGX_SPARK_NO_TOOLKIT = JSON.stringify({ Architecture: 'aarch64', MemTotal: 130660777984, NCPU: 20, OperatingSystem: 'Ubuntu 24.04.3 LTS', Runtimes: { runc: {} }, DiscoveredDevices: null })

/** Docker Desktop on Windows with WSL 2: the nvidia runtime lives in its VM, the host has no toolkit */
const DOCKER_DESKTOP = JSON.stringify({ Architecture: 'x86_64', MemTotal: 33566629888, NCPU: 12, OperatingSystem: 'Docker Desktop', Runtimes: { nvidia: {}, runc: {} } })

/** No host tool answers: neither `nvidia-smi` nor `nvidia-ctk` is installed */
const noTools: HostRunner = async () => Promise.reject(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))

/** The host tools of a machine with an NVIDIA gpu: `nvidia-smi` prints `smi`, `nvidia-ctk` its version */
function nvidiaTools(smi: string, calls: string[] = []): HostRunner {
  return async (file, args) => {
    calls.push(file)
    if (file === 'nvidia-smi') {
      expect(args).toEqual(NVIDIA_SMI_ARGS)
      return smi
    }
    if (file === 'nvidia-ctk')
      return 'NVIDIA Container Toolkit CLI version 1.20.1\ncommit: dffc40b\n'
    throw new Error(`Unexpected host command: ${file}`)
  }
}

/** What the GB10 of a DGX Spark and a card with its own memory answer */
const SMI_SPARK = 'NVIDIA GB10, [N/A], 580.178.04\n'
const SMI_CARD = 'NVIDIA GeForce RTX 4090, 24564, 570.133.07\n'

const HOST = { arch: 'arm64', os: 'darwin' as const, totalmem: 24 * GB, exists: async () => false, exec: noTools }
/** Both devices the gpu-amd compose services mount */
const rocm = async (path: string) => path === AMD_GPU_DEVICE || path === AMD_RENDER_DEVICE
const LINUX = { arch: 'x64', os: 'linux' as const, totalmem: 64 * GB, exists: async () => false, exec: noTools }
const SPARK = { arch: 'arm64', os: 'linux' as const, totalmem: 128 * GB, exists: async (path: string) => path === NVIDIA_DRIVER_DEVICE, exec: nvidiaTools(SMI_SPARK) }

function fakeInfo(line: string): DockerRunner {
  return async (args) => {
    expect(args).toEqual(['info', '--format', DOCKER_INFO_FORMAT])
    return line
  }
}

test('parses the fields of the docker info document', () => {
  expect(parseDockerInfo(ORBSTACK)).toEqual({ arch: 'aarch64', memory: 14709911552, cpus: 6, os: 'OrbStack', runtimes: ['io.containerd.runc.v2', 'runc'], devices: [] })
  expect(parseDockerInfo(NVIDIA)).toMatchObject({ version: '29.6.2', arch: 'x86_64', cpus: 16, runtimes: ['io.containerd.runc.v2', 'nvidia', 'runc'], devices: [] })
  expect(parseDockerInfo(DGX_SPARK)).toMatchObject({ arch: 'aarch64', cpus: 20, runtimes: ['io.containerd.runc.v2', 'runc'], devices: ['nvidia.com/gpu=0', 'nvidia.com/gpu=all'] })
  // a daemon older than Docker 28.2 has no DiscoveredDevices, a newer one without devices reports null
  expect(parseDockerInfo(DGX_SPARK_NO_TOOLKIT)).toMatchObject({ devices: [] })
  expect(parseDockerInfo('')).toBeUndefined()
  expect(parseDockerInfo('garbage')).toBeUndefined()
  expect(parseDockerInfo('null')).toBeUndefined()
  expect(parseDockerInfo(JSON.stringify({ Architecture: 'aarch64', MemTotal: 'lots', NCPU: 6 }))).toBeUndefined()
})

test('normalises the docker and node architecture names', () => {
  expect(normaliseArch('aarch64')).toBe('arm64')
  expect(normaliseArch('arm64')).toBe('arm64')
  expect(normaliseArch('x86_64')).toBe('x86-64')
  expect(normaliseArch('amd64')).toBe('x86-64')
  expect(normaliseArch('x64')).toBe('x86-64')
  expect(normaliseArch('riscv64')).toBeUndefined()
  expect(bytesToGb(14709911552)).toBe(14)
  expect(bytesToGb(16 * GB)).toBe(16)
})

test('parses the gpus nvidia-smi lists, with or without dedicated memory', () => {
  expect(parseNvidiaSmi(SMI_SPARK)).toEqual([{ name: 'NVIDIA GB10', driver: '580.178.04' }])
  expect(parseNvidiaSmi(`${SMI_CARD}${SMI_CARD}`)).toEqual([
    { name: 'NVIDIA GeForce RTX 4090', memory: 24564, driver: '570.133.07' },
    { name: 'NVIDIA GeForce RTX 4090', memory: 24564, driver: '570.133.07' },
  ])
  expect(parseNvidiaSmi('')).toEqual([])
  expect(parseNvidiaSmi('NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver.\n')).toEqual([])
})

test('reports every runtime with what this machine can do with it', async () => {
  const orbstack = await detectPlatform({ run: fakeInfo(ORBSTACK), ...HOST })
  const spark = await detectPlatform({ run: fakeInfo(DGX_SPARK), ...SPARK })
  const amd = await detectPlatform({ run: fakeInfo(ORBSTACK), ...LINUX, exists: rocm })
  const half = await detectPlatform({ run: fakeInfo(ORBSTACK), ...LINUX, exists: async path => path === AMD_GPU_DEVICE })

  expect(orbstack.runtimes).toEqual([
    { runtime: 'cpu-arm64', present: true, available: true, detail: 'native' },
    { runtime: 'cpu-x86-64', present: false, available: false, detail: 'docker runs arm64, emulation only' },
    { runtime: 'gpu-nvidia', present: false, available: false, detail: 'no nvidia gpu' },
    { runtime: 'gpu-amd', present: false, available: false, detail: 'Linux hosts only' },
  ])
  expect(spark.runtimes.find(status => status.runtime === 'gpu-nvidia')).toEqual({ runtime: 'gpu-nvidia', present: true, available: true, detail: 'cdi' })
  expect(spark.runtimes.find(status => status.runtime === 'gpu-amd')).toMatchObject({ available: false, detail: `no ${AMD_GPU_DEVICE}` })
  expect(amd.runtimes.find(status => status.runtime === 'gpu-amd')).toEqual({ runtime: 'gpu-amd', present: true, available: true, detail: AMD_GPU_DEVICE })
  // a runtime that lacks something it depends on is not available, and so never the suggestion
  expect(half.runtimes.find(status => status.runtime === 'gpu-amd')).toEqual({ runtime: 'gpu-amd', present: true, available: false, detail: 'missing rocm devices' })
  expect(half.runtime).toBe('cpu-arm64')
  // macOS never passes a gpu to docker, whatever the device list says
  expect((await detectPlatform({ run: fakeInfo(ORBSTACK), ...HOST, exists: async () => true })).gpu).toBeUndefined()
})

test('suggests the first available runtime, a gpu before the cpu architecture', async () => {
  const status = (runtime: 'cpu-arm64' | 'cpu-x86-64' | 'gpu-nvidia' | 'gpu-amd', available = true) => ({ runtime, present: available, available, detail: '' })

  expect(suggestRuntime([status('cpu-x86-64'), status('gpu-amd'), status('gpu-nvidia')])).toBe('gpu-nvidia')
  expect(suggestRuntime([status('cpu-x86-64'), status('gpu-amd'), status('gpu-nvidia', false)])).toBe('gpu-amd')
  expect(suggestRuntime([status('cpu-arm64'), status('gpu-nvidia', false)])).toBe('cpu-arm64')
  expect(suggestRuntime([status('cpu-x86-64')])).toBe('cpu-x86-64')
  expect(suggestRuntime([status('cpu-arm64', false)])).toBeUndefined()
  expect(suggestRuntime([])).toBeUndefined()
})

test('detectPlatform reads the daemon and falls back to the host when it cannot', async () => {
  const orbstack = await detectPlatform({ run: fakeInfo(ORBSTACK), ...HOST })
  const nvidia = await detectPlatform({ run: fakeInfo(NVIDIA), ...LINUX, exec: nvidiaTools(SMI_CARD) })
  const down = await detectPlatform({ run: async () => {
    throw new Error('Cannot connect to the Docker daemon')
  }, ...HOST })
  const garbage = await detectPlatform({ run: async () => 'nope', ...LINUX, totalmem: 8 * GB, exists: rocm })

  expect(orbstack).toEqual({
    host: { os: 'darwin', arch: 'arm64', memory: 24 * GB },
    docker: parseDockerInfo(ORBSTACK),
    gpu: undefined,
    gpus: [],
    arch: 'arm64',
    runtime: 'cpu-arm64',
    memory: 14,
    runtimes: expect.any(Array),
    // off Linux the nvidia driver and toolkit are not the host's business, and neither is ROCm
    checks: [
      { runtime: 'gpu-nvidia', name: 'nvidia gpu in docker', ok: false, fix: expect.stringContaining('pick another AI_RUNTIME') },
      { runtime: 'gpu-amd', name: 'rocm devices', ok: false, fix: expect.stringContaining('Linux host only') },
    ],
  })
  expect(nvidia).toMatchObject({ gpu: { vendor: 'nvidia', source: 'runtime' }, arch: 'x86-64', runtime: 'gpu-nvidia', memory: 63 })
  expect(down).toMatchObject({ host: { os: 'darwin', arch: 'arm64', memory: 24 * GB }, docker: undefined, gpu: undefined, arch: 'arm64', runtime: 'cpu-arm64', memory: undefined })
  // the host still tells the architecture and the gpu device
  expect(garbage).toMatchObject({ docker: undefined, gpu: { vendor: 'amd', source: 'device' }, arch: 'x86-64', runtime: 'gpu-amd', memory: undefined })
})

test('reads the gpu of the driver: unified memory on a DGX Spark, the VRAM of a card', async () => {
  const calls: string[] = []
  const spark = await detectPlatform({ run: fakeInfo(DGX_SPARK), ...SPARK, exec: nvidiaTools(SMI_SPARK, calls) })
  const card = await detectPlatform({ run: fakeInfo(NVIDIA), ...LINUX, exec: nvidiaTools(`${SMI_CARD}${SMI_CARD}`) })
  const unreachable = await detectPlatform({ run: fakeInfo(DGX_SPARK_NO_TOOLKIT), ...SPARK })
  const desktop = await detectPlatform({ run: fakeInfo(DOCKER_DESKTOP), ...LINUX, exec: async () => Promise.reject(new Error('the host tools are not consulted')) })

  // the GB10 has no memory of its own: the docker memory is what a model can use
  expect(spark.gpu).toEqual({ vendor: 'nvidia', source: 'cdi', name: 'NVIDIA GB10', driver: '580.178.04', memory: { kind: 'unified', gb: 122 } })
  expect(spark.runtime).toBe('gpu-nvidia')
  // one nvidia-smi run serves the status and the checks
  expect(calls).toEqual(['nvidia-smi', 'nvidia-ctk'])
  expect(card.gpus).toHaveLength(2)
  expect(card.gpu).toEqual({ vendor: 'nvidia', source: 'runtime', name: 'NVIDIA GeForce RTX 4090', driver: '570.133.07', memory: { kind: 'dedicated', gb: 24 } })
  // a gpu docker cannot pass is listed, but it is not the gpu of the platform
  expect(unreachable.gpu).toBeUndefined()
  expect(unreachable.gpus).toEqual([{ vendor: 'nvidia', name: 'NVIDIA GB10', driver: '580.178.04', memory: { kind: 'unified', gb: 122 } }])
  expect(unreachable.runtime).toBe('cpu-arm64')
  expect(unreachable.runtimes.find(status => status.runtime === 'gpu-nvidia')).toEqual({ runtime: 'gpu-nvidia', present: true, available: false, detail: 'docker cannot pass the gpu' })
  // the VM of Docker Desktop and a daemon on another machine bring their own driver: the gpu is known by its source alone
  expect(desktop).toMatchObject({ gpu: { vendor: 'nvidia', source: 'runtime' }, gpus: [{ vendor: 'nvidia', source: 'runtime' }], runtime: 'gpu-nvidia' })
  const remote = await detectPlatform({ run: fakeInfo(JSON.stringify({ ...JSON.parse(NVIDIA), Name: 'gpu-box' })), ...LINUX, hostname: 'laptop', exec: async () => Promise.reject(new Error('the host tools are not consulted')) })
  expect(remote).toMatchObject({ gpu: { vendor: 'nvidia', source: 'runtime' }, runtime: 'gpu-nvidia', checks: [expect.objectContaining({ name: 'nvidia gpu in docker', ok: true }), expect.anything()] })
  // the same daemon on this very host is asked for its driver, and without one the runtime is not usable
  const local = await detectPlatform({ run: fakeInfo(JSON.stringify({ ...JSON.parse(NVIDIA), Name: 'laptop' })), ...LINUX, hostname: 'laptop' })
  expect(local).toMatchObject({ runtime: 'cpu-x86-64', runtimes: expect.arrayContaining([{ runtime: 'gpu-nvidia', present: true, available: false, detail: 'missing nvidia driver, nvidia container toolkit' }]) })

  expect(memoryBudget(spark, 'gpu-nvidia')).toEqual({ memory: 122, kind: 'unified' })
  expect(memoryBudget(card, 'gpu-nvidia')).toEqual({ memory: 24, kind: 'dedicated' })
  expect(memoryBudget(card, 'cpu-x86-64')).toEqual({ memory: 63, kind: 'docker' })
  // nothing to compare with: the driver told nothing, the gpu is not usable, or it is another vendor's runtime
  expect(memoryBudget(desktop, 'gpu-nvidia')).toEqual({})
  expect(memoryBudget(unreachable, 'gpu-nvidia')).toEqual({})
  expect(memoryBudget(spark, 'gpu-amd')).toEqual({})
})

test('checks what a runtime depends on, and which checks matter on this machine', async () => {
  const spark = await detectPlatform({ run: fakeInfo(DGX_SPARK), ...SPARK })
  const unreachable = await detectPlatform({ run: fakeInfo(DGX_SPARK_NO_TOOLKIT), ...SPARK, exec: nvidiaTools(SMI_SPARK) })
  const bare = await detectPlatform({ run: fakeInfo(DGX_SPARK_NO_TOOLKIT), ...SPARK, exec: noTools })
  const plain = await detectPlatform({ run: fakeInfo(ORBSTACK), ...LINUX })
  const desktop = await detectPlatform({ run: fakeInfo(DOCKER_DESKTOP), ...LINUX })
  const amd = await detectPlatform({ run: fakeInfo(ORBSTACK), ...LINUX, exists: rocm })

  expect(relevantChecks(spark).map(formatRuntimeCheck)).toEqual([
    'Found nvidia driver 580.178.04 (NVIDIA GB10)',
    'Found nvidia container toolkit 1.20.1',
    'Found nvidia gpu in docker (cdi device)',
  ])
  expect(runtimeCheckWarnings(spark, 'gpu-nvidia')).toEqual([])

  // the driver is loaded and the toolkit installed, but docker was never told: the fix names the commands
  expect(runtimeCheckWarnings(unreachable)).toEqual([expect.stringMatching(/^Missing nvidia gpu in docker for gpu-nvidia: run `sudo nvidia-ctk cdi generate/)])
  // the device of the driver alone still counts as a loaded driver, the toolkit is what is missing
  expect(relevantChecks(bare).map(({ name, ok }) => ({ name, ok }))).toEqual([
    { name: 'nvidia driver', ok: true },
    { name: 'nvidia container toolkit', ok: false },
    { name: 'nvidia gpu in docker', ok: false },
  ])
  expect(runtimeCheckWarnings(bare)[0]).toContain('install it and check that `nvidia-ctk --version` answers')

  // a machine without the hardware is not bothered, unless the runtime is the configured one
  expect(relevantChecks(plain)).toEqual([])
  expect(relevantChecks(plain, 'cpu-x86-64')).toEqual([])
  expect(relevantChecks(plain, 'gpu-nvidia').map(({ name, ok, required }) => ({ name, ok, required }))).toEqual([
    { name: 'nvidia driver', ok: false, required: true },
    { name: 'nvidia container toolkit', ok: false, required: true },
    { name: 'nvidia gpu in docker', ok: false, required: true },
  ])
  expect(runtimeCheckWarnings(plain, 'gpu-amd')).toEqual([`Missing rocm devices for gpu-amd: ${AMD_GPU_DEVICE} and ${AMD_RENDER_DEVICE} not found, install the AMD gpu driver with ROCm support`])
  expect(relevantChecks(amd).map(formatRuntimeCheck)).toEqual([`Found rocm devices ${AMD_GPU_DEVICE} and ${AMD_RENDER_DEVICE}`])

  // Docker Desktop brings driver and toolkit in its VM: only the daemon is asked
  expect(relevantChecks(desktop, 'gpu-nvidia').map(formatRuntimeCheck)).toEqual(['Found nvidia gpu in docker (nvidia runtime)'])
})

test('formats the platform in one line and names the mismatch with its fix', async () => {
  const orbstack = await detectPlatform({ run: fakeInfo(ORBSTACK), ...HOST })
  const nvidia = await detectPlatform({ run: fakeInfo(DOCKER_DESKTOP), ...LINUX })
  const down = await detectPlatform({ run: async () => {
    throw new Error('down')
  }, ...HOST })

  expect(formatPlatform(orbstack)).toBe('docker aarch64, 6 cpus, 14 GB memory (OrbStack), host darwin/arm64 24 GB, no gpu')
  expect(formatPlatform(nvidia)).toBe('docker x86_64, 12 cpus, 31 GB memory (Docker Desktop), host linux/x64 64 GB, nvidia gpu (runtime)')
  expect(formatPlatform(down)).toBe('no docker info, host darwin/arm64 24 GB, no gpu')
  expect(formatPlatform(await detectPlatform({ run: fakeInfo(DGX_SPARK), ...SPARK })))
    .toBe('docker aarch64, 20 cpus, 122 GB memory (Ubuntu 24.04.3 LTS), host linux/arm64 128 GB, nvidia gpu (cdi): NVIDIA GB10, 122 GB unified memory')
  expect(formatPlatform(await detectPlatform({ run: fakeInfo(NVIDIA), ...LINUX, exec: nvidiaTools(SMI_CARD) })))
    .toContain('nvidia gpu (runtime): NVIDIA GeForce RTX 4090, 24 GB VRAM')
  expect(formatPlatform(await detectPlatform({ run: fakeInfo(ORBSTACK), ...LINUX, exists: rocm }))).toContain('host linux/x64 64 GB, amd gpu')
  expect(dockerDownWarning(orbstack)).toBeUndefined()
  expect(dockerDownWarning(down)).toContain('No usable answer from `docker info`')
  // a daemon that answered with a line parseDockerInfo rejects gets the same warning, worded to fit it
  expect(dockerDownWarning(await detectPlatform({ run: async () => 'nope', ...HOST }))).toContain('printed something unexpected')

  expect(runtimeMismatch(orbstack, 'cpu-arm64')).toBeUndefined()
  expect(runtimeMismatch(orbstack, 'cpu-x86-64')).toBe('AI_RUNTIME=cpu-x86-64 does not match the detected platform, run `pnpm run config AI_RUNTIME cpu-arm64`')
  expect(runtimeMismatch(nvidia, 'cpu-x86-64')).toContain('run `pnpm run config AI_RUNTIME gpu-nvidia`')
  // nothing suggested, nothing to warn about
  expect(runtimeMismatch({ ...orbstack, runtime: undefined }, 'gpu-amd')).toBeUndefined()
})

test('recommends every usable gpu runtime and favours none of them', async () => {
  const cpu = await detectPlatform({ run: fakeInfo(ORBSTACK), ...HOST })
  const spark = await detectPlatform({ run: fakeInfo(DGX_SPARK), ...SPARK })
  // an NVIDIA card and an AMD card in one Linux machine
  const both = await detectPlatform({ run: fakeInfo(NVIDIA), ...LINUX, exists: rocm, exec: nvidiaTools(SMI_CARD) })

  expect(recommendedRuntimes(cpu)).toEqual([])
  expect(recommendedRuntimes(spark)).toEqual(['gpu-nvidia'])
  expect(recommendedRuntimes(both)).toEqual(['gpu-nvidia', 'gpu-amd'])

  // either gpu runtime fits such a machine: neither is warned about
  expect(runtimeMismatch(both, 'gpu-nvidia')).toBeUndefined()
  expect(runtimeMismatch(both, 'gpu-amd')).toBeUndefined()
  // and a cpu runtime is pointed at both, not at one of them
  expect(runtimeMismatch(both, 'cpu-x86-64')).toBe('AI_RUNTIME=cpu-x86-64 does not match the detected platform, run `pnpm run config AI_RUNTIME` and pick gpu-nvidia or gpu-amd')
  expect(runtimeMismatch(spark, 'cpu-arm64')).toBe('AI_RUNTIME=cpu-arm64 does not match the detected platform, run `pnpm run config AI_RUNTIME gpu-nvidia`')
})
