package main

import (
	"bytes"
	"context"
	"net"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
)

func TestGRPCMessageLimitsRejectOversizedRequests(t *testing.T) {
	const maxReceiveBytes = 65 * 1024 * 1024
	server := newGRPCServer("")
	healthpb.RegisterHealthServer(server, health.NewServer())
	listener := bufconn.Listen(maxReceiveBytes + 1024)
	go func() {
		_ = server.Serve(listener)
	}()
	t.Cleanup(func() {
		server.Stop()
		_ = listener.Close()
	})

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) {
			return listener.Dial()
		}),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })

	_, err = healthpb.NewHealthClient(conn).Check(t.Context(), &healthpb.HealthCheckRequest{Service: string(bytes.Repeat([]byte("x"), maxReceiveBytes+1))})
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("oversized request error = %v, want %v", err, codes.ResourceExhausted)
	}
}
