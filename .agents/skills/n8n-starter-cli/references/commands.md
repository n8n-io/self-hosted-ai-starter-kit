# Command lifecycle

What each command does, in order, and when it exits with code 1. The behaviour contract is the CLI table of [SPEC.md](../../../../SPEC.md), section "n8n-starter CLI (`packages/cli`)"; this file names the functions that implement it. Read only the section of the command you touch. Paths are relative to `packages/cli/`.

Every command takes `rootDir = process.cwd()` (the root scripts run from the repo root) and, where docker is involved, `docker: DockerOptions` with an injectable `run`.

## setup

- `findFiles(rootDir, '.env.template')`, copy each to `.env` beside it with `COPYFILE_EXCL` (`EEXIST` means `skipped`, never overwrites).
- When a root template exists, `applyDetectedRuntime`: `detectPlatform`, an info line `Detected …`; a root `.env` created in this run gets the detected `AI_RUNTIME` when the template value differs. A skipped one that does not fit: with `interactive` (`process.stdin.isTTY`, the third argument of `setup`) a `confirm` to switch, a yes writes the runtime and runs `warnStaleModels` of `config.ts`; otherwise, and after a no or a cancel, a `runtimeMismatch` warning. `runtimeCheckWarnings` are logged either way.
- `fillSecrets`: every unfilled random `generate` key of every manifest gets a value, in its `.env` or, with `file` `.env.secrets`, in that file beside it (created for its owner only and `chmod`ed to `0600` on every write, since `mode` does not apply to an existing file); then every derived value (`staleDerived`: a `bcrypt` generator, rewritten only while empty or no longer the hash of its input) and every `link` is set to its source; logs `Generated`/`Linked` lines and one info line per `.env.secrets` written that names `secrets read <directory>`. Then a warning per `prompt` key the root `.env` requires but is unset (`checkSecrets` with `readRootConfigIfValid`).
- `ensureVolumeDirs` (`src/utils/volumes.ts`): every `${VOLUMES_PATH:-…}/<folder>:` mount of a `docker-compose*.yml` directly in `compose/n8n/` (`findVolumeFolders`: n8n is the service that does not run as root; the folders of the others, `compose/n8n/assistant` included, are left to the daemon) is created with `mkdir -p` below `volumesRoot` (an exported `VOLUMES_PATH`, else `.volumes/`) as the current user, one success line with the count; an existing folder is skipped, never `chown`ed. A failure is an error and exit 1.
- `ensureDockerNetworks(DOCKER_NETWORKS)` (`n8n-starter-public`, `n8n-starter-private`, `n8n-starter-socket`): creates only the missing ones, `--driver bridge`. Then a summary line (`logger.outro`) and, unless a step failed, `logger.banner(renderBanner())`: the n8n logo, the ready line and the next steps (`src/utils/logo.ts`).
- Exit 1 when docker is unreachable (the `.env` files are still created) or a manifest is invalid.

## verify

- `checkRequirements`: node, the docker daemon, docker compose and tilt against `REQUIREMENTS`; too old or not queryable fails.
- `verifyEnvFiles`: a `.env` next to every template.
- `checkSecrets` over `readSecretState` and the root config: `missing`, `mismatch` (a link that differs from its source, a derived value that does not match its input) and `required` fail, `unset` is info (an optional prompt, and a conditional link while the root config does not meet its `required`), `ok` success; an invalid manifest is `secretsError`. A check names the file that holds the key, the `.env` or the `.env.secrets`.
- `verifyDockerNetworks`.
- `rootOwnedVolumeDirs(rootDir, uid)` (`uid` of the probe options, `process.getuid()` by default; none for root or without uids): the volumes root and the mount folders of n8n in it (`findVolumeFolders`) owned by uid 0. Any of them gives one warning that names the root alone (`volumesRoot` of the result: `.volumes`, or the absolute path of a `VOLUMES_PATH` outside the repo), never a sub-folder, and ends with its fix, always `sudo chown -R "$(id -u):$(id -g)" <root>` in backticks; no hint, never part of `ok`.
- Unless docker failed: `detectPlatform`, `runtimeMismatch` against the root config (`platform`, `runtimeWarning` of the result; `ok` ignores both) and `relevantChecks(platform, AI_RUNTIME)` (`runtimeChecks`): a failed check with `required` (the configured runtime) makes `ok` false.
- `formatVerifyResult` buckets the lines into `success`, `info`, `warnings`, `errors`: `Found` / `Missing` per item, one line per secret through `formatSecretCheck`, `Detected …` as info, the mismatch as a warning without a hint, a runtime check through `formatRuntimeCheck` as success, as an error when `required` and as a warning otherwise. It adds the `pnpm run setup` hint only when a file, a generated or linked secret or a network is missing, and the README Prerequisites hint only when a tool version fails.
- Text mode logs the buckets (`warnings` through `warning()` of `src/utils/format.ts`: yellow, a backtick-quoted command in the accent colour; `hints` through `logger.hint`, gated at the error level under `💡`); `{ json: true }` prints the report once with `console.log` and nothing else.
- Exit 1 when a tool is too old or missing, any file, secret or network is missing or stale, a manifest is invalid, docker cannot be queried or the configured `AI_RUNTIME` lacks a dependency.

