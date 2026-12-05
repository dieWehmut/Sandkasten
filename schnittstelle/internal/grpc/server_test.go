package grpc

import (
	"errors"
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
