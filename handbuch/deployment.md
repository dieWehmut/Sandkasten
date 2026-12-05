# Deployment

Deployment assets live in `einsatz/`.

## Bare-metal installer

For a Debian/Ubuntu x86_64 host, the supported clone-free entrypoint is
`werkzeug/install.sh`:

```sh
curl -fsSL https://cdn.jsdelivr.net/gh/dieWehmut/Sandkasten@main/werkzeug/install.sh -o sandkasten-install.sh \
  && chmod +x sandkasten-install.sh \
  && sudo ./sandkasten-install.sh
```

For an unattended one-command installation of the core language set:

```sh
set -o pipefail && curl -fsSL https://cdn.jsdelivr.net/gh/dieWehmut/Sandkasten@main/werkzeug/install.sh \
  | sudo bash -s -- --mode cli --languages core --non-interactive
```

Use `--mode webui --languages web --non-interactive` to install the WebUI preset
instead. Omitting arguments starts the interactive setup.

With no arguments the installer is interactive: it asks for the deployment
mode (`cli` or `webui`) and then the language selection. The language prompt
accepts comma- or space-separated names, one-based menu numbers, ranges such
as `1-10`, and the `core`, `web`, and `all` presets. The same choices can be
passed non-interactively:

```sh
sudo ./werkzeug/install.sh --mode cli --languages core --non-interactive
sudo ./werkzeug/install.sh --mode webui --languages python,typescript --non-interactive
```

`--mode cli|webui` selects backend-only or backend-plus-WebUI deployment.
`--languages LIST` validates and selects runtimes; `--dry-run` parses these
options and prints the selected mode, languages, and command without changing
the host. Existing `deploy.sh` commands remain compatible and forward to this
installer.

In `webui` mode the installer validates and atomically copies the checked-in
`apps/web/dist/` payload to `/opt/sandkasten/webui` (override with
`SANDKASTEN_WEBUI_DIR`). The payload must contain exactly four regular files:
`index.html`, `app.js`, `styles.css`, and `config.js`; missing files, extra
entries, nested directories, and symlinks are rejected before the existing
managed installation is replaced. Nginx serves that directory and proxies
`/v1/` and `/healthz` to the API. The installer replaces the staged `config.js`
with an explicit `globalThis.location.origin` API endpoint, so the client uses
the same-origin backend without CORS while a blank static payload remains
editor-only. The server installer does not run Node/npm or download frontend
packages. `cli` mode installs no static files or WebUI Nginx location.

Build and verify the Vue 3/TypeScript application before publishing a new
distribution:

```sh
cd apps/web
npm ci
npm test
npm run typecheck
npm run build
cd ../..
bash scripts/webui-build-test.sh --test
```

The committed `apps/web/dist/` files must match a clean production build.

## GitHub Pages WebUI

The repository publishes the built Vue client at
<https://diewehmut.github.io/Sandkasten/> through
`.github/workflows/pages.yml`. Enable **Settings -> Pages -> GitHub Actions**
once; pushes to `main` and manual workflow dispatches run `npm ci`, unit tests,
the Vite production build, distribution checks, and then publish the four-file
artifact. Before the first deployment, add the repository variable
`SANDKASTEN_API_BASE_URL` under **Settings -> Secrets and variables -> Actions ->
Variables**. It is public runtime configuration and is embedded into
`config.js`, so set only a public HTTPS API origin or path prefix, never a token
or other credential.

For a Pages site calling a separately hosted API, configure the API with
`SANDKASTEN_API_CORS_ORIGINS=https://diewehmut.github.io` (plus any local origins
you need). The API endpoint must be HTTPS; the CORS allow-list uses the Pages
origin without the `/Sandkasten/` path. If WebUI mode is installed behind the
same Nginx origin instead, no cross-origin request is needed.

The WebUI action labelled **Stop polling** aborts only browser-side monitoring;
it does not cancel the server job. A known job ID can be resumed from the same
page session.

The installer also supports `status`, `restart`, `languages`/`reconfigure`,
`domain`, and `uninstall` subcommands. To remove a deployment, use
`sudo ./werkzeug/install.sh uninstall` (or `werkzeug/uninstall.sh`); the
uninstaller supports interactive confirmation, `--dry-run`, and `--purge`.

## Images

Build the API and runner images from the repository root:

```sh
docker build -f einsatz/docker/api.Dockerfile -t sandkasten-api:dev .
docker build -f einsatz/docker/laeufer.Dockerfile -t sandkasten-laeufer:dev .
```

Start Compose with both optional service profiles:

```sh
docker compose -f einsatz/docker-compose.dev.yaml --profile api --profile runner up -d --build
```

The API returns `200 OK` from `/healthz` and checks PostgreSQL during startup. Its distroless image has no shell, curl, or wget, so Compose does not define an in-container HTTP healthcheck. The runner check uses its existing `pg_isready` binary and only tests PostgreSQL connectivity.