## config [KEY] [value]

- Read the root `.env` (missing: an error naming `pnpm run setup`, exit 1).
- Resolve the key. No `KEY`: `select` over `CONFIG_KEYS`, hint from `keyHint` (description plus the available values with the current one in green). Unknown `KEY`: error listing the keys, exit 1.
- `AI_MODELS` (chosen or named) returns `models(rootDir, ['select', value?], { intro: false }, docker)`, so everything from here on is the `models select` section below.
- `N8N_ASSISTANT` (chosen or named) returns `configAssistant`, which takes the third positional as the model. The toggle: `value` through `n8nAssistantSchema`, else `promptChoice`. The model, only for `true`: `resolveAssistantModel` for a given one (an activated id of `AI_MODELS`, or `provider/model`, warned about when `models.cloud.json` does not list it), `promptAssistantModel` when no value was given, nothing for `true` alone. `writeAssistantModel` writes `N8N_INSTANCE_AI_MODEL` and `N8N_INSTANCE_AI_MODEL_URL` into `compose/n8n/.env` first, then the toggle goes into the root `.env`; any failure before that (a missing catalogue or `compose/n8n/.env`, a rejected model, a model with `false`) is an error and exit 1 with nothing written. `reportAssistant` then logs the model, the note that its sandbox is a privileged container, a stale model (`assistantTarget`) and the `secrets set` command of `assistantKeyHint` (cloud: information; vllm without its bearer token: a warning); `warnSecrets` closes as for the other keys.
- For the other keys resolve the value. `value` given: `configSchema.shape[key]`, else error and exit 1 without a prompt. Otherwise one prompt: a select for `N8N_VARIANT`/`AI_ENGINE`/`AI_GATEWAY`/`AI_RUNTIME`/`DOMAIN` (the empty option of `AI_GATEWAY` reads `none`; a set gateway logs its endpoint with `logGatewayEndpoint`). `DOMAIN` is one of `DOMAINS` (`n8n.localhost`, `n8n.local`); written as anything but the first, it warns that the name does not resolve on its own.
- `AI_RUNTIME` first runs `detectPlatform` (info line `Detected …`), labels every option with `runtimeLabel` (a green `(detected)` on every runtime this machine can run, `(detected, recommended)` on every gpu runtime among them, the reason in yellow on one it cannot run, in the label since a clack `hint` shows on the focused row only) and warns after the write with `runtimeMismatch` and with `runtimeCheckWarnings` for a dependency the written runtime lacks. `warnStaleModels` (shared with `setup`) reports the `AI_MODELS` ids and the Assistant model the new runtime does not serve.
- `updateEnvContent` with that one key; write.
- `AI_ENGINE`/`AI_RUNTIME` then read the catalogue (a failure is a warning); `AI_ENGINE` prints where n8n reaches each model and both warn about `AI_MODELS` ids the new combination does not serve (kept as they are, pointer to `models select`) and, through `assistantStaleWarning`, about an activated Assistant whose model it no longer serves (pointer to `config N8N_ASSISTANT`).
- Every key but `DOMAIN` then warns about a `prompt` secret the new configuration requires and that is unset, and about a conditional link it requires and that is missing, naming `pnpm run setup` (`warnSecrets` over `checkSecrets`); it never prompts for a secret.
- Exit 1 on an unknown key or a rejected value (for `AI_MODELS` also a missing catalogue); a cancel leaves the file untouched.

## models read [filter] [--json]

