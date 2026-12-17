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
- Production runners require a populated toolchain rootfs (`LAEUFER_ROOTFS`, root-owned `0755`) containing the language toolchains, shared libraries, and precreated `/workspace`, `/tmp`, `/proc`, `/dev`, and `/.sandkasten-empty` directories. `werkzeug/rootfs/prepare-rootfs.sh --source / --target /opt/sandkasten/rootfs` provisions it from the deployed host toolchains or runner image; `werkzeug/deploy.sh` runs it automatically and Kubernetes runs it in the `prepare-rootfs` initContainer before mounting `/opt/sandkasten/rootfs` read-only.
- The local Compose runner has no rootfs asset and explicitly sets `LAEUFER_REQUIRE_ROOTFS=0`; its named volume only stores runner state, so existing volumes do not need a rootfs directory. Do not use that downgrade on production runner nodes.
- The runner image includes Go plus toolchains/interpreters for Assembly, Bash/Shell, C, Cangjie, Clojure, CSS/PostCSS, C++, C#, Coq, Crystal, Dart, Elixir, Erlang, F#, Fortran, GDScript/Godot, Gleam, GNU Octave, Graphviz DOT, Haskell, HTML, Java, JavaScript, Julia, Kotlin, LaTeX/Tectonic plus Poppler SVG conversion, Lean4, Lua, Markdown/Mermaid, MDX, Mojo, Next.js, Nextflow, Nim, OCaml, Pascal/Free Pascal, Perl, PHP, Prolog, Python, QML/Qt, R, Racket, Ruby, Rust, Scala, SCSS/Sass, SQL/SQLite, Swift, Tailwind CSS, TypeScript, TSX/React, Typst, V, Vue 3, WDL, and Zig execution.
- Bare-metal or systemd runners must provide the same runtime commands on `LAEUFER_RUNTIME_PATH`. Document renderers also need globally resolvable Node packages under `NODE_PATH`, a warmed Gleam Hex cache at `/opt/sandkasten/gleam-cache`, a Tectonic bundle/cache usable with `tectonic --only-cached`, and `pdftocairo` from Poppler for LaTeX SVG output.
- Replace the `v0.0.0` placeholder in both the API and runner manifests with the same published version, such as `v0.1.0`. Do not deploy mutable tags such as `latest` or `dev`, or upgrade only one of the images.
- API and runner use `imagePullPolicy: Always` to resolve and verify the selected release when scheduling. Publish each immutable version tag once. For a stronger supply-chain guarantee, replace the tag with an image digest.
- Validate the commands below against the target cluster before maintenance. The probes check the API HTTP process and PostgreSQL connectivity; they do not replace a job submission and result check.

### Stop database writers

Schedule maintenance, take the API out of traffic, and disable any external worker, scheduled migration, or administrative writer. Quiesce jobs according to the release or recovery plan. Stop the API and use a temporary node selector to remove the runner pods. The selector must match no node. Keep it in place until database checks pass and the intended workload manifests are applied.

```sh
set -e
matching_nodes=$(kubectl get nodes -l 'sandkasten.dev/maintenance=restore' -o name)
test -z "$matching_nodes"
kubectl -n sandkasten scale deployment/sandkasten-api --replicas=0
kubectl -n sandkasten patch daemonset sandkasten-laeufer --type=merge \
  -p '{"spec":{"template":{"spec":{"nodeSelector":{"sandkasten.dev/maintenance":"restore"}}}}}'
writer_selector='app.kubernetes.io/name in (sandkasten-api,sandkasten-laeufer)'
writer_pods=$(kubectl -n sandkasten get pods -l "$writer_selector" -o name)
if [ -n "$writer_pods" ]; then
  kubectl -n sandkasten wait --for=delete pod -l "$writer_selector" --timeout=5m
fi
writer_pods=$(kubectl -n sandkasten get pods -l "$writer_selector" -o name)
test -z "$writer_pods"
```

### Upgrade

Run these commands from the repository root. Replace `vX.Y.Z` with the new version and `vA.B.C` with the currently running version. Use published images that have passed verification.

Record the current images, replace both image versions in a working copy, and validate the reviewed workload manifests.

```sh
set -e
kubectl -n sandkasten get deployment sandkasten-api \
  -o jsonpath='{.spec.template.spec.containers[?(@.name=="api")].image}{"\n"}'
kubectl -n sandkasten get daemonset sandkasten-laeufer \
  -o jsonpath='{.spec.template.spec.containers[?(@.name=="laeufer")].image}{"\n"}'
kubectl apply --dry-run=server -f /path/to/vX.Y.Z/04-api.yaml \
  -f /path/to/vX.Y.Z/06-laeufer.yaml
```

