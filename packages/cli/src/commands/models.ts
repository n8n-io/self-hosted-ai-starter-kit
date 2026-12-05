import type { ModelsCatalogue } from '../schemas/models'
import type { MemoryBudget, PlatformOptions } from '../utils/platform'
import { readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isCancel, multiselect, text } from '@clack/prompts'
import { aiModelsSchema } from '../schemas/config'
import { modelIdSchema } from '../schemas/models'
import { assistantStaleWarning } from '../utils/assistant'
import { parseEnvContent, updateEnvContent } from '../utils/env'
import { logger } from '../utils/logger'
import { keyValue, runCommand } from '../utils/format'
import { addLocalModel, currentEngineRuntime, currentGateway, formatModelList, listModels, logGatewayEndpoint, logModelEndpoints, memoryWarnings, modelOptions, modelsCatalogueFile, parseModelList, readModelsCatalogue, unsupportedModels } from '../utils/models'
import { detectPlatform, dockerDownWarning, formatPlatform, memoryBudget, runtimeCheckWarnings } from '../utils/platform'

const ENV_FILENAME = '.env'

export const MODELS_SUBCOMMANDS = ['read', 'select', 'add'] as const

const CANCELLED = 'Selection cancelled. No changes were made.'
const ADD_CANCELLED = 'Nothing added.'

type Current = Record<string, string>

/**
 * The catalogue entries of the engine that run on the runtime: ollama pulls the selected ones into
 * one server, vllm runs one container per selected model (see ../../../../SPEC.md). The docker memory
 * of the platform is shown first so the estimates of the entries can be weighed against it; on a gpu runtime
 * they are weighed against the memory of the gpu when the driver told it. Returns the selection and that budget.
 */
async function promptModels(catalogue: ModelsCatalogue, current: Current, docker: PlatformOptions): Promise<{ value: string, budget: MemoryBudget } | undefined> {
  const { engine, runtime } = currentEngineRuntime(current)
  const platform = await detectPlatform(docker)
  logger.info(`Detected ${formatPlatform(platform)}`)
  const down = dockerDownWarning(platform)
  if (down !== undefined)
    logger.warn(down)
  for (const warning of runtimeCheckWarnings(platform, runtime))
    logger.warn(warning)
  const budget = memoryBudget(platform, runtime)
  const options = modelOptions(catalogue, engine, runtime, budget)
  if (options.every(option => option.disabled)) {
    logger.info(`No model of ${engine} runs on ${runtime}, AI_MODELS stays empty`)
    return { value: '', budget }
  }
  const selected = await multiselect<string>({
    message: engine === 'ollama'
      ? 'Which models should ollama pull on start?'
      : 'Which models should run? (one vllm container each)',
    options,
    initialValues: parseModelList(current.AI_MODELS ?? '').filter(entry => options.some(option => option.value === entry && !option.disabled)),
    required: false,
  })
  return isCancel(selected) ? undefined : { value: formatModelList(selected), budget }
}

/** Validates an AI_MODELS value given on the command line; returns the error message when it is rejected */
export function validateModels(catalogue: ModelsCatalogue, current: Current, value: string): string | undefined {
  const result = aiModelsSchema.safeParse(value)
  if (!result.success)
    return result.error.issues[0]?.message
  const { engine, runtime } = currentEngineRuntime(current)
  const unsupported = unsupportedModels(catalogue, engine, runtime, parseModelList(value))
  if (unsupported.length > 0)
    return `${unsupported.join(', ')}: not served by ${engine} on ${runtime}, run ${runCommand('models read')} for the list`
  return undefined
}

/**
 * `models read [filter] [--json]`: the models of the catalogue on stdout, nothing else; one block per engine and
 * model (a header `<engine>/<id>` and `key=value` lines), filtered by a part of an engine or id, or with `json`
 * one array of `{ engine, id, model, label, ... }` in the same order
 */
