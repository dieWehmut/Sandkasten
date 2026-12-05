# Database operations

The API and runner share the PostgreSQL role in `DATABASE_URL`. The v1 schema
does not define separate migration and runtime roles, table grants, row-level
security (RLS), or per-tenant policies. PostgreSQL access is therefore a service
boundary. Authenticating an API client does not constrain that client's access
at the database layer. Introduce explicitly scoped roles and RLS policies before
giving untrusted or tenant-specific roles direct SQL access.

## Schema and migrations

`speicher/schema.sql` and `speicher/migrations/0001_initial.sql` bootstrap the v1
schema. The migration wraps the schema file with `\ir ../schema.sql` and an
explicit transaction. Both are intended for an empty database. The
Kubernetes migration Job uses a transaction and an advisory lock to prevent
partial bootstrap and concurrent bootstrap. Existing installations need
forward-only, versioned migrations that use `ALTER`, `CREATE ... IF NOT EXISTS`,
or an equivalent guarded migration. Replaying the v1 bootstrap reports duplicate
objects and rolls back.

Back up and test a migration on a restored database before applying it to a
service database. The development and language-smoke scripts reset their isolated
databases by dropping the public schema. Keep those databases separate from
deployment data.

The bare-metal installer provisions the database owner and uses that owner for
both services. Its database connection is plaintext on the configured local
connection (`sslmode=disable`). This setting requires loopback-only PostgreSQL
access or a separately protected local transport. For a remote connection,
provision certificates and use `sslmode=verify-full` with the appropriate
`sslrootcert`. Do not use a publicly reachable database with the installer's
example `sandkasten` password.

## Backup

These steps use `pg_dump` custom-format backups. They provide a database snapshot
at dump start. Continuous archiving and point-in-time recovery need a separate
WAL archiving and recovery configuration.

Set `DATABASE_URL` in the backup process environment. Give the backup role the
minimum read and schema-access privileges required for the complete database,
and run the dump with a restrictive file mode:

```sh
umask 077
backup="sandkasten-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump "$DATABASE_URL" --format=custom --file="$backup"
pg_restore --list "$backup" >/dev/null
sha256sum "$backup" >"$backup.sha256"
```

Store the dump and checksum in access-controlled storage on a different failure
domain from the database. Include database name, source version, creation time,
and retention metadata in the backup inventory. Keep credentials out of command
histories, manifests, and backup inventories. The API bearer token, runner
workspaces, and external artifacts need their own recovery
plan. They are not restored by a PostgreSQL dump.

## Restore rehearsal

Restore into an empty, isolated database. Stop writers before a production
recovery and make a fresh backup of any remaining data. Do not run destructive
restore commands against the configured production database.

```sh
umask 077
sha256sum --check "$backup.sha256"
createdb sandkasten_restore_rehearsal
export RESTORE_DATABASE_URL="postgres://sandkasten@localhost/sandkasten_restore_rehearsal"
pg_restore --exit-on-error --no-owner --no-privileges \
  --dbname="$RESTORE_DATABASE_URL" "$backup"
psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
SELECT count(*) AS jobs FROM jobs;
SELECT count(*) AS job_attempts FROM job_attempts;
SELECT count(*) AS job_events FROM job_events;
SELECT count(*) AS runner_heartbeats FROM runner_heartbeats;
SELECT status, count(*) FROM jobs GROUP BY status ORDER BY status;
SQL
```

Compare these results and representative job output and diagnostics with the
source inventory. Run application reads and cancellation/lease tests against the
restored database before treating a rehearsal as successful. Drop the rehearsal
database only after recording its results.

The restore owner is the role in `RESTORE_DATABASE_URL`. Check table ownership,
default privileges, grants, and RLS after every restore. RLS is not enabled by
the checked-in v1 schema. Verify any policies added by the deployment explicitly.
For point-in-time recovery, follow the configured PostgreSQL archiving system's
recovery procedure and validate the selected recovery target.

## Live verification

Static inspection cannot establish the effective state of a database. During a
deployment audit, inspect `pg_roles`, `pg_database`, `information_schema.role_table_grants`,
`pg_default_acl`, `pg_class.relrowsecurity`, `pg_class.relforcerowsecurity`, and
`pg_policies`. Verify that `SHOW ssl` and `pg_stat_ssl` agree with the intended
transport policy, and inspect `pg_hba_file_rules` for permitted remote
authentication methods. Check that the runtime roles can execute only their
required operations and cannot bypass RLS through ownership, `BYPASSRLS`, or
superuser privileges.

Verify migration behavior with an empty database, a failed statement followed by
an object-count check, two concurrent bootstrap attempts, and a second completed
bootstrap attempt. Exercise notification rollback, cancellation/lease races, and
transaction behavior under the configured isolation level. Finally, measure a
full backup and an isolated restore against the deployment's recovery objectives.
