import { z } from 'zod'
import { AI_RUNTIMES } from './config'

const memoryGbSchema = z.number().nonnegative()

const machineCheckSchema = z.object({
  /** What the runtime depends on, lower case: `nvidia container toolkit` */
  name: z.string(),
  ok: z.boolean(),
  /** What was found: a version, a source */
  found: z.string().optional(),
  /** What to do when it is missing */
  fix: z.string().optional(),
}).strict()

/**
 * The document of `machine info --json`: what the machine is and what every AI_RUNTIME could do on it, the same
 * detection `setup`, `verify`, `config AI_RUNTIME` and `models select` act on (see ../utils/platform/index.ts and
 * ../../../../SPEC.md). It holds facts about the machine only, nothing of the checkout's configuration, and no
 * identifier of the machine (hostname, gpu uuid), so it can be pasted into an issue.
 */
export const machineInfoSchema = z.object({
  host: z.object({
    os: z.string(),
    arch: z.string(),
    cpus: z.number().int().nonnegative(),
    cpuModel: z.string().optional(),
    memoryGb: memoryGbSchema,
  }).strict(),
  /** The daemon as `docker info` describes it, `null` when it gave no usable answer */
  docker: z.object({
    version: z.string().optional(),
    arch: z.string(),
    cpus: z.number().int().nonnegative(),
    /** The memory of the Docker VM, the host's on native Linux */
    memoryGb: memoryGbSchema,
    os: z.string(),
    runtimes: z.array(z.string()),
    /** The CDI devices the daemon discovered */
    devices: z.array(z.string()),
  }).strict().nullable(),
  gpus: z.array(z.object({
    vendor: z.enum(['nvidia', 'amd']),
    name: z.string().optional(),
    driver: z.string().optional(),
    /** How docker passes the gpu to a container, `null` when it cannot */
    docker: z.enum(['runtime', 'cdi', 'device']).nullable(),
    /** `dedicated` is the VRAM of the card, `unified` the memory an integrated gpu shares with the cpu */
    memory: z.object({ kind: z.enum(['dedicated', 'unified']), gb: memoryGbSchema }).strict().optional(),
  }).strict()),
  /** Every AI_RUNTIME in the order of the config schema */
  runtimes: z.array(z.object({
    runtime: z.enum(AI_RUNTIMES),
    /** The machine has the hardware of the runtime */
    present: z.boolean(),
    /** Docker can run it and nothing it depends on is missing */
    available: z.boolean(),
    detail: z.string(),
    checks: z.array(machineCheckSchema),
  }).strict()),
  /** The runtime `setup` would pick, `null` for an unknown architecture */
  runtime: z.enum(AI_RUNTIMES).nullable(),
}).strict()

export type MachineInfo = z.infer<typeof machineInfoSchema>
