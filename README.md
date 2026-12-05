# Self-hosted AI starter kit

**Self-hosted AI Starter Kit v2** is an open-source Docker Compose service catalogue, curated by n8n, that runs a complete local AI and low-code environment on your own machine: [n8n](https://n8n.io/) with local AI models served by [Ollama](https://ollama.com/) or [vLLM](https://docs.vllm.ai/), plus the storage and supporting services n8n needs. [Tilt](https://tilt.dev/) runs the whole catalogue with one command, and the `n8n-starter` CLI takes care of the configuration.

This page gets you running. The architecture and every rule behind it are in [SPEC.md](./SPEC.md). Looking for v1? Its guide is kept in [assets/README.legacy.md](./assets/README.legacy.md).

## Highlights

- **Private by default**: models, workflows and data stay on your machine, for example to summarise company PDFs, analyse financial documents or run scheduling agents and Slack bots.
- **One command to run**: Tilt starts, watches and tears down the stack; optional services stay visible and start with one click.
- **Four n8n variants**, from a single container on SQLite to queue mode with workers and the enterprise license.
- **Ollama or vLLM** with a shared model catalogue, on Apple silicon, x86 CPUs, NVIDIA and AMD GPUs.
- **The n8n Assistant** as an option, on a cloud model or on one of your local models.
- **No manual setup**: the `n8n-starter` CLI generates every `.env` file with random secrets, creates the docker networks and changes the settings interactively.

## What's included

Grouped like the [compose/](./compose/) directory. Services marked *on demand* are listed in the Tilt UI and start when you click them.

| Group | Services |
| --- | --- |
| `proxy` | [Traefik](./compose/proxy/traefik/README.md), routing `<service>.n8n.localhost` to every exposed container, behind a read-only [docker-socket-proxy](./compose/proxy/docker-socket-proxy/README.md) |
| `n8n` | [n8n](./compose/n8n/README.md) in one of four variants, optionally with the [n8n Assistant](./compose/n8n/assistant/README.md) |
| `storage` | [PostgreSQL](./compose/storage/postgres/README.md) and [Redis](./compose/storage/redis/README.md) for the variants that need them; on demand [pgAdmin](./compose/storage/pgadmin/README.md), [Redis Insight](./compose/storage/redis-insight/README.md) and [Garage](./compose/storage/garage/README.md) S3 storage |
| `services` | [Qdrant](./compose/services/qdrant/README.md) vector store (on demand) |
| `models` | [Ollama](./compose/models/ollama/README.md) or [vLLM](./compose/models/vllm/README.md) serving the models of the [catalogue](./compose/models/README.md), today Qwen3.5 in 0.8B, 2B and 4B; optionally the [LiteLLM](./compose/models/litellm/README.md) gateway in front of them |

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) Engine 25.0 or newer with Docker Compose 2.24 or newer (Docker Desktop keeps both current).
- [Tilt](https://docs.tilt.dev/install.html) 0.37.7 or newer.
- [Node.js](https://nodejs.org/) 24 or newer and [pnpm](https://pnpm.io/) 10 (`corepack enable` picks the pinned version).
- For a GPU: the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) (its `nvidia` docker runtime or its CDI spec, which DGX OS ships), or ROCm on Linux for AMD.
- Memory for the models you select: `pnpm run models select` shows the estimate of every model next to the memory of your Docker VM, or of your NVIDIA GPU (its VRAM, or the unified memory of a machine such as the DGX Spark).

`pnpm run verify` checks the versions. Why these minimums: [SPEC.md](./SPEC.md#quickstart).

## Quickstart

```bash
git clone https://github.com/n8n-io/self-hosted-ai-starter-kit.git
cd self-hosted-ai-starter-kit
pnpm install
pnpm run build   # the n8n-starter CLI
pnpm run setup   # .env files, secrets, n8n's .volumes/ folders and docker networks
pnpm run dev     # Tilt starts the stack, Ctrl+C stops it
```

- The Tilt UI is at `http://localhost:10350`, n8n at `http://n8n.localhost` once it is healthy.
- Sign in as the instance owner: `pnpm run secrets read compose/n8n` prints the email and the password that `setup` generated. The owner is managed from `compose/n8n/.env`; change the password with `pnpm run secrets set N8N_INSTANCE_OWNER_PASSWORD`.
- Ctrl+C removes the containers. The `.env` files, the docker networks and the data in `.volumes/` stay.
- No model starts until you pick one: `pnpm run models select`.

## Configure

Seven settings in the root `.env` steer the stack. `pnpm run config` changes them, also while `pnpm run dev` is running:

| Setting | Chooses |
| --- | --- |
| `N8N_VARIANT` | the n8n variant: `dev`, `build`, `community` or `enterprise` |
| `N8N_ASSISTANT` | the n8n Assistant, `false` or `true`, and its model |
| `AI_MODELS` | the models that start with the stack, none by default |
| `AI_ENGINE` | the model server: `ollama` or `vllm` |
| `AI_GATEWAY` | an optional gateway in front of the models: `litellm` |
| `AI_RUNTIME` | the hardware: `cpu-arm64`, `cpu-x86-64`, `gpu-nvidia` or `gpu-amd`; `setup` detects it |
| `DOMAIN` | `n8n.localhost` or `n8n.local` |

```bash
pnpm run config                     # asks which setting, then for its value
pnpm run config N8N_VARIANT build   # or name the setting and its value
pnpm run models select              # pick the models from the catalogue
```

Everything else (image versions, credentials, license keys) lives in the `.env` next to the compose file it belongs to, for example [compose/n8n/.env.template](./compose/n8n/.env.template). The full picture: [Configuration in SPEC.md](./SPEC.md#configuration).

### n8n variants

| Variant | What you get |
| --- | --- |
| `dev` | one n8n container on SQLite, JavaScript Code nodes only |
| `build` | PostgreSQL and the external task runner, which adds Python Code nodes |
| `community` | queue mode on Redis: a worker and a webhook processor at `hooks.<DOMAIN>` |
| `enterprise` | `community` with the license: `pnpm run secrets set N8N_LICENSE_ACTIVATION_KEY` |

`dev` keeps its data in SQLite and the other variants in PostgreSQL, so workflows do not follow a switch between them. Carry them over while n8n is running:

```bash
pnpm run export                     # every workflow of the running n8n into export/
pnpm run config N8N_VARIANT build   # switch, then wait until n8n is up again
pnpm run import                     # asks first: workflows with the same id are overwritten
```

Imported workflows arrive unpublished. Add `--credentials` to both commands to carry the credentials too: they are written to `export/credentials` in plain text, so delete that folder when you are done. More in [SPEC.md](./SPEC.md#composen8n-variants).

### Models

Ollama pulls every selected model into one server; vLLM runs one container per model and needs more memory on a CPU. This is how n8n reaches them:

| Model server | Credential in n8n | Base URL | API key |
| --- | --- | --- | --- |
| Ollama | Ollama | `http://ollama:11434` | none |
| vLLM | OpenAI | `http://vllm-<id>:8000/v1`, for example `http://vllm-qwen3-5-0-8b:8000/v1` | `pnpm run secrets read VLLM_API_KEY` |
| LiteLLM gateway (`pnpm run config AI_GATEWAY litellm`) | OpenAI, one for every model | `http://litellm:4000/v1`, the model name is its id | `pnpm run secrets read LITELLM_MASTER_KEY` |
| Ollama running natively on macOS | Ollama | `http://host.docker.internal:11434` | none |

Docker on a Mac has no access to the Apple GPU, so the kit's Ollama and vLLM run on the CPU there, which is slow for larger models. For GPU speed, install Ollama natively, leave `AI_MODELS` empty and use the last row above.

`pnpm run models read` lists the catalogue, and `pnpm run models select` prints the endpoint of every model you picked. To run an ollama model the catalogue does not list, add it for your machine: `pnpm run models add qwen3-6-35b-a3b qwen3.6:35b-a3b`, then `pnpm run models select qwen3-6-35b-a3b`. It lands in the gitignored `compose/models/models.local.json`. Memory, runtimes and adding a model: [SPEC.md](./SPEC.md#composemodels-engines-and-the-model-catalogue).

### n8n Assistant

```bash
pnpm run config N8N_ASSISTANT                                  # asks for the model
pnpm run config N8N_ASSISTANT true anthropic/claude-opus-5-5   # a cloud model ...
pnpm run secrets set N8N_INSTANCE_AI_MODEL_API_KEY             # ... and the API key of its provider
pnpm run config N8N_ASSISTANT true qwen3-5-4b                  # or one of AI_MODELS
pnpm run config N8N_ASSISTANT false                            # off again
```

This runs n8n with the [n8n Assistant](https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant) in any variant, together with its sandbox and SearXNG for web search. The sandbox runner is a privileged Docker-in-Docker container, which n8n documents as [for development and testing only](https://docs.n8n.io/deploy/host-n8n/install-options/install-using-docker-compose): keep it off shared and internet-facing hosts. More in [SPEC.md](./SPEC.md#the-n8n-assistant-n8n_assistant).

### Secrets

`setup` generates every secret. `pnpm run secrets read [filter]` prints them (`pnpm run secrets read vllm`, or an exact key for only its value) and `pnpm run secrets set <KEY>` sets the ones only you know, such as the enterprise license key. In the Tilt UI every service with secrets has a `secrets` button that prints them into its log.

## Service URLs

With the default `DOMAIN=n8n.localhost`:

| URL | Service |
| --- | --- |
| `http://n8n.localhost` | n8n |
| `http://localhost:10350` | Tilt UI |
| `http://traefik.n8n.localhost` | Traefik dashboard |
| `http://pgadmin.n8n.localhost` | pgAdmin |
| `http://redisinsight.n8n.localhost` | Redis Insight |
| `http://litellm.n8n.localhost/ui` | LiteLLM dashboard, with `AI_GATEWAY=litellm` |
| `http://s3.n8n.localhost`, `http://s3web.n8n.localhost`, `http://s3ui.n8n.localhost` | Garage S3 API, static web hosting and web UI |

Browsers resolve `*.localhost` on their own; command-line tools such as `curl` may need a hosts file entry. `DOMAIN=n8n.local` needs every hostname in your hosts file and does not open the stack to your network: [Routing in SPEC.md](./SPEC.md#routing) has the example and compares the two.

## Coming from v1

`pnpm run config` replaces the compose profiles of v1:

| v1 | v2 |
| --- | --- |
| `docker compose --profile gpu-nvidia up` | `AI_RUNTIME=gpu-nvidia` |
| `docker compose --profile gpu-amd up` | `AI_RUNTIME=gpu-amd` |
| Mac / Apple silicon: `docker compose up` | `AI_RUNTIME=cpu-arm64` (the default) |
| `docker compose --profile cpu up` | `AI_RUNTIME=cpu-x86-64` |
| Ollama only | `AI_ENGINE=ollama` or `AI_ENGINE=vllm` |
| Llama 3.2 pulled on start | `AI_MODELS`, picked with `pnpm run models select` |

## Repository layout

```text
.
├── Tiltfile            # runs every compose project
├── .env.template       # the seven settings, copied to .env by setup
├── compose/            # the service catalogue, one compose project per directory
│   ├── proxy/          # traefik, docker-socket-proxy
│   ├── n8n/            # one compose file per variant, assistant/
│   ├── storage/        # postgres, pgadmin, redis, redis-insight, garage
│   ├── services/       # qdrant
│   └── models/         # models.json, ollama/, vllm/, litellm/
├── packages/cli/       # the n8n-starter CLI
├── export/             # the workflows of `pnpm run export`
└── .volumes/           # runtime data of every service, gitignored
```

How it fits together, with the reasoning in [SPEC.md](./SPEC.md):

- **One compose project per service**, with a pinned image, a healthcheck and its own `.env`. Every one of them also runs with plain `docker compose`, without Tilt.
- **The root `.env` steers, the CLI generates the rest**: each service `.env` comes from a committed `.env.template`, its secrets from the `.env.json` beside it. Generated files are never committed.
- **Tilt orchestrates and creates nothing**: `setup` creates the files and networks, `verify` checks them, and Tilt runs that check before it starts anything.
- **Two docker networks behind Traefik**, the only service that publishes a port (`80` on `127.0.0.1`), routing every exposed service at `<service>.<DOMAIN>`.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm run setup` | create the missing `.env` files, secrets, n8n's `.volumes/` folders and docker networks; safe to re-run |
| `pnpm run dev` | start the stack with Tilt, Ctrl+C stops it |
| `pnpm run verify` | check the tools, `.env` files, secrets, networks and what `AI_RUNTIME` depends on, changing nothing |
| `pnpm run machine info` | print what this machine is (host, Docker, GPUs) and which `AI_RUNTIME` it can run; `--json` for a script, safe to paste into an issue |
| `pnpm run config [KEY] [value]` | change a setting of the root `.env` |
| `pnpm run models read`, `models select`, `models add <id> <ollama-tag>` | list the model catalogue, choose the models that start, add an ollama model for this machine only |
| `pnpm run secrets read`, `secrets set <KEY>` | print the secrets, set one |
| `pnpm run export`, `pnpm run import` | move workflows between the running n8n and `export/` |
| `pnpm run reset` | delete every generated `.env` after a confirmation; back up the secrets your data depends on with `pnpm run secrets read` first |
| `pnpm run cli --help` | every command of the CLI; `pnpm run cli <command> --help` adds examples |
| `pnpm run build`, `test`, `lint` | build the CLI, run its tests, lint the compose catalogue |

## Upgrading

```bash
git pull
pnpm install
pnpm run build
pnpm run setup   # adds new .env files and secrets, keeps yours
pnpm run dev
```

Compare your `.env` files with their templates for new keys. Image versions are pinned in the per-service `.env` files (`N8N_VERSION` in `compose/n8n/.env`, `OLLAMA_VERSION`, `VLLM_VERSION`, `QDRANT_VERSION`): bump them there, and a running `pnpm run dev` recreates the containers. To start over, run `pnpm run reset` and delete `.volumes/`.

If you created your n8n owner in the browser with an earlier checkout, the next start replaces it with the owner of `compose/n8n/.env`: [Configuration in SPEC.md](./SPEC.md#configuration) says how to keep your account.

## Tips

- Optional services (pgAdmin, Redis Insight, Qdrant, Garage, and the Ollama server while `AI_MODELS` is empty) are listed in the Tilt UI and start with one click.
- If `pnpm run dev` reports that port `10350` is in use, an earlier Tilt session is still running: use its UI, or stop it with Ctrl+C in that terminal first.
- Keep the runtime data on another disk with `VOLUMES_PATH=/path/to/volumes pnpm run dev`.
- More modules in the Code node: the allowlists are listed in [compose/n8n/.env.template](./compose/n8n/.env.template); packages the runners image does not ship need an [extended runners image](https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-task-runners#adding-extra-dependencies).

## Contributing

- [SPEC.md](./SPEC.md) is the source of truth for the architecture and its rules: read the section behind what you change and update it in the same change.
- Run `pnpm run lint` after a change under `compose/`, and `pnpm run test` plus `pnpm --filter n8n-starter-cli run typecheck` after a change to the CLI ([packages/cli/README.md](./packages/cli/README.md)). CI runs lint, build and test.
- Coding agents start from [AGENTS.md](./AGENTS.md) and the skills in [.agents/skills/](./.agents/skills/).

## Learn more

- [n8n documentation](https://docs.n8n.io/) and the [n8n community forum](https://community.n8n.io/)
- [Tilt documentation](https://docs.tilt.dev/)
- [docker-compose-linter (dclint)](https://github.com/zavoloklom/docker-compose-linter)
- [compose-lint](https://github.com/tmatens/compose-lint)
- [self-hosted-ai-starter-kit on GitHub](https://github.com/n8n-io/self-hosted-ai-starter-kit)

## Roadmap

- `pnpm run secrets rotate` for the secrets that may change after the first start.
- Grow the model catalogue, for example an embedding model for `gpu-nvidia`.
- Wire up the enterprise variant: binary data on Garage (S3), external secrets, multi-main behind Traefik sticky sessions.