```sh
curl --fail --silent http://localhost:8080/healthz
docker compose -f einsatz/docker-compose.dev.yaml --profile runner exec laeufer \
  sh -c 'pg_isready -d "$DATABASE_URL" -t 3'
```

Remove stale Sandkasten images and unused BuildKit cache after repeated runtime builds:

```sh
make docker-clean
PRUNE_BUILDKIT_ALL=1 make docker-clean
```

Current assumptions:

- Checked-in Go protobuf/gRPC bindings are generated from `vertrag/`; run `./werkzeug/development/gen-proto.sh` after contract changes.
- The runner image includes Go plus toolchains/interpreters for Assembly, Bash/Shell, C, Cangjie, Clojure, CSS/PostCSS, C++, C#, Coq, Crystal, Dart, Elixir, Erlang, F#, Fortran, GDScript/Godot, Gleam, GNU Octave, Graphviz DOT, Haskell, HTML, Java, JavaScript, Julia, Kotlin, LaTeX/Tectonic plus Poppler SVG conversion, Lean4, Lua, Markdown/Mermaid, MDX, Mojo, Next.js, Nextflow, Nim, OCaml, Pascal/Free Pascal, Perl, PHP, Prolog, Python, QML/Qt, R, Racket, Ruby, Rust, Scala, SCSS/Sass, SQL/SQLite, Swift, Tailwind CSS, TypeScript, TSX/React, Typst, V, Vue 3, WDL, and Zig execution.
- Bare-metal or systemd runners must provide the same runtime commands on `LAEUFER_RUNTIME_PATH`. Document renderers also need globally resolvable Node packages under `NODE_PATH`, a warmed Gleam Hex cache at `/opt/sandkasten/gleam-cache`, a Tectonic bundle/cache usable with `tectonic --only-cached`, and `pdftocairo` from Poppler for LaTeX SVG output.
- Replace the `v0.0.0` placeholder in both the API and runner manifests with the same published version, such as `v0.1.0`. Do not deploy mutable tags such as `latest` or `dev`, or upgrade only one of the images.
- API and runner use `imagePullPolicy: Always` to resolve and verify the selected release when scheduling. Publish each immutable version tag once. For a stronger supply-chain guarantee, replace the tag with an image digest.
- Validate the commands below against the target cluster before maintenance. The probes check the API HTTP process and PostgreSQL connectivity; they do not replace a job submission and result check.

### Upgrade

Run these commands from the repository root. Replace `vX.Y.Z` with the new version and `vA.B.C` with the currently running version. Use published images that have passed verification.

Record the current images and back up PostgreSQL. Store backups in controlled storage outside the cluster; the local filename below is an example:

```sh
kubectl -n sandkasten get deployment sandkasten-api \
  -o jsonpath='{.spec.template.spec.containers[?(@.name=="api")].image}{"\n"}'
kubectl -n sandkasten get daemonset sandkasten-laeufer \
  -o jsonpath='{.spec.template.spec.containers[?(@.name=="laeufer")].image}{"\n"}'
kubectl -n sandkasten exec statefulset/sandkasten-postgres -- \
  sh -ec 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > sandkasten-before-vX.Y.Z.dump
test -s sandkasten-before-vX.Y.Z.dump
```

Replace both image versions in a working copy, then render and validate the manifests. Delete the completed, fixed-name migration Job before applying so the upgrade runs the idempotent `speicher/schema.sql` again:

```sh
kubectl kustomize einsatz/k8s > /tmp/sandkasten-vX.Y.Z.yaml
kubectl apply --dry-run=server -f /tmp/sandkasten-vX.Y.Z.yaml
kubectl -n sandkasten delete job sandkasten-migrate --ignore-not-found
kubectl apply -f /tmp/sandkasten-vX.Y.Z.yaml
kubectl -n sandkasten wait --for=condition=complete job/sandkasten-migrate --timeout=10m
kubectl -n sandkasten rollout status deployment/sandkasten-api --timeout=5m
kubectl -n sandkasten rollout status daemonset/sandkasten-laeufer --timeout=5m
```

Confirm that the API, runner, and migration are healthy, then submit a job and verify its result. If a step fails, retain its logs and stop further workload or node changes.

### Rollback and restore

Before a new migration has run, or after verifying that its schema changes are backward-compatible additions, restore both manifests to `vA.B.C`. Render and apply the old manifests, rerun the migration Job, and wait for both rollouts using the commands above. A database restore is not part of a routine application rollback.

If a migration changed or removed data required by the old version, stop writes and restore the pre-upgrade backup. This discards writes made after the backup. Confirm the backup file and recovery point before proceeding:

