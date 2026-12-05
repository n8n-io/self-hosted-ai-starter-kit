import type { RuntimeProbe } from '../types'

/** The ROCm device the gpu-amd compose services mount; present on a Linux host with an AMD GPU */
export const AMD_GPU_DEVICE = '/dev/kfd'

/** The render devices the gpu-amd compose services mount beside it */
export const AMD_RENDER_DEVICE = '/dev/dri'

/**
 * gpu-amd: a Linux host with the ROCm device, which the compose services mount together with /dev/dri. The
 * memory of the card is not read, so the model estimates are not compared with it.
 */
export const amdProbe: RuntimeProbe = {
  runtimes: ['gpu-amd'],
  async detect({ os, exists }) {
    const present = os === 'linux' && await exists(AMD_GPU_DEVICE)
    return {
      statuses: [{ runtime: 'gpu-amd', present, available: present, detail: present ? AMD_GPU_DEVICE : os === 'linux' ? `no ${AMD_GPU_DEVICE}` : 'Linux hosts only' }],
      gpus: present ? [{ vendor: 'amd', source: 'device' }] : [],
    }
  },
  async checks({ os, exists }) {
    if (os !== 'linux')
      return [{ runtime: 'gpu-amd', name: 'rocm devices', ok: false, fix: 'docker passes an AMD gpu on a Linux host only, pick another AI_RUNTIME' }]
    const missing: string[] = []
    for (const device of [AMD_GPU_DEVICE, AMD_RENDER_DEVICE]) {
      if (!await exists(device))
        missing.push(device)
    }
    if (missing.length === 0)
      return [{ runtime: 'gpu-amd', name: 'rocm devices', ok: true, found: `${AMD_GPU_DEVICE} and ${AMD_RENDER_DEVICE}` }]
    return [{ runtime: 'gpu-amd', name: 'rocm devices', ok: false, fix: `${missing.join(' and ')} not found, install the AMD gpu driver with ROCm support` }]
  },
}
