import type { AiRuntime } from '../../../schemas/config'
import type { Arch, RuntimeProbe } from '../types'

const CPU_RUNTIMES: readonly { runtime: AiRuntime, arch: Arch }[] = [
  { runtime: 'cpu-arm64', arch: 'arm64' },
  { runtime: 'cpu-x86-64', arch: 'x86-64' },
]

/**
 * The cpu runtimes: the one of the daemon's architecture runs natively, the other one through emulation at
 * best (see ../../../../../../SPEC.md). They depend on nothing but docker, so there is nothing to check.
 */
export const cpuProbe: RuntimeProbe = {
  runtimes: CPU_RUNTIMES.map(({ runtime }) => runtime),
  async detect({ arch }) {
    return {
      statuses: CPU_RUNTIMES.map(({ runtime, arch: own }) => ({
        runtime,
        present: arch === own,
        available: arch === own,
        detail: arch === undefined ? 'unknown architecture' : arch === own ? 'native' : `docker runs ${arch}, emulation only`,
      })),
    }
  },
  async checks() {
    return []
  },
}
