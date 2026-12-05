import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** `${VOLUMES_PATH:-<default>}/<folder>:` of a bind mount in a compose file, see ../../../../SPEC.md */
const MOUNT_PATTERN = /\$\{VOLUMES_PATH:-[^}]*\}\/([^:\s"']+):/g
const COMPOSE_FILE = /^docker-compose(?:\..+)?\.ya?ml$/

/**
 * The compose project whose mounts setup creates: n8n is the service that does not run as root (its image runs
 * as node, uid 1000), so a folder the daemon created as root stops it. The containers that run as root write
 * to such a folder as it is, which is why no other project is read, compose/n8n/assistant included.
 */
const USER_MOUNTS_DIR = join('compose', 'n8n')

export interface VolumeDirResult {
  /** The folder below the volumes root, e.g. `n8n/data` */
  folder: string
  path: string
  status: 'created' | 'skipped'
}

/**
 * The root of the bind-mounted data: an exported VOLUMES_PATH wins over the repo's .volumes/, as it does for
 * every compose project. A relative VOLUMES_PATH is taken from the repo root.
 */
export function volumesRoot(rootDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.VOLUMES_PATH
  return configured === undefined || configured === '' ? join(rootDir, '.volumes') : resolve(rootDir, configured)
}

/**
 * The bind-mount folders below the volumes root that the compose files of n8n name (the base file and its
 * variants, not the folders beside them), sorted and unique
 */
export async function findVolumeFolders(rootDir: string): Promise<string[]> {
  const dir = join(rootDir, USER_MOUNTS_DIR)
  const folders = new Set<string>()
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return []
    throw error
  }
  for (const name of names.filter(name => COMPOSE_FILE.test(name))) {
    for (const match of (await readFile(join(dir, name), 'utf-8')).matchAll(MOUNT_PATTERN))
      folders.add(match[1].replace(/\/+$/, ''))
  }
  return [...folders].sort()
}

/**
 * Creates the missing bind-mount folders of n8n as the user running setup. Left to the daemon, docker creates a
 * missing mount source as root, which n8n (node, uid 1000) cannot write to on Linux. It relies on that user being
 * uid 1000 as well, the first user of a Linux machine. An existing folder is never touched.
 */
export async function ensureVolumeDirs(rootDir: string, env: NodeJS.ProcessEnv = process.env): Promise<VolumeDirResult[]> {
  const root = volumesRoot(rootDir, env)
  const results: VolumeDirResult[] = []
  for (const folder of await findVolumeFolders(rootDir)) {
    const path = join(root, folder)
    // recursive mkdir returns the first folder it created, undefined when the folder already existed
    const created = await mkdir(path, { recursive: true })
    results.push({ folder, path, status: created === undefined ? 'skipped' : 'created' })
  }
  return results
}

/**
 * The volumes root and the bind-mount folders in it that are owned by root while `uid` is not: what docker leaves
 * behind when it created a missing mount source itself. Empty for root and where uids do not apply (`uid`
 * undefined, as on Windows).
 */
export async function rootOwnedVolumeDirs(rootDir: string, uid: number | undefined = process.getuid?.(), env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  if (uid === undefined || uid === 0)
    return []
  const root = volumesRoot(rootDir, env)
  const owned: string[] = []
  // the root as well: setup cannot create a folder in a root that root owns
  for (const path of [root, ...(await findVolumeFolders(rootDir)).map(folder => join(root, folder))]) {
    try {
      if ((await stat(path)).uid === 0)
        owned.push(path)
    } catch {
      // a missing folder is created by setup, not a problem of its owner
    }
  }
  return owned
}
