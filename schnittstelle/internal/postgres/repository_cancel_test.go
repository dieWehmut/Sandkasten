package postgres

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"
)

type cancelConnector struct {
	state *cancelDriverState
}

type cancelDriverState struct {
	failEvent  bool
	began      bool
	committed  bool
	rolledBack bool
}

func (c cancelConnector) Connect(context.Context) (driver.Conn, error) {
	return &cancelConn{state: c.state}, nil
}

func (c cancelConnector) Driver() driver.Driver { return cancelDriver{} }

type cancelDriver struct{}

func (cancelDriver) Open(string) (driver.Conn, error) {
	return nil, errors.New("cancel test driver requires a connector")
}

type cancelConn struct {
	state *cancelDriverState
}

func (c *cancelConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("prepared statements are not supported")
}

func (c *cancelConn) Close() error { return nil }

func (c *cancelConn) Begin() (driver.Tx, error) {
	c.state.began = true
	return cancelTx{state: c.state}, nil
}

func (c *cancelConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	if !strings.Contains(query, "UPDATE jobs") {
		return nil, errors.New("unexpected query: " + query)
	}
	if len(args) != 1 || args[0].Value != "11111111-1111-1111-1111-111111111111" {
		return nil, errors.New("job ID was not bound as the update parameter")
	}
	return &cancelRows{}, nil
}

func (c *cancelConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	switch {
	case strings.Contains(query, "INSERT INTO job_events"):
		if c.state.failEvent {
			return nil, errors.New("event insert failed")
		}
	case strings.Contains(query, "pg_notify"):
		if len(args) != 2 {
			return nil, errors.New("notification parameters were not bound")
		}
	default:
		return nil, errors.New("unexpected statement: " + query)
	}
	return driver.RowsAffected(1), nil
}

type cancelTx struct {
	state *cancelDriverState
}

func (tx cancelTx) Commit() error {
	tx.state.committed = true
	return nil
}

func (tx cancelTx) Rollback() error {
	tx.state.rolledBack = true
	return nil
}

type cancelRows struct {
	read bool
}

func (r *cancelRows) Columns() []string { return []string{"status"} }
func (r *cancelRows) Close() error      { return nil }

func (r *cancelRows) Next(dest []driver.Value) error {
	if r.read {
		return io.EOF
	}
	r.read = true
	dest[0] = "CANCELED"
	return nil
}

func TestCancelJobRollsBackWhenEventInsertFails(t *testing.T) {
	state := &cancelDriverState{failEvent: true}
	repo := NewRepository(sql.OpenDB(cancelConnector{state: state}), 0, nil)
	if _, err := repo.CancelJob(context.Background(), "11111111-1111-1111-1111-111111111111"); err == nil {
		t.Fatal("CancelJob succeeded despite the event insert failure")
	}
	if !state.began || !state.rolledBack || state.committed {
		t.Fatalf("transaction state = began %t, rolled back %t, committed %t", state.began, state.rolledBack, state.committed)
	}
}

func TestCancelJobCommitsEventAndNotificationTogether(t *testing.T) {
	state := &cancelDriverState{}
	repo := NewRepository(sql.OpenDB(cancelConnector{state: state}), 0, nil)
	response, err := repo.CancelJob(context.Background(), "11111111-1111-1111-1111-111111111111")
	if err != nil {
		t.Fatal(err)
	}
	if response.GetStatus().String() != "JOB_STATUS_CANCELED" {
		t.Fatalf("CancelJob status = %s", response.GetStatus())
	}
	if !state.began || !state.committed || state.rolledBack {
		t.Fatalf("transaction state = began %t, rolled back %t, committed %t", state.began, state.rolledBack, state.committed)
	}
}
