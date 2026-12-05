import type { AiRuntime } from '../../schemas/config'
import type { DockerInfo, GpuInfo, MemoryBudget, Platform, PlatformOptions, ProbeContext, RuntimeCheck, RuntimeProbe, RuntimeStatus } from './types'
import { arch as hostArch, hostname as hostName, platform as hostOs, totalmem } from 'node:os'
import { AI_RUNTIMES } from '../../schemas/config'
import { runDocker } from '../docker'
import { runCommand } from '../format'
import { logger } from '../logger'
import { DOCKER_INFO_FORMAT, isDockerDesktop, parseDockerInfo } from './docker'
import { bytesToGb, fileExists, normaliseArch, runHost } from './host'
import { cpuProbe } from './runtimes/cpu'
import { amdProbe } from './runtimes/gpu-amd'
import { nvidiaProbe } from './runtimes/gpu-nvidia'

export { DOCKER_INFO_FORMAT, isDockerDesktop, parseDockerInfo } from './docker'
export { bytesToGb, normaliseArch } from './host'
export { AMD_GPU_DEVICE, AMD_RENDER_DEVICE } from './runtimes/gpu-amd'
export { NVIDIA_DRIVER_DEVICE, NVIDIA_SMI_ARGS, nvidiaSource, parseNvidiaSmi } from './runtimes/gpu-nvidia'
export type * from './types'

/**
 * One probe per runtime family (see ./runtimes), in the order of the suggestion: a gpu docker can use wins over
 * the cpu architecture. Between two usable gpus the order is a tie-break only, for the one value a new root
 * .env needs: neither is preferred, both are recommended (see recommendedRuntimes).
 */
export const RUNTIME_PROBES: readonly RuntimeProbe[] = [nvidiaProbe, amdProbe, cpuProbe]

/**
 * The runtime of the platform: the first available one in the order of the probes, so one that docker can run
 * and that lacks nothing it depends on; nothing for an unknown architecture
 */
export function suggestRuntime(statuses: RuntimeStatus[]): AiRuntime | undefined {
  for (const runtime of RUNTIME_PROBES.flatMap(probe => probe.runtimes)) {
    if (statuses.some(status => status.runtime === runtime && status.available))
      return runtime
  }
  return undefined
}

/**
 * The platform the stack would run on. Never throws: without a reachable daemon the host architecture
 * stands in for the suggestion and the docker figures are absent.
 */
export async function detectPlatform({ run = runDocker, arch = hostArch(), os = hostOs(), totalmem: hostMemory = totalmem(), exists = fileExists, hostname = hostName(), exec = runHost }: PlatformOptions = {}): Promise<Platform> {
  let docker: DockerInfo | undefined
  try {
    docker = parseDockerInfo(await run(['info', '--format', DOCKER_INFO_FORMAT]))
  } catch (error) {
    logger.debug(`docker info failed: ${((error as Error).message ?? String(error)).split('\n')[0]}`)
  }
  const normalised = normaliseArch(docker?.arch ?? arch)
  // a daemon that names another machine (a remote one, the VM of Docker Desktop) uses that machine's gpu stack
  const hostTools = os === 'linux' && !isDockerDesktop(docker) && (docker?.name === undefined || docker.name === hostname)
  const context: ProbeContext = { docker, os, arch: normalised, hostTools, exists, exec }

  const statuses: RuntimeStatus[] = []
  const gpus: GpuInfo[] = []
  const checks: RuntimeCheck[] = []
  for (const probe of RUNTIME_PROBES) {
    const detection = await probe.detect(context)
    const probed = await probe.checks(context)
    // docker may be able to pass a gpu whose driver does not answer: a runtime with a failed check is not usable
    statuses.push(...detection.statuses.map((status) => {
      const missing = probed.filter(check => check.runtime === status.runtime && !check.ok).map(check => check.name)
      return status.available && missing.length > 0 ? { ...status, available: false, detail: `missing ${missing.join(', ')}` } : status
    }))
    gpus.push(...detection.gpus ?? [])
    checks.push(...probed)
  }

  return {
    host: { os, arch, memory: hostMemory },
    docker,
    // the gpu docker can use; one it cannot pass to a container is listed in `gpus` only
    gpu: gpus.find(gpu => gpu.source !== undefined),
    gpus,
    arch: normalised,
    runtime: suggestRuntime(statuses),
    memory: docker === undefined ? undefined : bytesToGb(docker.memory),
    runtimes: AI_RUNTIMES.map(runtime => statuses.find(status => status.runtime === runtime)!),
    checks,
  }
}

/** `122 GB unified memory` or `24 GB VRAM` */
export function formatGpuMemory({ kind, gb }: NonNullable<GpuInfo['memory']>): string {
  return kind === 'unified' ? `${gb} GB unified memory` : `${gb} GB VRAM`
}

/** `nvidia gpu (cdi): NVIDIA GB10, 122 GB unified memory`; the source and the facts only when they are known */
function formatGpu({ vendor, source, name, memory }: GpuInfo): string {
  const facts = [name, memory !== undefined && formatGpuMemory(memory)].filter(Boolean).join(', ')
  return `${vendor} gpu${source === 'runtime' || source === 'cdi' ? ` (${source})` : ''}${facts === '' ? '' : `: ${facts}`}`
}

