import type { MachineInfo } from '../schemas/machine'
import type { Platform, PlatformOptions } from '../utils/platform'
import { cpus as hostCpus } from 'node:os'
import { machineInfoSchema } from '../schemas/machine'
import { keyValue } from '../utils/format'
import { logger } from '../utils/logger'
import { bytesToGb, detectPlatform, formatGpuMemory, recommendedRuntimes, relevantChecks } from '../utils/platform'

export const MACHINE_SUBCOMMANDS = ['info'] as const

/** The cpus of the host as node reports them; arm64 Linux reports no model name */
export interface HostCpus {
  count: number
  model?: string
}

export interface MachineProbeOptions extends PlatformOptions {
  /** The cpus to report instead of the running machine's (tests) */
  cpus?: HostCpus
}

/** A CDI device id that carries the uuid of a gpu (`nvidia.com/gpu=GPU-e8a5…`), which identifies the machine */
const GPU_UUID_DEVICE = /=GPU-/

function readHostCpus(): HostCpus {
  const cpus = hostCpus()
  const model = cpus[0]?.model.trim()
  return { count: cpus.length, ...(model === undefined || model === '' || model === 'unknown' ? {} : { model }) }
}

/** The platform as the document of `machine info` (see ../schemas/machine.ts) */
export function machineInfo(platform: Platform, cpus: HostCpus): MachineInfo {
  const { host, docker } = platform
  return machineInfoSchema.parse({
    host: {
      os: host.os,
      arch: host.arch,
      cpus: cpus.count,
      ...(cpus.model === undefined ? {} : { cpuModel: cpus.model }),
      memoryGb: bytesToGb(host.memory),
    },
    docker: docker === undefined
      ? null
      : {
          ...(docker.version === undefined ? {} : { version: docker.version }),
          arch: docker.arch,
          cpus: docker.cpus,
          memoryGb: bytesToGb(docker.memory),
          os: docker.os,
          runtimes: docker.runtimes,
          devices: docker.devices.filter(id => !GPU_UUID_DEVICE.test(id)),
        },
    gpus: platform.gpus.map(({ vendor, source, name, driver, memory }) => ({
      vendor,
      ...(name === undefined ? {} : { name }),
      ...(driver === undefined ? {} : { driver }),
      docker: source ?? null,
      ...(memory === undefined ? {} : { memory }),
    })),
    runtimes: platform.runtimes.map(status => ({
      ...status,
      checks: platform.checks.filter(check => check.runtime === status.runtime).map(({ name, ok, found, fix }) => ({
        name,
        ok,
        ...(found === undefined ? {} : { found }),
        // the fix of a passed check is nobody's business
        ...(fix === undefined || ok ? {} : { fix }),
      })),
    })),
    runtime: platform.runtime ?? null,
  })
}

function block(title: string, lines: [key: string, value: string | number | undefined][]): string {
  return [title, ...lines.flatMap(([key, value]) => value === undefined ? [] : [keyValue(key, String(value))])].join('\n')
}

/**
 * The document as text: one block per part (a title and `key=value` lines, as `models read` prints its
 * records). A runtime this machine can run reads `detected`, every gpu runtime among them `recommended` too,
 * as in the AI_RUNTIME prompt. The checks are those of the runtimes whose hardware is present, the ones that say something
 * about this machine; `--json` carries them all.
 */
export function formatMachineInfo(info: MachineInfo, platform: Platform): string {
  const { host, docker } = info
  const checks = relevantChecks(platform)
  const recommended = recommendedRuntimes(platform)
  return [
    block('host', [['os', host.os], ['arch', host.arch], ['cpus', host.cpus], ['cpu', host.cpuModel], ['memory', `${host.memoryGb} GB`]]),
    docker === null
      ? block('docker', [['status', 'no usable answer from `docker info`']])
      : block('docker', [['version', docker.version], ['arch', docker.arch], ['cpus', docker.cpus], ['memory', `${docker.memoryGb} GB`], ['os', docker.os], ['runtimes', docker.runtimes.join(',')], ['devices', docker.devices.length === 0 ? undefined : docker.devices.join(',')]]),
    ...info.gpus.map(gpu => block('gpu', [['vendor', gpu.vendor], ['name', gpu.name], ['driver', gpu.driver], ['docker', gpu.docker ?? 'not passed to containers'], ['memory', gpu.memory === undefined ? undefined : formatGpuMemory(gpu.memory)]])),
    block('runtimes', info.runtimes.map(({ runtime, available, detail }) => [runtime, `${available ? 'detected' : 'unavailable'} (${detail})${recommended.includes(runtime) ? ', recommended' : ''}`])),
    ...(checks.length === 0 ? [] : [block('checks', checks.map(({ name, ok, found, fix }) => [name, ok ? `ok${found === undefined ? '' : ` ${found}`}` : `missing${fix === undefined ? '' : `: ${fix}`}`]))]),
  ].join('\n\n')
}

/**
 * `machine info [--json]`: what the machine is (host, docker daemon, gpus) and what every AI_RUNTIME could do on
 * it, on stdout and nothing else. It reads no .env and changes nothing; a daemon that does not answer is part of
 * the answer (`docker: null`), not a failure.
 */
export async function machine([subcommand]: string[] = [], { json = false }: { json?: boolean } = {}, { cpus = readHostCpus(), ...options }: MachineProbeOptions = {}) {
  if (subcommand !== 'info') {
    logger.error(`${subcommand === undefined ? 'Missing' : 'Unknown'} sub-command${subcommand === undefined ? '' : ` "${subcommand}"`} for machine. Expected one of: ${MACHINE_SUBCOMMANDS.join(', ')}`)
    process.exitCode = 1
    return
  }
  const platform = await detectPlatform(options)
  const info = machineInfo(platform, cpus)
  console.log(json ? JSON.stringify(info, null, 2) : formatMachineInfo(info, platform))
}
