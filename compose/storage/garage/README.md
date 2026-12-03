# garage

[Garage](https://garagehq.deuxfleurs.fr/) is a lightweight S3-compatible object store, intended for n8n's binary data in the `enterprise` variant (still to be wired up). Traefik serves the S3 API at `s3.<DOMAIN>` and the web endpoint at `s3web.<DOMAIN>`; the bundled [garage-webui](https://github.com/khairul169/garage-webui) at `s3ui.<DOMAIN>`. Both start on demand from the Tilt UI. Node configuration: one file per `DOMAIN`, [garage.n8n.localhost.toml](./garage.n8n.localhost.toml) and [garage.n8n.local.toml](./garage.n8n.local.toml), because garage reads its `root_domain` from the file only; the two differ in the `root_domain` of the S3 and web endpoints and nothing else, a test checks it. They hold no secret: the RPC secret and the admin and metrics tokens come from the [.env.template](./.env.template) keys that `pnpm run setup` fills. Routing: [SPEC.md](../../../SPEC.md#routing).

- Homepage: <https://garagehq.deuxfleurs.fr/>
- Repository: <https://git.deuxfleurs.fr/Deuxfleurs/garage>
- Docker image: <https://hub.docker.com/r/dxflrs/garage>
- Documentation: <https://garagehq.deuxfleurs.fr/documentation/quick-start/>
- API reference: [S3 compatibility](https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/), [admin API](https://garagehq.deuxfleurs.fr/api/garage-admin-v2.html)
- Releases: <https://git.deuxfleurs.fr/Deuxfleurs/garage/releases>

## garage-webui

- Repository: <https://github.com/khairul169/garage-webui>
- Docker image: <https://hub.docker.com/r/khairul169/garage-webui>
