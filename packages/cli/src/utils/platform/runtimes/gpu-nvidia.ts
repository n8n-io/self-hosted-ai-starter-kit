import type { DockerInfo, GpuInfo, ProbeContext, RuntimeCheck, RuntimeProbe } from '../types'
import { formatVersion, parseVersion } from '../../requirements'
import { bytesToGb } from '../host'

/** The control device of the NVIDIA driver; present on a Linux host whose driver is loaded */
export const NVIDIA_DRIVER_DEVICE = '/dev/nvidiactl'

/** The prefix of the CDI device ids the NVIDIA Container Toolkit generates (`nvidia.com/gpu=all`) */
const NVIDIA_CDI_PREFIX = 'nvidia.com/gpu='

/** One line per gpu: `NVIDIA GB10, [N/A], 580.178.04`, the memory in MiB or `[N/A]` without dedicated memory */
export const NVIDIA_SMI_ARGS = ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits']

const TOOLKIT_GUIDE = 'https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html'

export interface NvidiaSmiGpu {
  name: string
  /** MiB of dedicated memory; absent on an integrated gpu that shares the system memory */
  memory?: number
  driver: string
}

/** How the daemon passes an NVIDIA gpu to containers: the registered `nvidia` runtime or a CDI device */
export function nvidiaSource(docker: DockerInfo | undefined): 'runtime' | 'cdi' | undefined {
  if (docker?.runtimes.includes('nvidia'))
    return 'runtime'
  if (docker?.devices.some(id => id.startsWith(NVIDIA_CDI_PREFIX)))
    return 'cdi'
  return undefined
}

/** The gpus of NVIDIA_SMI_ARGS; a line that does not have the three fields is skipped */
export function parseNvidiaSmi(stdout: string): NvidiaSmiGpu[] {
  return stdout.split('\n').flatMap((line) => {
    const fields = line.split(',').map(field => field.trim())
    if (fields.length !== 3 || fields[0] === '')
      return []
    const [name, memory, driver] = fields as [string, string, string]
    return [{ name, ...(/^\d+$/.test(memory) ? { memory: Number(memory) } : {}), driver }]
  })
}

/** `nvidia-smi` runs once per detection, for the status and for the checks */
const queries = new WeakMap<ProbeContext, Promise<NvidiaSmiGpu[]>>()

/** The gpus `nvidia-smi` lists on the host; none when it is not installed, does not answer or is not consulted */
function queryGpus(context: ProbeContext): Promise<NvidiaSmiGpu[]> {
  let query = queries.get(context)
  if (query === undefined) {
    query = context.hostTools
      ? context.exec('nvidia-smi', NVIDIA_SMI_ARGS).then(parseNvidiaSmi, () => [])
      : Promise.resolve([])
    queries.set(context, query)
  }
  return query
}

function gpuInfo({ name, memory, driver }: NvidiaSmiGpu, source: GpuInfo['source'], docker: DockerInfo | undefined): GpuInfo {
  // without dedicated memory the gpu shares the system memory, of which the daemon's share is the budget
  const budget = memory !== undefined
    ? { kind: 'dedicated' as const, gb: Math.round(memory / 1024) }
    : docker === undefined ? undefined : { kind: 'unified' as const, gb: bytesToGb(docker.memory) }
  return { vendor: 'nvidia', ...(source === undefined ? {} : { source }), name, driver, ...(budget === undefined ? {} : { memory: budget }) }
}

function dockerFix(context: ProbeContext): string {
  if (!context.hostTools)
    return 'this docker daemon passes no NVIDIA gpu to containers (Docker Desktop does on Windows with WSL 2 only), pick another AI_RUNTIME'
  return 'run `sudo nvidia-ctk cdi generate --output=/var/run/cdi/nvidia.yaml` (Docker 28.2 or newer) or `sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker`'
}

/**
 * gpu-nvidia: docker passes the gpu through the `nvidia` runtime or a CDI device of the NVIDIA Container Toolkit
 * (DGX OS ships the CDI spec without registering the runtime). The driver tells the model and the memory: a
 * card has its own, an integrated gpu such as the GB10 of a DGX Spark shares the system memory (see
 * ../../../../../../SPEC.md).
 */
export const nvidiaProbe: RuntimeProbe = {
  runtimes: ['gpu-nvidia'],
  async detect(context) {
    const source = nvidiaSource(context.docker)
    const listed = await queryGpus(context)
    const present = source !== undefined || listed.length > 0 || (context.hostTools && await context.exists(NVIDIA_DRIVER_DEVICE))
    const gpus: GpuInfo[] = listed.length > 0
      ? listed.map(gpu => gpuInfo(gpu, source, context.docker))
      : source === undefined ? [] : [{ vendor: 'nvidia', source }]
    return {
      statuses: [{ runtime: 'gpu-nvidia', present, available: source !== undefined, detail: source ?? (present ? 'docker cannot pass the gpu' : context.docker === undefined ? 'no answer from docker' : 'no nvidia gpu') }],
      gpus,
    }
  },
  async checks(context) {
    const checks: RuntimeCheck[] = []
    // the driver and the toolkit of a daemon in a VM or on another machine cannot be asked from here
    if (context.hostTools) {
      const listed = await queryGpus(context)
      if (listed.length > 0)
        checks.push({ runtime: 'gpu-nvidia', name: 'nvidia driver', ok: true, found: `${listed[0]!.driver} (${[...new Set(listed.map(gpu => gpu.name))].join(', ')})` })
      else if (await context.exists(NVIDIA_DRIVER_DEVICE))
        checks.push({ runtime: 'gpu-nvidia', name: 'nvidia driver', ok: true, found: `(${NVIDIA_DRIVER_DEVICE}, \`nvidia-smi\` gave no answer)` })
      else
        checks.push({ runtime: 'gpu-nvidia', name: 'nvidia driver', ok: false, fix: 'install the NVIDIA driver and check that `nvidia-smi` lists the gpu' })

      let toolkit: string | undefined
      try {
        const version = parseVersion(await context.exec('nvidia-ctk', ['--version']))
        toolkit = version === undefined ? undefined : formatVersion(version)
      } catch {}
      checks.push(toolkit === undefined
        ? { runtime: 'gpu-nvidia', name: 'nvidia container toolkit', ok: false, fix: `install it and check that \`nvidia-ctk --version\` answers, see ${TOOLKIT_GUIDE}` }
        : { runtime: 'gpu-nvidia', name: 'nvidia container toolkit', ok: true, found: toolkit })
    }
    // without the daemon's answer there is nothing to judge, the docker down warning covers it
    if (context.docker !== undefined) {
      const source = nvidiaSource(context.docker)
      checks.push(source === undefined
        ? { runtime: 'gpu-nvidia', name: 'nvidia gpu in docker', ok: false, fix: dockerFix(context) }
        : { runtime: 'gpu-nvidia', name: 'nvidia gpu in docker', ok: true, found: source === 'cdi' ? '(cdi device)' : '(nvidia runtime)' })
    }
    return checks
  },
}
