import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function deployment(path) {
  return readFileSync(new URL(`../../einsatz/${path}`, import.meta.url), 'utf8');
}

const api = deployment('k8s/04-api.yaml');
const runner = deployment('k8s/06-laeufer.yaml');
const postgres = deployment('k8s/03-postgres.yaml');
const migration = deployment('k8s/07-migrate.yaml');
const guide = readFileSync(new URL('../../handbuch/deployment.md', import.meta.url), 'utf8');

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

test('API health probes use the existing HTTP endpoint, including during startup', () => {
  for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) {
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
  assert.match(guide, /kubectl -n sandkasten wait --for=condition=complete job\/sandkasten-migrate/);
  assert.match(guide, /pg_restore -U "\$POSTGRES_USER" -d "\$POSTGRES_DB" --clean --if-exists --no-owner --no-privileges/);
  assert.match(guide, /restore the pre-upgrade backup/);
});