async function read(rootDir: string, filter: string | undefined, json: boolean): Promise<void> {
  const catalogue = await readModelsCatalogue(rootDir)
  const records = listModels(catalogue, filter)
  if (records.length === 0)
    throw new Error(filter === undefined ? `No model in ${modelsCatalogueFile(rootDir)}` : `No model matches "${filter}", run ${runCommand('models read')} for the list`)
  if (json) {
    console.log(JSON.stringify(records, null, 2))
    return
  }
  const blocks = records.map(({ engine, id, runtimes, ...fields }) => [
    `${engine}/${id}`,
    ...Object.entries(fields).map(([key, value]) => keyValue(key, String(value))),
    ...(runtimes === undefined ? [] : [keyValue('runtimes', runtimes.join(','))]),
  ].join('\n'))
  console.log(blocks.join('\n\n'))
}

/**
 * `models select [ids]`: picks AI_MODELS of the root .env among the catalogue entries of the current
 * engine and runtime, or writes the given comma separated ids without a prompt ("" clears the list).
 * Only AI_MODELS is written; comments and other keys are preserved. `config AI_MODELS` runs it under its own
 * intro, hence `intro`.
 */
async function select(rootDir: string, value: string | undefined, docker: PlatformOptions, intro: boolean): Promise<void> {
  if (intro)
    logger.intro('n8n-starter models select')

  const envPath = join(rootDir, ENV_FILENAME)
  let content: string
  try {
    content = await readFile(envPath, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
    logger.error(`No ${ENV_FILENAME} file found in ${rootDir}. Run ${runCommand('setup')} first.`)
    process.exitCode = 1
    return
  }
  const current = parseEnvContent(content)
  const catalogue = await readModelsCatalogue(rootDir)

  let resolved: string | undefined
  // only the prompt detects the platform, so only its selection is weighed against the memory of the runtime
  let budget: MemoryBudget | undefined
  if (value !== undefined) {
    const problem = validateModels(catalogue, current, value)
    if (problem !== undefined) {
      logger.error(`Invalid AI_MODELS "${value}": ${problem}`)
      process.exitCode = 1
      return
    }
    resolved = value
  } else {
    const prompted = await promptModels(catalogue, current, docker)
    resolved = prompted?.value
    budget = prompted?.budget
  }
  if (resolved === undefined) {
    logger.cancel(CANCELLED)
    return
  }

  await writeFile(envPath, updateEnvContent(content, { AI_MODELS: resolved }))
  logger.success(`AI_MODELS=${resolved}`)
  const { engine, runtime } = currentEngineRuntime(current)
  logModelEndpoints(catalogue, engine, parseModelList(resolved))
  if (budget !== undefined) {
    for (const warning of memoryWarnings(catalogue, engine, runtime, parseModelList(resolved), budget))
      logger.warn(warning)
  }
  const gateway = currentGateway(current)
  if (gateway !== undefined)
    logGatewayEndpoint(gateway)
  // the Assistant names one of the models: deselecting it leaves compose/n8n/.env pointing at a model nothing serves
  const staleAssistant = await assistantStaleWarning(rootDir, { ...current, AI_MODELS: resolved }, catalogue)
  if (staleAssistant !== undefined)
    logger.warn(staleAssistant)
  logger.outro(`Configuration written to ${ENV_FILENAME}`)
}

/** The id of a model to add: a DNS label not yet in the catalogue; returns the error message when it is rejected */
export function validateNewModelId(catalogue: ModelsCatalogue, id: string): string | undefined {
  const result = modelIdSchema.safeParse(id)
  if (!result.success)
    return result.error.issues[0]?.message
  if (catalogue.models.some(model => model.id === id))
    return `${id} is already in the catalogue`
  return undefined
}

/** The memory estimate of the add prompt: empty for none, else a positive number of GB */
function parseMemory(value: string): number | undefined {
  return value.trim() === '' ? undefined : Number(value)
}

/**
 * `models add [id] [ollama-tag]`: one ollama model into the gitignored compose/models/models.local.json, merged after
 * the shared catalogue by every reader (see ../../../../SPEC.md). Both values given write without a prompt; otherwise
 * the missing ones are asked, plus an optional memory estimate. The id is the user's choice, never derived from the
 * tag, since it names the docker resources of the model; the label is the tag. vllm entries need per-model serve
 * arguments and are not offered here.
 */
async function add(rootDir: string, id: string | undefined, tag: string | undefined): Promise<void> {
  logger.intro('n8n-starter models add')
  const catalogue = await readModelsCatalogue(rootDir)
  const interactive = id === undefined || tag === undefined

  let model = tag
  if (model === undefined) {
    const answer = await text({
      message: 'The ollama tag of the model, as in ollama pull (for example qwen3.6:35b-a3b)',
      validate: value => (value ?? '').trim() === '' ? 'The tag must not be empty' : undefined,
    })
    if (isCancel(answer)) {
      logger.cancel(ADD_CANCELLED)
      return
    }
    model = answer.trim()
  }
  if (model.trim() === '') {
    logger.error('The ollama tag must not be empty')
    process.exitCode = 1
    return
  }

  let modelId = id
  if (modelId === undefined) {
    const answer = await text({
      message: 'The id of the model in AI_MODELS and its docker names: lowercase letters, digits and inner dashes',
      validate: value => validateNewModelId(catalogue, value ?? ''),
    })
    if (isCancel(answer)) {
      logger.cancel(ADD_CANCELLED)
      return
    }
    modelId = answer
  } else {
    const problem = validateNewModelId(catalogue, modelId)
    if (problem !== undefined) {
      logger.error(`Invalid model id "${modelId}": ${problem}`)
      process.exitCode = 1
      return
    }
  }

  let memory: number | undefined
  if (interactive) {
    const answer = await text({
      message: 'The memory the model needs in GB, shown by models select (empty for unknown)',
      validate: (value) => {
        const parsed = parseMemory(value ?? '')
        return parsed === undefined || (Number.isFinite(parsed) && parsed > 0) ? undefined : 'A positive number of GB, or empty'
      },
    })
    if (isCancel(answer)) {
      logger.cancel(ADD_CANCELLED)
      return
    }
    memory = parseMemory(answer)
  }

  const file = await addLocalModel(rootDir, { id: modelId, label: model, ollama: { model, ...(memory === undefined ? {} : { memory }) } })
  logger.success(`Added ${modelId} (ollama ${model}) to ${relative(rootDir, file)}`)

  // the entry has an ollama block only: on another engine models select does not offer it
  let current: Current = {}
  try {
    current = parseEnvContent(await readFile(join(rootDir, ENV_FILENAME), 'utf-8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  if (currentEngineRuntime(current).engine !== 'ollama')
    logger.warn(`${modelId} is served by ollama only, run ${runCommand('config AI_ENGINE ollama')} to use it`)
  logger.outro(`Select it with ${runCommand(`models select ${modelId}`)}`)
}

/** `models <read|select|add> [value] [value] [--json]`, see ../../README.md; `intro: false` leaves the intro of `select` to the caller */
export async function models(rootDir = process.cwd(), [subcommand, value, second]: string[] = [], { json = false, intro = true }: { json?: boolean, intro?: boolean } = {}, docker: PlatformOptions = {}) {
  if (subcommand !== 'read' && subcommand !== 'select' && subcommand !== 'add') {
    logger.error(`${subcommand === undefined ? 'Missing' : `Unknown`} sub-command${subcommand === undefined ? '' : ` "${subcommand}"`} for models. Expected one of: ${MODELS_SUBCOMMANDS.join(', ')}`)
    process.exitCode = 1
    return
  }
  try {
    if (subcommand === 'read')
      await read(rootDir, value, json)
    else if (subcommand === 'add')
      await add(rootDir, value, second)
    else
      await select(rootDir, value, docker, intro)
  } catch (error) {
    // a missing or invalid catalogue names the file
    logger.error((error as Error).message)
    process.exitCode = 1
  }
}