/**
 * One line: `docker aarch64, 6 cpus, 14 GB memory (OrbStack), host darwin/arm64 24 GB, no gpu`; an nvidia gpu
 * names how the daemon passes it and what the driver tells about it,
 * `nvidia gpu (cdi): NVIDIA GB10, 122 GB unified memory`
 */
export function formatPlatform({ host, docker, gpu, memory }: Platform): string {
  return [
    docker === undefined ? 'no docker info' : `docker ${docker.arch}, ${docker.cpus} cpus, ${memory} GB memory (${docker.os})`,
    `host ${host.os}/${host.arch} ${bytesToGb(host.memory)} GB`,
    gpu === undefined ? 'no gpu' : formatGpu(gpu),
  ].join(', ')
}

/**
 * The warning for a detection without the daemon's answer, whether `docker info` failed (docker down or
 * unreachable) or printed a line parseDockerInfo rejects: the host stands in, so the docker memory and the
 * nvidia runtime are unknown and the suggestion may be wrong; nothing when the daemon answered
 */
export function dockerDownWarning(platform: Platform): string | undefined {
  if (platform.docker !== undefined)
    return undefined
  return 'No usable answer from `docker info` (Docker is not running, not reachable, or printed something unexpected): the detection falls back to the host, without the docker memory or an nvidia gpu. Check that Docker is running and `docker info` works.'
}

/**
 * The warning for an AI_RUNTIME that is not the one the platform suggests, naming the config command that
 * sets it; nothing when they agree or nothing was suggested. On a machine with several usable gpus any of
 * their runtimes agrees, and the warning names them all instead of one. A warning only: cpu-x86-64 on Apple
 * silicon (emulation) and a cpu runtime on a gpu machine are legitimate choices (see ../../../../../SPEC.md).
 */
export function runtimeMismatch(platform: Pick<Platform, 'runtime' | 'runtimes'>, current: AiRuntime): string | undefined {
  const recommended = recommendedRuntimes(platform)
  if (platform.runtime === undefined || platform.runtime === current || recommended.includes(current))
    return undefined
  if (recommended.length > 1)
    return `AI_RUNTIME=${current} does not match the detected platform, run ${runCommand('config AI_RUNTIME')} and pick ${recommended.join(' or ')}`
  return `AI_RUNTIME=${current} does not match the detected platform, run ${runCommand(`config AI_RUNTIME ${platform.runtime}`)}`
}

/**
 * The runtimes to recommend over the other detected ones: every gpu runtime this machine can run, since a
 * gpu beats the cpu runtime of the same machine. No gpu runtime is preferred over another, so a machine with
 * an NVIDIA and an AMD gpu recommends both; a machine without a usable gpu has nothing to recommend.
 */
export function recommendedRuntimes({ runtimes }: Pick<Platform, 'runtimes'>): AiRuntime[] {
  return runtimes.filter(status => status.available && status.runtime.startsWith('gpu-')).map(status => status.runtime)
}

export interface RelevantCheck extends RuntimeCheck {
  /** The check belongs to the configured AI_RUNTIME: the stack cannot start its models without it */
  required: boolean
}

/**
 * The dependency checks that matter on this machine: those of the configured AI_RUNTIME, which are required,
 * and those of a runtime whose hardware is present, where a failed one explains why the runtime is not usable
 */
export function relevantChecks(platform: Platform, configured?: AiRuntime): RelevantCheck[] {
  return platform.checks
    .map(check => ({ ...check, required: check.runtime === configured }))
    .filter(check => check.required || platform.runtimes.some(status => status.runtime === check.runtime && status.present))
}

/** `Found nvidia container toolkit 1.20.1`, or `Missing nvidia container toolkit for gpu-nvidia: <fix>` */
export function formatRuntimeCheck({ runtime, name, ok, found, fix }: RuntimeCheck): string {
  if (ok)
    return `Found ${name}${found === undefined ? '' : ` ${found}`}`
  return `Missing ${name} for ${runtime}${fix === undefined ? '' : `: ${fix}`}`
}

/** The failed relevant checks as lines, for the commands that only warn about them */
export function runtimeCheckWarnings(platform: Platform, configured?: AiRuntime): string[] {
  return relevantChecks(platform, configured).filter(check => !check.ok).map(formatRuntimeCheck)
}

/**
 * The memory the estimates of the model catalogue compare with on `runtime`: the docker memory on a cpu
 * runtime, the memory of the gpu on gpu-nvidia when the driver told it, nothing otherwise
 */
export function memoryBudget(platform: Platform, runtime: AiRuntime): MemoryBudget {
  if (!runtime.startsWith('gpu-'))
    return platform.memory === undefined ? {} : { memory: platform.memory, kind: 'docker' }
  const gpu = platform.gpus.find(gpu => `gpu-${gpu.vendor}` === runtime && gpu.source !== undefined)
  return gpu?.memory === undefined ? {} : { memory: gpu.memory.gb, kind: gpu.memory.kind }
}
