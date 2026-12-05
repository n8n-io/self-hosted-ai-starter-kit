import type { Arch, HostRunner } from './types'
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { promisify } from 'node:util'
import { logger } from '../logger'

const execFileAsync = promisify(execFile)

/** A host tool that does not answer in this time counts as not answering: the detection runs on every `verify` */
const HOST_COMMAND_TIMEOUT = 2000

export const runHost: HostRunner = async (file, args) => {
  logger.debug(`${file} ${args.join(' ')}`)
  const { stdout } = await execFileAsync(file, args, { timeout: HOST_COMMAND_TIMEOUT })
  return stdout
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export function bytesToGb(bytes: number): number {
  return Math.round(bytes / 1024 ** 3)
}

/** `aarch64` and `arm64` (docker, node) are arm64; `x86_64`, `amd64` and `x64` are x86-64 */
export function normaliseArch(value: string): Arch | undefined {
  switch (value.toLowerCase()) {
    case 'aarch64':
    case 'arm64':
      return 'arm64'
    case 'x86_64':
    case 'amd64':
    case 'x64':
      return 'x86-64'
    default:
      return undefined
  }
}
