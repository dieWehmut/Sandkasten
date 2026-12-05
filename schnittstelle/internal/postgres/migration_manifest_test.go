package postgres

import (
	"os"
	"strings"
	"testing"
)

func TestKubernetesMigrationIsAtomicAndSerialized(t *testing.T) {
	manifest, err := os.ReadFile("../../../einsatz/k8s/07-migrate.yaml")
	if err != nil {
		t.Fatal(err)
	}
	body := string(manifest)
	for _, required := range []string{
		`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1`,
		`-c 'SELECT pg_advisory_xact_lock(7642613762743426388)'`,
		`-f /schema/schema.sql`,
	} {
		if !strings.Contains(body, required) {
			t.Fatalf("migration command is missing %q", required)
		}
	}
}