Follow [Stop database writers](#stop-database-writers) before taking the pre-upgrade snapshot. Back up PostgreSQL to controlled storage outside the cluster. The example writes to a temporary file, verifies the archive listing, and publishes the file without replacing an existing recovery point. On a retry, identify and retain the verified backup from before the first migration attempt.

```sh
backup=sandkasten-before-vX.Y.Z.dump
(
  set -e
  pending_backup=$(mktemp "$backup.XXXXXX")
  trap 'rm -f "$pending_backup"' EXIT
  kubectl -n sandkasten exec statefulset/sandkasten-postgres -- \
    sh -ec 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$pending_backup"
  test -s "$pending_backup"
  kubectl -n sandkasten exec -i statefulset/sandkasten-postgres -- \
    pg_restore --list < "$pending_backup" > /dev/null
  ln "$pending_backup" "$backup"
)
```

The checked-in `sandkasten-migrate` Job is a bootstrap-only v1 initializer for an empty database. Select only `04-api.yaml` and `06-laeufer.yaml` for the workload rollout. Keep `07-migrate.yaml`, the bootstrap schema ConfigMap, and `kubectl apply -k einsatz/k8s` out of an initialized cluster upgrade.

With writers still stopped and the backup verified, follow the release's forward migration instructions. When the release requires a schema change, apply its explicitly versioned migration Job from the reviewed release-specific manifest and wait for it to complete. Run the release's schema and data verification before applying either workload manifest. On a failure, retain the Job and its logs, keep writers stopped, and follow the release's recovery instructions.

```sh
kubectl apply -f /path/to/vX.Y.Z/04-api.yaml \
  -f /path/to/vX.Y.Z/06-laeufer.yaml
kubectl -n sandkasten patch daemonset sandkasten-laeufer --type=merge \
  -p '{"spec":{"template":{"spec":{"nodeSelector":{"sandkasten.dev/maintenance":null}}}}}'
kubectl -n sandkasten rollout status deployment/sandkasten-api --timeout=5m
kubectl -n sandkasten rollout status daemonset/sandkasten-laeufer --timeout=5m
```

Confirm that the API and runner are healthy, then submit a job and verify its result before reopening traffic. If a step fails, retain its logs and stop further workload or node changes.

### Rollback and restore

A rollback without a forward migration restores the `vA.B.C` API and runner manifests only. Do not recreate the bootstrap Job or rerun `speicher/schema.sql`. A database restore is not part of a routine application rollback.

If a migration changed or removed data required by the old version, stop every API and runner writer and restore the pre-upgrade backup. This discards writes made after the backup. Confirm the backup file, source database, and recovery point before proceeding. Schedule maintenance because this procedure takes the service offline. Run each command from a shell with `set -e` enabled so a failed drain or restore prevents the remaining steps.

Follow [Stop database writers](#stop-database-writers) before touching database sessions. Restore discards any later job writes regardless of a job's recorded state. After the workload pods terminate, terminate their remaining pooled sessions, then verify that no other database session remains. Termination is requested asynchronously by PostgreSQL, so a returned `pg_terminate_backend` row alone is insufficient. The following query waits up to 30 seconds for termination and fails if any other session remains. The connection used by `psql` is excluded by PID.

```sh
kubectl -n sandkasten exec -i statefulset/sandkasten-postgres -- sh -ec '
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'"'"'SQL'"'"'
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid();
DO $$
DECLARE
  remaining integer;
BEGIN
  FOR attempt IN 1..30 LOOP
    PERFORM pg_stat_clear_snapshot();
    SELECT count(*) INTO remaining FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid();
    EXIT WHEN remaining = 0;
    PERFORM pg_sleep(1);
  END LOOP;
  IF remaining > 0 THEN
    RAISE EXCEPTION 'database connections remain after drain';
  END IF;
END
$$;
SQL
  pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    --clean --if-exists --no-owner --no-privileges --exit-on-error --single-transaction
' < sandkasten-before-vX.Y.Z.dump
```

`kubectl exec -i` forwards the local dump to the remote shell. The SQL heredoc feeds `psql` separately and leaves the dump stream for `pg_restore`. A restore failure rolls back the restore transaction and leaves the API and runner stopped. If `pg_terminate_backend` returns `false` for a session, or the final connection check fails, resolve that session and repeat the drain. Investigate the restore before retrying it, and do not restart writers automatically.

While writers are still stopped, verify the restored schema and row counts against the pre-restore inventory. At minimum run the following query and compare representative job attempts, artifacts, output, and cancellation state with the source. Verify table ownership, grants, and RLS against the database operations runbook.

```sh
kubectl -n sandkasten exec -i statefulset/sandkasten-postgres -- \
  sh -ec 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT count(*) AS jobs FROM jobs;
SELECT count(*) AS job_attempts FROM job_attempts;
SELECT count(*) AS job_events FROM job_events;
SELECT count(*) AS job_artifacts FROM job_artifacts;
SELECT status, count(*) FROM jobs GROUP BY status ORDER BY status;
SQL
```

Only after those checks pass, apply the `vA.B.C` API and runner manifests, then explicitly remove the maintenance node selector. Applying a manifest alone can retain that added field through Kubernetes three-way apply. Do not apply the old bootstrap Job. Check both image versions, wait for rollout completion, then verify `/healthz`, runner `pg_isready` probes, and a job submission with its result before reopening traffic.

```sh
kubectl apply -f /path/to/vA.B.C/04-api.yaml \
  -f /path/to/vA.B.C/06-laeufer.yaml
kubectl -n sandkasten patch daemonset sandkasten-laeufer --type=merge \
  -p '{"spec":{"template":{"spec":{"nodeSelector":{"sandkasten.dev/maintenance":null}}}}}'
kubectl -n sandkasten rollout status deployment/sandkasten-api --timeout=5m
kubectl -n sandkasten rollout status daemonset/sandkasten-laeufer --timeout=5m
```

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

The runner DaemonSet keeps the fail-closed `LAEUFER_REQUIRE_ROOTFS=1` setting. Its `prepare-rootfs` initContainer runs `prepare-rootfs.sh` from the runner image to populate the node's `/opt/sandkasten/rootfs` hostPath with the image toolchains, libraries, and precreated sandbox mount directories (`root:root`, `0755`). The main container mounts that prepared rootfs read-only at `/opt/sandkasten/rootfs`; the runner's state volume at `/var/lib/sandkasten/laeufer` no longer contains a rootfs, so upgrading with an existing host volume does not leave it missing.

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
