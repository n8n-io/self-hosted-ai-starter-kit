import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ensureVolumeDirs, findVolumeFolders, rootOwnedVolumeDirs, volumesRoot } from '../src/utils/volumes'

let rootDir: string

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'n8n-starter-volumes-'))
})

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true })
})

async function addCompose(dir: string, name: string, content: string) {
  await mkdir(join(rootDir, dir), { recursive: true })
  await writeFile(join(rootDir, dir, name), content)
}

const N8N = `services:
  n8n:
    volumes:
      - \${VOLUMES_PATH:-../../.volumes}/n8n/data:/home/node/.n8n
      - \${VOLUMES_PATH:-../../.volumes}/n8n/logs:/home/node/logs
`

test('finds the bind-mount folders of the n8n compose files alone, unique and sorted', async () => {
  await addCompose('compose/n8n', 'docker-compose.yml', N8N)
  await addCompose('compose/n8n', 'docker-compose.community.yml', '      - ${VOLUMES_PATH:-../../.volumes}/n8n/logs:/home/node/logs\n')
  await addCompose('compose/n8n', 'notes.yml', '      - ${VOLUMES_PATH:-../../.volumes}/ignored:/x\n')
  // containers that run as root write to a folder docker created: their mounts are left to the daemon
  await addCompose('compose/n8n/assistant', 'docker-compose.yml', '      - ${VOLUMES_PATH:-../../../.volumes}/n8n/assistant/tls:/tls:ro\n')
  await addCompose('compose/proxy/traefik', 'docker-compose.yml', '      - ${VOLUMES_PATH:-../../../.volumes}/proxy/traefik/logs:/var/log/traefik\n')

  expect(await findVolumeFolders(rootDir)).toEqual(['n8n/data', 'n8n/logs'])
})

test('finds nothing without the n8n compose folder', async () => {
  expect(await findVolumeFolders(rootDir)).toEqual([])
})

test('creates the missing folders and leaves existing ones alone', async () => {
  await addCompose('compose/n8n', 'docker-compose.yml', N8N)
  await mkdir(join(rootDir, '.volumes/n8n/logs'), { recursive: true })

  const first = await ensureVolumeDirs(rootDir, {})
  const second = await ensureVolumeDirs(rootDir, {})

  expect(first.map(({ folder, status }) => [folder, status])).toEqual([['n8n/data', 'created'], ['n8n/logs', 'skipped']])
  expect(second.every(result => result.status === 'skipped')).toBe(true)
  expect((await stat(join(rootDir, '.volumes/n8n/data'))).isDirectory()).toBe(true)
})

test('an exported VOLUMES_PATH moves the root, relative to the repo root', async () => {
  await addCompose('compose/n8n', 'docker-compose.yml', N8N)

  expect(volumesRoot(rootDir, {})).toBe(join(rootDir, '.volumes'))
  expect(volumesRoot(rootDir, { VOLUMES_PATH: '' })).toBe(join(rootDir, '.volumes'))
  expect(volumesRoot(rootDir, { VOLUMES_PATH: 'data' })).toBe(join(rootDir, 'data'))
  await ensureVolumeDirs(rootDir, { VOLUMES_PATH: join(rootDir, 'elsewhere') })
  expect((await stat(join(rootDir, 'elsewhere/n8n/data'))).isDirectory()).toBe(true)
})

test('reports no root-owned folder for root, without a uid, or for folders the user owns', async () => {
  await addCompose('compose/n8n', 'docker-compose.yml', N8N)
  await ensureVolumeDirs(rootDir, {})

  expect(await rootOwnedVolumeDirs(rootDir, 0, {})).toEqual([])
  expect(await rootOwnedVolumeDirs(rootDir, undefined, {})).toEqual([])
  expect(await rootOwnedVolumeDirs(rootDir, 4242, {})).toEqual([])
})