- `readModelsCatalogue` (the shared catalogue, then the local `models.local.json` of `models add` when it exists; `{ local: false }` reads the shared one only, as the repository tests do), `listModels(catalogue, filter)`: engines in `AI_ENGINES` order, models in catalogue order, kept when the engine or id contains the filter, case-insensitive.
- Text: per record a header `<engine>/<id>` and `keyValue` lines for `model`, `label`, `args`, `memory`, `note`, `runtimes` (joined with `,`) when present, a blank line between records. `{ json: true }`: the records as one array. `console.log` once, nothing else on stdout.
- Exit 1 naming the file when the catalogue is missing or invalid, or the filter when nothing matches; 1 listing `read, select` on a missing or unknown sub-command.

## models select [ids]

- Read the root `.env` (missing: same error as `config`, exit 1) and the catalogue (error, exit 1).
- `ids` given: `validateModels` (`aiModelsSchema`, then every id served by the current engine on the current runtime), else error and exit 1 without a prompt.
- Otherwise `promptModels`: `detectPlatform` (info line `Detected …`), multiselect over the engine's entries (`modelOptions` with `memoryBudget(platform, runtime)`: an estimate above the docker memory on a cpu runtime, or above the VRAM or unified memory of the gpu on `gpu-nvidia`, is pointed out in yellow, never disabled), runtime-incompatible ones disabled, current ids preselected, skipped (`''`) when nothing runs on the runtime.
- `updateEnvContent` with `AI_MODELS` only; write; `logModelEndpoints`; after a prompt the `memoryWarnings` of the selection (vllm only: the summed estimates over the budget, and the `--gpu-memory-utilization` note on unified memory); a warning from `assistantStaleWarning` when the selection drops the model an activated Assistant runs on.
- Exit 1 on a rejected value or a missing `.env` or catalogue; a cancel leaves the file untouched.

## models add [id] [ollama-tag]

- `readModelsCatalogue` (both files merged), then the missing values asked with `text`: the tag (not empty), the id (`validateNewModelId`: `modelIdSchema`, not in either file) and, only when something was asked, an optional memory estimate (a positive number of GB). Given values are validated the same way and fail with exit 1 instead of a prompt.
- `addLocalModel` appends `{ id, label: tag, ollama: { model: tag, memory? } }` to `compose/models/models.local.json` (created with `$schema: ./models.schema.json`), never touching `models.json`; a warning when `AI_ENGINE` of the root `.env` is not ollama (a missing `.env` skips it); the outro names `models select <id>`.
- A cancel writes nothing. The id is never derived from the tag.

## machine info [--json]

- `machine(rest, { json }, options)` takes no `rootDir`: it reads no file, writes none and has no sub-command that repairs anything (`tests/machine.test.ts` guards this and that the Tiltfile does not call it). `options` are the `PlatformOptions` plus `cpus` (`os.cpus()` by default).
- `detectPlatform`, then `machineInfo(platform, cpus)`: the document of `src/schemas/machine.ts`, parsed by its schema, without the daemon's hostname and without CDI device ids that carry a gpu uuid.
- `--json` prints the document once with `console.log`; text prints `formatMachineInfo`: blocks `host`, `docker`, `gpu` (one per gpu), `runtimes` and `checks` (`relevantChecks(platform)`, omitted when empty) of `keyValue` lines.
- Exit 0 also without docker (`docker: null`, a `status=` line in text); exit 1 only on a missing or unknown sub-command.

## tilt resources

- `readRootConfig` (the root `.env` through `configSchema`), `readModelsCatalogue`, `secretDirectories` (which projects get a secrets button in the Tiltfile), `readAssistantEnv` (the model of the Assistant in `compose/n8n/.env`), `tiltResources(config, catalogue, secretDirs, assistantEnv)`: it fails on an `AI_MODELS` id not served by the engine on the runtime, listing the served ids, and with `N8N_ASSISTANT=true` on a stale Assistant model, and parses its result through `tiltResourcesSchema`.
- `console.log(JSON.stringify(plan, null, 2))`; no intro, no outro, nothing else on stdout.
- Exit 1 with the reason on a missing or invalid `.env`, catalogue or model id, or a stale Assistant model; 1 listing `resources` on a missing or unknown sub-command.

## secrets read [filter] [--json]

