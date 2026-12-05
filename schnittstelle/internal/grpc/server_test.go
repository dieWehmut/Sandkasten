package grpc

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/dieWehmut/sandkasten/schnittstelle/internal/jobs"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestGrpcErrorMappings(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want codes.Code
	}{
		{name: "no error"},
		{name: "invalid argument", err: jobs.ErrInvalidArgument, want: codes.InvalidArgument},
		{name: "not found", err: jobs.ErrNotFound, want: codes.NotFound},
		{name: "resource exhausted", err: jobs.ErrResourceExhausted, want: codes.ResourceExhausted},
		{name: "internal", err: errors.New("unexpected failure"), want: codes.Internal},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := status.Code(grpcError(test.err)); got != test.want {
				t.Fatalf("grpcError(%v) code = %v, want %v", test.err, got, test.want)
			}
		})
	}
}

func TestGrpcErrorRedactsInternalFailures(t *testing.T) {
	const sensitiveDetail = "pq: password authentication failed for user postgres"

	err := grpcError(errors.New(sensitiveDetail))

	if status.Code(err) != codes.Internal || status.Convert(err).Message() != "internal server error" {
		t.Fatalf("error = %v", err)
	}
	if strings.Contains(err.Error(), sensitiveDetail) {
		t.Fatalf("error leaked sensitive detail: %v", err)
	}
}

func TestGrpcErrorPreservesCancellation(t *testing.T) {
	if got := status.Code(grpcError(context.Canceled)); got != codes.Canceled {
		t.Fatalf("code = %v, want %v", got, codes.Canceled)
	}
	if got := status.Code(grpcError(context.DeadlineExceeded)); got != codes.DeadlineExceeded {
		t.Fatalf("code = %v, want %v", got, codes.DeadlineExceeded)
	}
}
