import type { DockerInfo } from './types'

/**
 * `docker info` as one JSON document, of which the CLI reads the daemon's version, its hostname, its architecture (`aarch64`,
 * `x86_64`), the memory of the Docker VM (the host memory on native Linux), its cpus, the operating system, the
 * registered runtimes, where the NVIDIA Container Toolkit registers `nvidia`, and the devices the daemon
 * discovered, where a CDI spec of the toolkit shows up as `nvidia.com/gpu=all` (Docker 28.2 or newer). JSON, not
 * a template: a template that names a field an older daemon lacks fails as a whole (see ../../../../../SPEC.md)
 */
export const DOCKER_INFO_FORMAT = '{{json .}}'

/** The name of Docker Desktop in `OperatingSystem`: its daemon runs in a VM that ships its own gpu support */
const DOCKER_DESKTOP = 'Docker Desktop'

/** The fields of DOCKER_INFO_FORMAT the CLI reads; undefined when the document does not have the required ones */
export function parseDockerInfo(stdout: string): DockerInfo | undefined {
  let info: unknown
  try {
    info = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (typeof info !== 'object' || info === null)
    return undefined
  const { ServerVersion: version, Name: name, Architecture: arch, MemTotal: memory, NCPU: cpus, OperatingSystem: os, Runtimes: runtimes, DiscoveredDevices: devices } = info as Record<string, unknown>
  if (typeof arch !== 'string' || arch === '' || !Number.isInteger(memory) || !Number.isInteger(cpus))
    return undefined
  return {
    ...(typeof version === 'string' && version !== '' ? { version } : {}),
    ...(typeof name === 'string' && name !== '' ? { name } : {}),
    arch,
    memory: memory as number,
    cpus: cpus as number,
    os: typeof os === 'string' ? os : '',
    runtimes: typeof runtimes === 'object' && runtimes !== null ? Object.keys(runtimes).sort() : [],
    devices: Array.isArray(devices)
      ? devices.flatMap(device => typeof device?.ID === 'string' ? [device.ID as string] : [])
      : [],
  }
}

/** Whether the daemon is Docker Desktop, whose VM brings the gpu support the host tools would otherwise provide */
export function isDockerDesktop(docker: DockerInfo | undefined): boolean {
  return docker?.os.includes(DOCKER_DESKTOP) === true
}
