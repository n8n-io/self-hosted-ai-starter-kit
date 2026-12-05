import type { DockerNetworkResult } from '../utils/docker'
import type { Platform, PlatformOptions } from '../utils/platform'
import type { SecretWriteResult } from './secrets'
import { constants } from 'node:fs'
import { access, copyFile, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { confirm } from '@clack/prompts'
import { aiRuntimeSchema } from '../schemas/config'
import { ensureDockerNetworks } from '../utils/docker'
import { parseEnvContent, updateEnvContent } from '../utils/env'
import { findFiles } from '../utils/files'
import { runCommand } from '../utils/format'
import { logger } from '../utils/logger'
import { renderBanner } from '../utils/logo'
import { detectPlatform, dockerDownWarning, formatPlatform, recommendedRuntimes, runtimeCheckWarnings, runtimeMismatch } from '../utils/platform'
import { checkDockerVersion } from '../utils/requirements'
import { ensureVolumeDirs, volumesRoot } from '../utils/volumes'
import { warnStaleModels } from './config'
import { checkSecrets, fillSecrets, formatSecretCheck, readRootConfigIfValid, readSecretState, SECRETS_FILENAME } from './secrets'

const TEMPLATE_FILENAME = '.env.template'
const ENV_FILENAME = '.env'

/**
 * The compose specs declare these as external networks, so they must exist
 * before `tilt up`. n8n-starter-public holds traefik and every container it routes to
 * (label traefik.enable=true); n8n-starter-private holds everything else, such as
 * databases and storage; n8n-starter-socket holds docker-socket-proxy and traefik
 * alone, so no other container reaches the docker API (see ../../../../SPEC.md).
 */
export const DOCKER_NETWORKS = ['n8n-starter-public', 'n8n-starter-private', 'n8n-starter-socket']

export interface EnvFileResult {
  templatePath: string
  envPath: string
  status: 'created' | 'skipped'
}

export async function findEnvTemplates(rootDir: string): Promise<string[]> {
  return findFiles(rootDir, TEMPLATE_FILENAME)
}

export async function generateEnvFiles(rootDir: string): Promise<EnvFileResult[]> {
  const templates = await findEnvTemplates(rootDir)
  const results: EnvFileResult[] = []

  for (const templatePath of templates) {
    const envPath = join(dirname(templatePath), ENV_FILENAME)
    try {
      // COPYFILE_EXCL never overwrites an existing .env, which may hold user edits
      await copyFile(templatePath, envPath, constants.COPYFILE_EXCL)
      results.push({ templatePath, envPath, status: 'created' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw error
      results.push({ templatePath, envPath, status: 'skipped' })
    }
  }

  return results
}

export interface SetupOptions {
  /** Whether setup may ask: on a terminal only (tests and pipes get the warning instead of the question) */
  interactive?: boolean
}

/**
 * AI_RUNTIME of the root .env against the detected platform (see ../utils/platform/index.ts): a root .env created
 * in this run gets the detected runtime instead of the template default, the one value setup sets in a file it
 * created itself. An existing root .env is never changed without a yes: on a terminal setup asks whether to
 * switch to the detected runtime, which is always one this machine has every dependency of; without a terminal
 * and after a no a mismatch is a warning. What the runtimes of this machine lack is warned about either way.
 * Returns the written runtime, if any.
 */
export async function applyDetectedRuntime(root: EnvFileResult, platform: Platform, { interactive = false }: SetupOptions = {}): Promise<string | undefined> {
  const content = await readFile(root.envPath, 'utf-8')
  const values = parseEnvContent(content)
  const current = values.AI_RUNTIME
  const parsed = aiRuntimeSchema.safeParse(current)
  if (platform.runtime === undefined || current === undefined) {
    for (const warning of runtimeCheckWarnings(platform, parsed.data))
      logger.warn(warning)
    return undefined
  }
  const detected = platform.runtime
  const recommended = recommendedRuntimes(platform)
  if (root.status === 'created') {
    for (const warning of runtimeCheckWarnings(platform, detected))
      logger.warn(warning)
    if (current === detected)
      return undefined
    await writeFile(root.envPath, updateEnvContent(content, { AI_RUNTIME: detected }))
    logger.success(`AI_RUNTIME=${detected} (detected)`)
    // a new .env needs one value: with several usable gpus the others are named, none is the better one
    const others = recommended.filter(runtime => runtime !== detected)
    if (others.length > 0)
      logger.info(`${others.join(' and ')} fit${others.length === 1 ? 's' : ''} this machine as well, pick with ${runCommand('config AI_RUNTIME')}`)
    return detected
  }

  // nothing to switch to while the value is one of the gpu runtimes of this machine, and nothing to offer when
  // several fit: the warning below names them all
  if (interactive && current !== detected && !(parsed.success && recommended.includes(parsed.data)) && recommended.length <= 1) {
    const answer = await confirm({ message: `AI_RUNTIME is ${current}, this machine fits ${detected}. Switch to ${detected}?` })
    if (answer === true) {
      await writeFile(root.envPath, updateEnvContent(content, { AI_RUNTIME: detected }))
      logger.success(`AI_RUNTIME=${detected} (detected)`)
      for (const warning of runtimeCheckWarnings(platform, detected))
        logger.warn(warning)
      await warnStaleModels(dirname(root.envPath), 'AI_RUNTIME', { ...values, AI_RUNTIME: detected })
      return detected
    }
  }
  const mismatch = parsed.success ? runtimeMismatch(platform, parsed.data) : undefined
  if (mismatch !== undefined)
    logger.warn(mismatch)
  for (const warning of runtimeCheckWarnings(platform, parsed.data))
    logger.warn(warning)
  return undefined
}

/** Whether the root template exists, the one setup runs the platform detection for */
async function hasRootTemplate(rootDir: string): Promise<boolean> {
  try {
    await access(join(rootDir, TEMPLATE_FILENAME))
    return true
  } catch {
    return false
  }
}

export async function setup(rootDir = process.cwd(), docker: PlatformOptions = {}, { interactive = process.stdin.isTTY === true }: SetupOptions = {}) {
  logger.intro('n8n-starter setup')

  // every step below needs the daemon (the runtime detection, the networks): stop before writing anything
  const daemon = await checkDockerVersion(docker)
  if (!daemon.ok) {
    logger.error(daemon.installed === undefined
      ? `Docker is not running or not reachable (${daemon.error}). Start Docker and run ${runCommand('setup')} again.`
      : `Docker ${daemon.installed} is older than the minimum ${daemon.minimum}. Update Docker and run ${runCommand('setup')} again.`)
    process.exitCode = 1
    logger.outro('Nothing was changed.')
    return
  }

  // the root .env takes its runtime from the daemon: detect before writing, so a daemon that stops answering
  // never leaves a host-only guess in a new root .env that a later setup would not overwrite
  let platform: Platform | undefined
  if (await hasRootTemplate(rootDir)) {
    platform = await detectPlatform(docker)
    logger.info(`Detected ${formatPlatform(platform)}`)
    if (platform.docker === undefined) {
      logger.error(`${dockerDownWarning(platform)} Then run ${runCommand('setup')} again.`)
      process.exitCode = 1
      logger.outro('Nothing was changed.')
      return
    }
  }

  const results = await generateEnvFiles(rootDir)

  if (results.length === 0) {
    logger.warn(`No ${TEMPLATE_FILENAME} files found in ${rootDir}`)
  }

  for (const { envPath, status } of results) {
    const path = relative(rootDir, envPath)
    if (status === 'created')
      logger.success(`Created ${path}`)
    else
      logger.info(`Skipped ${path} (already exists)`)
  }

  // before the secrets, whose `required` conditions read the root .env
  const root = results.find(result => result.envPath === join(rootDir, ENV_FILENAME))
  if (root !== undefined && platform !== undefined)
    await applyDetectedRuntime(root, platform, { interactive })

  // the secrets of the .env files just created or still unfilled and of the .env.secrets beside them, see
  // ../../../../SPEC.md; a human secret the current root .env requires (the enterprise license) is pointed at,
  // never prompted for here
  let failed = false
  let secrets: SecretWriteResult[] = []
  try {
    secrets = await fillSecrets(rootDir)
    for (const { envPath, key, status } of secrets)
      logger.success(`${status === 'generated' ? 'Generated' : 'Linked'} ${key} in ${relative(rootDir, envPath)}`)
    // a secret kept beside the .env is for a human, a login for example: say where to read it
    for (const dir of new Set(secrets.filter(secret => basename(secret.envPath) === SECRETS_FILENAME).map(secret => relative(rootDir, dirname(secret.envPath)))))
      logger.info(`Read the secrets of ${dir} with ${runCommand(`secrets read ${dir}`)}`)
    const config = await readRootConfigIfValid(rootDir)
    for (const check of checkSecrets(await readSecretState(rootDir), config)) {
      if (check.status === 'required')
        logger.warn(formatSecretCheck(rootDir, check))
    }
  } catch (error) {
    logger.error((error as Error).message)
    process.exitCode = 1
    failed = true
  }

  // the bind-mount folders as this user, before docker creates them as root (see ../utils/volumes.ts)
  let volumesCreated = 0
  try {
    const volumes = await ensureVolumeDirs(rootDir)
    volumesCreated = volumes.filter(volume => volume.status === 'created').length
    if (volumesCreated > 0)
      logger.success(`Created ${volumesCreated} bind-mount folder(s) in ${relative(rootDir, volumesRoot(rootDir)) || '.'}`)
  } catch (error) {
    logger.error(`Could not create the bind-mount folders: ${(error as Error).message}`)
    process.exitCode = 1
    failed = true
  }

  let networks: DockerNetworkResult[] = []
  try {
    networks = await ensureDockerNetworks(DOCKER_NETWORKS, docker)
  } catch (error) {
    logger.error('Could not create the docker networks. Is Docker installed and running?')
    logger.error((error as Error).message)
    process.exitCode = 1
    failed = true
  }

  for (const { name, status } of networks) {
    if (status === 'created')
      logger.success(`Created docker network ${name}`)
    else
      logger.info(`Skipped docker network ${name} (already exists)`)
  }

  const created = results.filter(r => r.status === 'created').length
  const skipped = results.length - created
  const generated = secrets.filter(s => s.status === 'generated').length
  const linked = secrets.length - generated
  const networksCreated = networks.filter(n => n.status === 'created').length
  logger.outro(`${created} file(s) created, ${skipped} skipped. ${generated} secret(s) generated, ${linked} linked. ${volumesCreated} folder(s) and ${networksCreated} docker network(s) created.`)
  // the sign-off of a run that went through; a failed one ends on its errors
  if (!failed)
    logger.banner(renderBanner())
}
