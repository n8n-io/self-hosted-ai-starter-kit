# n8n-starter

A minimal CLI for the n8n self-hosted-ai-starter-kit docker repository.

## Development

- Install dependencies:

```bash
pnpm install
```

- Run the unit tests:

```bash
pnpm test
```

- Build the CLI:

```bash
pnpm build
```

- Run the built CLI:

```bash
pnpm start -- --help
```

### Scripts

All scripts are defined in [package.json](./package.json) and run with `pnpm run <script>`:

| Script | Description |
| --- | --- |
| `build` | Bundle `src/index.ts` to `dist/index.mjs` with [tsdown](https://tsdown.dev/) |
| `dev` | Rebuild automatically on source changes (`tsdown --watch`) |
| `start` | Run the built CLI (`node dist/index.mjs`), e.g. `pnpm start -- setup` |
| `test` | Run the unit tests once with [vitest](https://vitest.dev/) |
| `typecheck` | Type-check the sources without emitting (`tsc --noEmit`) |
| `release` | Bump the version and tag a release with [bumpp](https://github.com/antfu-collective/bumpp) |

## Usage

From the repository root the CLI runs through the root scripts (`pnpm run setup`, `pnpm run config`, `pnpm run export`, ...); `pnpm run cli <command>` runs any command, and `n8n-starter` below stands for `node dist/index.mjs`.

```bash
n8n-starter --help
n8n-starter config --help
n8n-starter setup
n8n-starter verify
n8n-starter config
n8n-starter config N8N_VARIANT enterprise
n8n-starter config N8N_ASSISTANT true anthropic/claude-opus-5-5
n8n-starter models read vllm --json
n8n-starter models select qwen3-5-0-8b
n8n-starter secrets read compose/n8n
n8n-starter secrets set N8N_LICENSE_ACTIVATION_KEY
n8n-starter machine info --json
n8n-starter n8n export
n8n-starter n8n import --credentials --yes
n8n-starter tilt resources
n8n-starter reset
```

The command line is `n8n-starter <command> [sub-command] [value] [options]`. `--help` prints one line per command; `<command> --help` (or `help <command>`) adds the notes, examples and options of that command.

### Commands

What each command does in detail (what it writes, when it exits with code 1, what the Tiltfile reads) is the contract in the [CLI section of SPEC.md](../../SPEC.md#n8n-starter-cli-packagescli). The descriptions below are the ones of `COMMAND_HELP` in [src/help.ts](./src/help.ts).

| Command | Description |
| --- | --- |
| `setup` | Create the .env files, their secrets and the docker networks |
| `verify [--json]` | Check the tools, .env files, secrets and docker networks |
| `reset` | Delete every generated .env and .env.secrets file |
| `config [KEY] [value]` | Change a setting of the root .env |
| `models read [filter] [--json]` | List the model catalogue |
| `models select [ids]` | Choose the models that start with the stack |
| `models add [id] [ollama-tag]` | Add an ollama model for this machine only |
| `secrets read [filter] [--json]` | Print the secrets |
| `secrets set KEY [value]` | Set a secret |
| `machine info [--json]` | Print the host, docker, the gpus and the usable runtimes |
| `n8n export [--credentials]` | Export the workflows of the running n8n to export/ |
| `n8n import [--credentials] [--yes]` | Import the workflows of export/ into the running n8n |
| `tilt resources` | Print the Tilt resource plan as JSON (read by the Tiltfile) |
| `help [command]` | The same as `--help` |

The commands work on the current working directory: run them from the repository root.

### Options

| Option | Description |
| --- | --- |
| `-h`, `--help` | Show help, also for one command (`config --help`) |
| `-v`, `--version` | Show the version |
| `-q`, `--quiet` | Only log errors |
| `--log-level <lvl>` | `silent`, `error`, `warn`, `info` (default) or `debug`; prompts are never silenced |
| `--json` | Print JSON (`verify`, `models read`, `secrets read`, `machine info`) |
| `-y`, `--yes` | Skip the confirmation (`n8n import`) |
| `--credentials` | Include the credentials, in plain text (`n8n export`, `n8n import`) |

A command that logged a warning ends with their number (`▲  2 warnings`), so one that scrolled away is not missed.

## Libraries

- [@bomb.sh/args](https://www.npmjs.com/package/@bomb.sh/args) - A <1kB library for parsing CLI flags
- [bcryptjs](https://www.npmjs.com/package/bcryptjs) - bcrypt in plain JavaScript, the library n8n checks a password with; hashes the owner password
- [@clack/prompts](https://www.npmjs.com/package/@clack/prompts) - Effortlessly build beautiful command-line apps
- [portless](https://www.npmjs.com/package/portless) - Local development with .localhost domains and https certificate support
- [zod](https://www.npmjs.com/package/zod) - TypeScript-first schema validation with static type inference
