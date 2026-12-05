import type { DockerOptions } from './docker'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runDocker } from './docker'
import { logger } from './logger'

const execFileAsync = promisify(execFile)

/**
 * The minimum tool versions this repository runs on, checked by `verify` (see ../../../../SPEC.md). Mirrored by
 * the Prerequisites of ../../../../README.md, `engines.node` of the root package.json and, for tilt,
 * `version_settings()` of the ../../../../Tiltfile.
 */
export const REQUIREMENTS = {
  node: '24.0.0',
  docker: '25.0.0',
  compose: '2.24.0',
  tilt: '0.37.7',
} as const

export type RequirementName = 'node' | 'docker' | 'docker compose' | 'tilt'

/** Runs the tilt CLI with the given arguments and resolves with its stdout. */
export type TiltRunner = (args: string[]) => Promise<string>

export const runTilt: TiltRunner = async (args) => {
  logger.debug(`tilt ${args.join(' ')}`)
  const { stdout } = await execFileAsync('tilt', args)
  return stdout
}

export interface RequirementCheck {
  name: RequirementName
  minimum: string
  /** The version found, as `major.minor.patch`; absent when the tool could not be queried */
  installed?: string
  ok: boolean
  /** The first line of the error when the tool could not be queried */
  error?: string
}

export interface RequirementOptions extends DockerOptions {
  /** The node version to check instead of the running one (tests) */
  nodeVersion?: string
  /** The tilt CLI to query instead of the installed one (tests) */
  tilt?: TiltRunner
}

export type Version = [major: number, minor: number, patch: number]

/** The first `major.minor[.patch]` of a version string (`v24.15.0`, `27.0.3-desktop.1`, `Docker Compose version v2.24.0`) */
export function parseVersion(text: string): Version | undefined {
  const match = text.match(/(\d+)\.(\d+)(?:\.(\d+))?/)
  if (match === null)
    return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
}

export function formatVersion(version: Version): string {
  return version.join('.')
}

export function satisfiesMinimum(installed: Version, minimum: Version): boolean {
  for (let index = 0; index < 3; index++) {
    if (installed[index]! !== minimum[index]!)
      return installed[index]! > minimum[index]!
  }
  return true
}

function check(name: RequirementName, minimum: string, text: string): RequirementCheck {
  const installed = parseVersion(text)
  if (installed === undefined)
    return { name, minimum, ok: false, error: `unrecognised version "${text.trim()}"` }
  return { name, minimum, installed: formatVersion(installed), ok: satisfiesMinimum(installed, parseVersion(minimum)!) }
}

function failed(name: RequirementName, minimum: string, error: unknown): RequirementCheck {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT')
    return { name, minimum, ok: false, error: 'not installed' }
  const message = (error as Error).message ?? String(error)
  return { name, minimum, ok: false, error: message.split('\n')[0]!.trim() }
}

export function checkNodeVersion(version: string = process.version): RequirementCheck {
  return check('node', REQUIREMENTS.node, version)
}

/** The daemon version, since the compose features in use (`healthcheck.start_interval`) depend on the engine */
export async function checkDockerVersion({ run = runDocker }: DockerOptions = {}): Promise<RequirementCheck> {
  try {
    return check('docker', REQUIREMENTS.docker, await run(['version', '--format', '{{.Server.Version}}']))
  } catch (error) {
    return failed('docker', REQUIREMENTS.docker, error)
  }
}

export async function checkComposeVersion({ run = runDocker }: DockerOptions = {}): Promise<RequirementCheck> {
  try {
    return check('docker compose', REQUIREMENTS.compose, await run(['compose', 'version', '--short']))
  } catch (error) {
    return failed('docker compose', REQUIREMENTS.compose, error)
  }
}

/** `tilt version` prints `v0.37.7, built 2026-01-01`; `pnpm run dev` needs it on the PATH */
export async function checkTiltVersion({ tilt = runTilt }: { tilt?: TiltRunner } = {}): Promise<RequirementCheck> {
  try {
    return check('tilt', REQUIREMENTS.tilt, await tilt(['version']))
  } catch (error) {
    return failed('tilt', REQUIREMENTS.tilt, error)
  }
}

/** Every requirement in a fixed order: node, docker, docker compose, tilt. Never throws: a tool that cannot be queried fails its check. */
export async function checkRequirements({ nodeVersion, tilt, ...docker }: RequirementOptions = {}): Promise<RequirementCheck[]> {
  return [checkNodeVersion(nodeVersion), await checkDockerVersion(docker), await checkComposeVersion(docker), await checkTiltVersion({ tilt })]
}