- `readSecretState`; an exact key (case-insensitive) prints only its values, otherwise `listSecrets(state, filter)` (substring of the directory or key; a filter equal to the directory of a manifest keeps that directory alone, which matters for `compose/n8n` and the nested `compose/n8n/assistant`) without the derived values, printed as the relative path of the file that holds the secrets (`.env` or `.env.secrets`) followed by `KEY=value` lines, groups separated by a blank line. The `related` keys of a secret are printed above it once per group (`relatedValue`: the `.env`, else the live or commented value of the template).
- With `{ json: true }` one array of `{ file, key, value, source, related? }` in the same order (`value` null while the key is absent, `related` only on an entry that declares it, an exact key narrows the array). `console.log` once, nothing else on stdout.
- Exit 1 naming the file when a matched `.env` or `.env.secrets` is missing, when nothing matches, or on an invalid manifest; 1 listing `read, set` on a missing or unknown sub-command.

## secrets set KEY [value]

- `readSecretState`; `KEY` must be a `generate` or `prompt` key that is not derived (a link is refused naming its source key, a derived key naming its input, an unknown key lists the keys).
- `value` given: written as `formatEnvValue` stores it (empty rejected, and a value with a single quote, a backslash or a line break: `valueProblem`). Otherwise one `password` prompt with the entry's `description`; a cancel writes nothing. A filled `rotation: never` key warns first.
- `setSecret` writes the key into its file, then every value derived from it (skipped while the hash still fits) and every link, logging `set`/`derived`/`linked` per file, never the value.
- Exit 1 on a missing key, an unknown, link or derived key, an empty or unstorable value, a missing `.env` or an invalid manifest.

## n8n export [--credentials]

- `exportN8n(rootDir, { run, credentials })`: `selectKinds(credentials)` is `workflows`, with `--credentials` preceded by `credentials`; only those kinds are exported, replaced on the host and counted (`credentials: 0` without the flag, an `export/credentials` of an earlier run stays untouched). `assertRunning` (`docker compose -p n8n ps --status running -q n8n`, an empty stdout is a stopped n8n), `createContainerDir` (`mkdir -m 700` as `node` under `/tmp`, one sub-folder per kind), then the server CLI per kind (`SERVER_COMMANDS`) through `exec -T -u node`. An exit with `No workflows|credentials found` (`isNothingFound`, read from the message, stdout and stderr of the error) is an empty kind, not a failure.
- Only then the host: `rm` of `export/<kind>`, `docker compose cp` out, `restrictToOwner` (`0700`, files `0600`: n8n writes with a zero umask). `removeContainerDir` runs in `finally` as `root` and only warns when it fails, naming plain text credentials only when they were moved.
- The command function logs the credential count and the plain text warning only with `--credentials`, and its outro names `pnpm run import --credentials` then.
- Exit 1 with the hint `pnpm run dev` when n8n is not running (`N8nError` carries the hint), or with the docker error, which holds the stderr of n8n.

## n8n import [--credentials] [--yes]

- `importN8n(rootDir, { run, confirm, credentials })`: `readExportCounts` (`*.json` per folder), the credential count zeroed without `--credentials` (an info line names files found in `export/credentials` and `pnpm run import --credentials`); nothing left to import fails before docker is asked. `assertRunning`, then `confirm(counts)`: `false` resolves with `undefined` and nothing is written.
- `createContainerDir`, `docker compose cp` of every kind with files, `chown -R node:node` as `root` (`docker cp` creates the files as root with the host modes), then the server CLI per kind in `KINDS` order, credentials before workflows. `removeContainerDir` in `finally`.
- The command function supplies `confirm`: `--yes` answers it; without a terminal (`interactive`, by default `process.stdin.isTTY`) it fails naming `--yes`, since clack ends the process with exit 0 on a prompt nobody answers; otherwise the clack `confirm` (default `false`).
- Exit 1 on an empty export, a stopped n8n, a missing terminal or a docker error; a declined or cancelled prompt exits 0.
- Change a flag of the server CLI only after reading its page ([n8n-docs](../../n8n-docs/SKILL.md) skill) and `n8n <command> --help` of the pinned image.

## reset

- `findEnvFiles`: `findFiles` for `.env` and for `.env.secrets`, list them, warn about the filled `generate` keys with `rotation` `manual` or `never` (a manifest problem is ignored here), `confirm` (default `false`), `rm` each.
- Exit 0; a cancel deletes nothing.