```sh
kubectl -n sandkasten scale deployment/sandkasten-api --replicas=0
kubectl -n sandkasten exec -i statefulset/sandkasten-postgres -- \
  sh -ec 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --no-privileges' \
  < sandkasten-before-vX.Y.Z.dump
```

Runner database probes can fail and restart runner Pods while PostgreSQL is being restored. After the restore, apply the `vA.B.C` manifests, recreate the migration Job, and wait for the API and runner. Verify both image versions, `/healthz`, runner `pg_isready` probes, and a job submission with its result.

## Local Development

Start Postgres and load `speicher/schema.sql`:

```sh
./werkzeug/development/dev-up.sh
```

Start optional images when their build dependencies are available:

```sh
./werkzeug/development/dev-up.sh --with-api
./werkzeug/development/dev-up.sh --with-api --with-runner
```

Run the local end-to-end Go execution smoke test after Postgres is reachable:

```sh
./werkzeug/smoke/smoke-go.sh
```

The smoke script builds the API and runner locally, starts both processes, submits `beispiele/go-hello`, and requires a `SUCCEEDED` job with `hello, Sandkasten` output.

Run the full language smoke when all supported local toolchains are installed:

```sh
./werkzeug/smoke/smoke-languages.sh
```

Run a single runtime or a small batch while adding toolchains incrementally:

```sh
SMOKE_LANGUAGES=ocaml ./werkzeug/smoke/smoke-languages.sh
SMOKE_LANGUAGES="markdown graphviz typst" ./werkzeug/smoke/smoke-languages.sh
createdb sandkasten_smoke
DATABASE_URL=postgres://sandkasten:sandkasten@localhost:5432/sandkasten_smoke?sslmode=disable SANDKASTEN_ADDR=127.0.0.1:50052 SANDKASTEN_HTTP_ADDR=127.0.0.1:8081 SMOKE_LANGUAGES=ocaml ./werkzeug/smoke/smoke-languages.sh
dropdb sandkasten_smoke
```

The full smoke submits source through the HTTP API for `go`, `bash`, `cangjie`, `clojure`, `css`, `c`, `cpp`, `csharp`, `coq`, `crystal`, `dart`, `elixir`, `erlang`, `fsharp`, `fortran`, `gdscript`, `gleam`, `graphviz`, `haskell`, `html`, `java`, `javascript`, `julia`, `kotlin`, `latex`, `lean4`, `lua`, `markdown`, `mdx`, `mojo`, `nextjs`, `nextflow`, `nim`, `octave`, `ocaml`, `pascal`, `assembly`, `perl`, `php`, `prolog`, `python`, `qml`, `r`, `racket`, `ruby`, `rust`, `scala`, `scss`, `sql`, `swift`, `tailwindcss`, `typst`, `typescript`, `tsx`, `vlang`, `vue3`, `wdl`, and `zig`.

Verify runner parallelism against a live HTTP API with:

```sh
node ./werkzeug/smoke/smoke-concurrency.mjs
```

The smoke submits four Bash jobs that each sleep for three seconds. It fails if wall time looks serialized or if fewer than two active jobs are observed at once.

## Kubernetes

1. Build and push images.
2. Replace placeholder images in `einsatz/k8s/04-api.yaml` and `einsatz/k8s/06-laeufer.yaml`.
3. Replace all values in `einsatz/k8s/02-secret.placeholder.yaml`.
4. Label and taint dedicated runner nodes:

```sh
kubectl label node <node> sandkasten.dev/runner=true
kubectl taint node <node> sandkasten.dev/runner=true:NoSchedule
```

5. Apply manifests:

```sh
kubectl apply -k einsatz/k8s
```

6. The `sandkasten-migrate` Job loads `speicher/schema.sql` through a generated ConfigMap. The bootstrap runs in one transaction with an advisory lock. A completed v1 Job cannot be replayed against the same database because its schema objects already exist. Start from an empty database, or restore and separately apply versioned migrations after taking a backup. See [Database operations](database-operations.md).

## Kubernetes Components

- Namespace: `sandkasten`.
- Postgres StatefulSet and ClusterIP service.
- API Deployment and ClusterIP gRPC service.
- Runner DaemonSet constrained to dedicated nodes.
- Migration Job for the v1 Postgres schema.
- ServiceAccount for the runner with no Kubernetes API token mounted.

The v1 manifests intentionally do not expose the API publicly. Add an internal load balancer, ingress, or port-forwarding layer according to the deployment environment.

## Tooling compatibility paths

Canonical scripts are grouped by purpose under `werkzeug/development/`,
`werkzeug/quality/`, `werkzeug/security/`, and `werkzeug/smoke/`. Historical
root-level names such as `werkzeug/dev-up.sh`, `werkzeug/test.sh`, and
`werkzeug/smoke-go.sh` remain thin compatibility wrappers and forward to the
canonical scripts, so existing automation continues to work.
