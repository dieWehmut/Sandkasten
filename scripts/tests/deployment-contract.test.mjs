import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function deployment(path) {
  return readFileSync(new URL(`../../einsatz/${path}`, import.meta.url), 'utf8');
}

const config = deployment('k8s/01-config.yaml');
const api = deployment('k8s/04-api.yaml');
const runner = deployment('k8s/06-laeufer.yaml');
const postgres = deployment('k8s/03-postgres.yaml');
const migration = deployment('k8s/07-migrate.yaml');
const compose = deployment('docker-compose.dev.yaml');
const dockerfile = deployment('docker/laeufer.Dockerfile');
const guide = readFileSync(new URL('../../handbuch/deployment.md', import.meta.url), 'utf8');
const rootfsScript = readFileSync(new URL('../../werkzeug/rootfs/prepare-rootfs.sh', import.meta.url), 'utf8');
const deploy = readFileSync(new URL('../../werkzeug/deploy.sh', import.meta.url), 'utf8');

test('production images use immutable version placeholders and a consistent pull policy', () => {
  for (const [manifest, image] of [
    [api, 'sandkasten-api'],
    [runner, 'sandkasten-laeufer'],
  ]) {
    assert.match(manifest, new RegExp(`image: ghcr\\.io/diewehmut/${image}:v0\\.0\\.0\\n`));
    assert.match(manifest, /imagePullPolicy: Always/);
    assert.doesNotMatch(manifest, /image: .+:(?:dev|latest)\s*$/m);
  }
  for (const manifest of [postgres, migration]) {
    assert.match(manifest, /image: postgres:16\.11\s*$/m);
  }
});

test('API health probes use the existing HTTP endpoint, including during startup', () => {  for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) {
    assert.match(api, new RegExp(`${probe}:\\n\\s+httpGet:\\n\\s+path: /healthz\\n\\s+port: http`));
  }
});

