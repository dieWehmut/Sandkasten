package auth

import (
	"context"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

func TestUnaryInterceptorAuthorizesRequests(t *testing.T) {
	tests := []struct {
		name       string
		token      string
		metadata   metadata.MD
		wantCode   codes.Code
		wantCalled bool
	}{
		{name: "authentication disabled", wantCalled: true},
		{name: "bearer token", token: "secret", metadata: metadata.Pairs("authorization", "  Bearer secret  "), wantCalled: true},
		{name: "alternate token header", token: "secret", metadata: metadata.Pairs("x-sandkasten-token", "secret"), wantCalled: true},
		{name: "missing metadata", token: "secret", wantCode: codes.Unauthenticated},
		{name: "invalid token", token: "secret", metadata: metadata.Pairs("authorization", "Bearer wrong"), wantCode: codes.Unauthenticated},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			ctx := context.Background()
			if test.metadata != nil {
				ctx = metadata.NewIncomingContext(ctx, test.metadata)
			}
			called := false
			handler := func(ctx context.Context, req interface{}) (interface{}, error) {
				called = true
				return req, nil
			}

			response, err := UnaryInterceptor(test.token)(ctx, "request", &grpc.UnaryServerInfo{}, handler)

			if status.Code(err) != test.wantCode {
				t.Fatalf("status code = %v, want %v (err = %v)", status.Code(err), test.wantCode, err)
			}
			if called != test.wantCalled {
				t.Fatalf("handler called = %v, want %v", called, test.wantCalled)
			}
			if test.wantCalled && response != "request" {
				t.Fatalf("response = %v, want request", response)
			}
		})
	}
}

type testServerStream struct {
	grpc.ServerStream
	ctx context.Context
}

func (s testServerStream) Context() context.Context { return s.ctx }

func TestStreamInterceptorAuthorizesRequests(t *testing.T) {
	called := false
	handler := func(srv interface{}, stream grpc.ServerStream) error {
		called = true
		return nil
	}
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", "Bearer secret"))
	if err := StreamInterceptor("secret")(nil, testServerStream{ctx: ctx}, &grpc.StreamServerInfo{}, handler); err != nil {
		t.Fatalf("authorized stream returned error: %v", err)
	}
	if !called {
		t.Fatal("authorized stream did not invoke handler")
	}

	called = false
	err := StreamInterceptor("secret")(nil, testServerStream{ctx: context.Background()}, &grpc.StreamServerInfo{}, handler)
	if status.Code(err) != codes.Unauthenticated {
		t.Fatalf("missing stream credentials code = %v, want %v", status.Code(err), codes.Unauthenticated)
	}
	if called {
		t.Fatal("unauthorized stream invoked handler")
	}
}
