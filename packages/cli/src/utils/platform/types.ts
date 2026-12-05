import type { AiRuntime } from '../../schemas/config'
import type { DockerOptions } from '../docker'

/** `docker info` as the CLI reads it (see ./docker.ts) */
export interface DockerInfo {
  /** The daemon version (`29.6.2`); absent when the daemon does not report one */
  version?: string
  /** The hostname of the machine the daemon runs on: the host's own on native Linux, `docker-desktop` in its VM */
  name?: string
  arch: string
  /** Bytes */
  memory: number
  cpus: number
  os: string
  runtimes: string[]
  /** The ids of the discovered devices (CDI); empty on a daemon older than Docker 28.2 */
  devices: string[]
}

export type Arch = 'arm64' | 'x86-64'
export type GpuVendor = 'nvidia' | 'amd'

/**
 * The memory a model on the gpu can use, in GB: `dedicated` is the VRAM of one card, `unified` the memory an
 * integrated gpu shares with the cpu (a DGX Spark, a Jetson), where the docker memory is the budget
 */
export interface GpuMemory {
  kind: 'dedicated' | 'unified'
  gb: number
}

export interface GpuInfo {
  vendor: GpuVendor
  /** How docker passes it to containers: the `nvidia` runtime, a CDI device, or the mounted ROCm device */
  source?: 'runtime' | 'cdi' | 'device'
  /** The model name the driver reports (`NVIDIA GB10`) */
  name?: string
  driver?: string
  memory?: GpuMemory
}

/** What one AI_RUNTIME could do on this machine */
export interface RuntimeStatus {
  runtime: AiRuntime
  /** The machine has the hardware of the runtime, whether or not docker can use it */
  present: boolean
  /**
   * Docker can run the runtime here and nothing it depends on is missing; the first available one in the order
   * of the probes is the suggestion
   */
  available: boolean
  /** Why, in a few words: `native`, `cdi`, `no /dev/kfd`, `missing nvidia container toolkit` */
  detail: string
}

/** One dependency of a runtime, checked on this machine */
export interface RuntimeCheck {
  runtime: AiRuntime
  /** What is checked, lower case: `nvidia container toolkit` */
  name: string
  ok: boolean
  /** What was found: a version, a source */
  found?: string
  /** What to do when it failed */
  fix?: string
}

/** Runs a host command and resolves with its stdout (see ./host.ts) */
export type HostRunner = (file: string, args: string[]) => Promise<string>

/** What a runtime probe gets to look at: the daemon's answer and the host seams */
export interface ProbeContext {
  docker?: DockerInfo
  os: NodeJS.Platform
  /** The normalised architecture of the daemon, or of the host without one */
  arch?: Arch
  /**
   * The daemon runs on this Linux host, so the gpu driver and toolkit it uses are the host's and can be asked
   * here. Not so for Docker Desktop, whose VM brings its own, for a remote daemon, or off Linux.
   */
  hostTools: boolean
  exists: (path: string) => Promise<boolean>
  exec: HostRunner
}

export interface RuntimeDetection {
  /** One status per runtime of the probe, in the order of its `runtimes` */
  statuses: RuntimeStatus[]
  /** The gpus of the probe's vendor, the one the compose services reserve first */
  gpus?: GpuInfo[]
}

/** One file per runtime family in ./runtimes implements this; ./index.ts loops over them */
export interface RuntimeProbe {
  runtimes: readonly AiRuntime[]
  detect: (context: ProbeContext) => Promise<RuntimeDetection>
  checks: (context: ProbeContext) => Promise<RuntimeCheck[]>
}

export interface Platform {
  host: { os: NodeJS.Platform, arch: string, memory: number }
  /** Absent when the daemon could not be queried */
  docker?: DockerInfo
  /** The gpu the suggested runtime would use: the first one of `gpus` */
  gpu?: GpuInfo
  gpus: GpuInfo[]
  /** The normalised architecture of the daemon, or of the host without one */
  arch?: Arch
  /** The AI_RUNTIME that fits the platform; absent when the architecture is unknown */
  runtime?: AiRuntime
  /** The memory of the Docker VM in GB, the figure the catalogue estimates compare with on a cpu runtime */
  memory?: number
  /** Every AI_RUNTIME in the order of the config schema */
  runtimes: RuntimeStatus[]
  /** The dependency checks of every runtime that has some (see relevantChecks in ./index.ts) */
  checks: RuntimeCheck[]
}

export interface PlatformOptions extends DockerOptions {
  /** The host values to use instead of the running machine's (tests) */
  arch?: string
  os?: NodeJS.Platform
  totalmem?: number
  exists?: (path: string) => Promise<boolean>
  hostname?: string
  /** The host commands (`nvidia-smi`, `nvidia-ctk`) to run instead of the installed ones (tests) */
  exec?: HostRunner
}

/**
 * The memory the estimates of the model catalogue compare with on a runtime, in GB: the docker memory on a cpu
 * runtime, the VRAM of a card or the unified memory of an integrated gpu on a gpu runtime
 */
export interface MemoryBudget {
  memory?: number
  kind?: 'docker' | GpuMemory['kind']
}