test('runner probes use its installed database client without new service dependencies', () => {
  const command = 'command: ["/usr/bin/pg_isready", "-d", "$(DATABASE_URL)", "-t", "3"]';
  for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) {
    assert.match(runner, new RegExp(`${probe}:\\n\\s+exec:\\n\\s+${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
});

test('PostgreSQL and migration have health and bounded compute resources', () => {
  const postgresProbe = 'command: ["/usr/bin/pg_isready", "-U", "$(POSTGRES_USER)", "-d", "$(POSTGRES_DB)", "-t", "3"]';
  for (const probe of ['readinessProbe', 'livenessProbe']) {
    assert.match(postgres, new RegExp(`${probe}:\\n\\s+exec:\\n\\s+${postgresProbe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
  for (const manifest of [postgres, migration]) {
    const resources = manifest.match(/          resources:\n([\s\S]*?)(?=\n          [a-z]|\n  [a-z]|$)/)?.[0];
    assert.ok(resources, 'container resource settings must be present');
    assert.match(resources, /requests:\n\s+cpu: \S+\n\s+memory: \S+/);
    assert.match(resources, /limits:\n(?:\s+(?:cpu: \S+\n))?\s+memory: \S+/);
  }
});

test('the deployment guide includes health, upgrade, backup, and recovery commands', () => {
  assert.match(guide, /docker compose -f einsatz\/docker-compose\.dev\.yaml --profile api --profile runner up -d --build/);
  assert.match(guide, /http:\/\/localhost:8080\/healthz/);
  assert.match(guide, /pg_isready -d "\$DATABASE_URL" -t 3/);
  assert.match(guide, /pg_dump -U "\$POSTGRES_USER" -d "\$POSTGRES_DB" -Fc/);
  assert.match(guide, /kubectl apply --dry-run=server/);
  assert.match(guide, /bootstrap-only v1 initializer for an empty database/);
  assert.match(guide, /pg_restore -U "\$POSTGRES_USER" -d "\$POSTGRES_DB"/);
  assert.match(guide, /--clean --if-exists --no-owner --no-privileges --exit-on-error/);
  assert.match(guide, /restore the pre-upgrade backup/);
});

test('production runners require a provisioned rootfs instead of an empty directory', () => {
  assert.match(config, /LAEUFER_ROOTFS: "\/opt\/sandkasten\/rootfs"/);
  assert.match(config, /LAEUFER_REQUIRE_ROOTFS: "1"/);
  assert.match(runner, /\/usr\/local\/lib\/sandkasten\/prepare-rootfs\.sh/);
  assert.match(runner, /--target\n\s+- \/opt\/sandkasten\/rootfs/);
  assert.match(runner, /mountPath: \/opt\/sandkasten\/rootfs\n\s+readOnly: true/);
  assert.match(runner, /path: \/opt\/sandkasten\/rootfs\n\s+type: DirectoryOrCreate/);
  assert.match(dockerfile, /COPY werkzeug\/rootfs\/prepare-rootfs\.sh \/usr\/local\/lib\/sandkasten\/prepare-rootfs\.sh/);
  assert.doesNotMatch(dockerfile, /ENV LAEUFER_ROOTFS=/);
});

test('local Compose explicitly downgrades rootfs requirement without an empty rootfs path', () => {
  assert.match(compose, /LAEUFER_REQUIRE_ROOTFS: "0"/);
  assert.doesNotMatch(compose, /LAEUFER_ROOTFS:/);
  assert.doesNotMatch(compose, /sandkasten-laeufer:\/var\/lib\/sandkasten\/laeufer\/rootfs/);
});

test('rootfs provisioning script precreates sandbox mount points and deploy uses it', () => {
  for (const path of ['/workspace', '/tmp', '/proc', '/dev', '/.sandkasten-empty']) {
    assert.ok(rootfsScript.includes(`"$target${path}"`), `script should create ${path}`);
  }
  assert.match(rootfsScript, /--source/);
  assert.match(rootfsScript, /--target/);
  assert.match(deploy, /LAEUFER_ROOTFS_DIR="\$\{OPT_DIR\}\/rootfs"/);
  assert.match(deploy, /prepare_runner_rootfs/);
  assert.match(deploy, /LAEUFER_ROOTFS=\$\{LAEUFER_ROOTFS_DIR\}/);
  assert.match(deploy, /LAEUFER_REQUIRE_ROOTFS=1/);
});

function runbookSection(name, nextName) {
  const start = guide.indexOf(`### ${name}`);
  assert.notEqual(start, -1, `deployment runbook has ${name}`);
  const end = nextName ? guide.indexOf(`### ${nextName}`, start) : guide.length;
  assert.notEqual(end, -1, `deployment runbook has ${nextName}`);
  return guide.slice(start, end);
}

test('upgrade does not recreate the bootstrap Job or rerun its schema', () => {
  const upgrade = runbookSection('Upgrade', 'Rollback and restore');
  assert.match(upgrade, /bootstrap-only v1 initializer for an empty database/);
  assert.match(upgrade, /forward migration instructions/);
  assert.match(upgrade, /reviewed release-specific manifest/);
  assert.doesNotMatch(upgrade, /kubectl[^\n]*delete job/);
  assert.doesNotMatch(upgrade, /psql[^\n]*schema\.sql/);
  const commands = [...upgrade.matchAll(/```sh\n([\s\S]*?)```/g)].map((match) => match[1]).join('\n');
  assert.doesNotMatch(commands, /(?:-k\s+einsatz\/k8s|sandkasten-vX\.Y\.Z\.yaml)/);
  assert.match(commands, /kubectl apply -f \/path\/to\/vX\.Y\.Z\/04-api\.yaml/);
  assert.match(commands, /-f \/path\/to\/vX\.Y\.Z\/06-laeufer\.yaml/);
});

test('upgrade verifies the pre-migration backup and migrated database before rolling out workloads', () => {
  const upgrade = runbookSection('Upgrade', 'Rollback and restore');
  const stop = upgrade.indexOf('Follow [Stop database writers](#stop-database-writers)');
  const verifyBackup = upgrade.indexOf('pg_restore --list < "$pending_backup"');
  const publishBackup = upgrade.indexOf('ln "$pending_backup" "$backup"');
  const migrate = upgrade.indexOf("follow the release's forward migration instructions");
  const verifyMigration = upgrade.indexOf("Run the release's schema and data verification");
  const apply = upgrade.indexOf('kubectl apply -f /path/to/vX.Y.Z/04-api.yaml');
  assert.ok(stop >= 0 && verifyBackup > stop && publishBackup > verifyBackup);
  assert.ok(migrate > publishBackup && verifyMigration > migrate && apply > verifyMigration);
  assert.match(upgrade, /kubectl -n sandkasten exec -i statefulset\/sandkasten-postgres -- \\\n\s+pg_restore --list < "\$pending_backup"/);
  assert.match(upgrade.slice(apply), /nodeSelector":\{"sandkasten\.dev\/maintenance":null\}/);
});

test('restore drains every API and runner writer before modifying the database', () => {
  const pause = runbookSection('Stop database writers', 'Upgrade');
  const restore = runbookSection('Rollback and restore');
  const stop = restore.indexOf('Follow [Stop database writers](#stop-database-writers)');
  const terminate = restore.indexOf('SELECT pg_terminate_backend(pid)');
  const pgRestore = restore.indexOf('pg_restore -U');
  const restart = restore.indexOf('kubectl -n sandkasten patch daemonset sandkasten-laeufer --type=merge');
  assert.match(pause, /scale deployment\/sandkasten-api --replicas=0/);
  assert.match(pause, /patch daemonset sandkasten-laeufer/);
  assert.match(pause, /nodeSelector.*sandkasten\.dev\/maintenance.*restore/);
  assert.match(pause, /wait --for=delete pod/);
  assert.match(pause, /test -z "\$writer_pods"/);
  assert.match(pause, /app\.kubernetes\.io\/name in \(sandkasten-api,sandkasten-laeufer\)/);
  assert.match(pause, /disable any external worker, scheduled migration, or administrative writer/);
  assert.ok(stop >= 0 && terminate > stop, 'drain precedes backend termination');
  assert.ok(pgRestore > terminate, 'backend termination precedes restore');
  assert.equal([...restore.matchAll(/kubectl -n sandkasten exec([^\n]+)/g)].length, 2);
  assert.doesNotMatch(restore, /kubectl -n sandkasten exec (?!-i )/);
  assert.match(restore, /datname = current_database\(\) AND pid <> pg_backend_pid\(\)/);
  assert.match(restore, /FOR attempt IN 1\.\.30 LOOP\n\s+PERFORM pg_stat_clear_snapshot\(\)/);
  assert.match(restore, /RAISE EXCEPTION 'database connections remain after drain'/);
  assert.match(restore, /--exit-on-error --single-transaction/);
  assert.ok(restart > restore.indexOf('SELECT count(*) AS job_artifacts'), 'verification precedes restart');
  assert.match(restore, /nodeSelector":\{"sandkasten\.dev\/maintenance":null\}/);
  assert.ok(restart > restore.indexOf('-f /path/to/vA.B.C/06-laeufer.yaml'), 'rollback runner manifest precedes selector removal');
  assert.ok(restore.indexOf('rollout status') > restart, 'rollout verification follows restart');
  assert.doesNotMatch(restore, /(?:delete|create) job|recreate the migration Job/);
});
