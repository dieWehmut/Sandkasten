package httpapi

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	pb "github.com/dieWehmut/sandkasten/schnittstelle/gen/sandkasten/v1"
	"github.com/dieWehmut/sandkasten/schnittstelle/internal/jobs"
)

type fakeService struct {
	submitted *pb.SubmitGoProjectRequest
	canceled  *pb.CancelJobRequest
	job       *pb.Job
	submitErr error
	cancelErr error
	jobErr    error
}

func (f *fakeService) SubmitGoProject(ctx context.Context, req *pb.SubmitGoProjectRequest) (*pb.SubmitGoProjectResponse, error) {
	if f.submitErr != nil {
		return nil, f.submitErr
	}
	f.submitted = req
	return &pb.SubmitGoProjectResponse{JobId: "job-1", Status: pb.JobStatus_JOB_STATUS_QUEUED}, nil
}

func (f *fakeService) GetJob(ctx context.Context, req *pb.GetJobRequest) (*pb.Job, error) {
	if f.jobErr != nil {
		return nil, f.jobErr
	}
	if f.job != nil {
		return f.job, nil
	}
	return &pb.Job{JobId: req.JobId, Status: pb.JobStatus_JOB_STATUS_QUEUED}, nil
}

func (f *fakeService) CancelJob(ctx context.Context, req *pb.CancelJobRequest) (*pb.CancelJobResponse, error) {
	if f.cancelErr != nil {
		return nil, f.cancelErr
	}
	f.canceled = req
	return &pb.CancelJobResponse{JobId: req.JobId, Status: pb.JobStatus_JOB_STATUS_CANCELED}, nil
}

type deadlineRecordingService struct {
	fakeService
	calls    int
	deadline time.Time
}

func (s *deadlineRecordingService) GetJob(ctx context.Context, req *pb.GetJobRequest) (*pb.Job, error) {
	s.calls++
	if deadline, ok := ctx.Deadline(); ok {
		s.deadline = deadline
	}
	return &pb.Job{JobId: req.JobId, Status: pb.JobStatus_JOB_STATUS_SUCCEEDED}, nil
}

func (f *fakeService) ListRuntimes(ctx context.Context, req *pb.ListRuntimesRequest) (*pb.ListRuntimesResponse, error) {
	return &pb.ListRuntimesResponse{Runtimes: []*pb.Runtime{{
		Language:          "go",
		Version:           "1.26",
		Status:            "active",
		DefaultEntrypoint: ".",
		CompilePhase:      &pb.RuntimePhase{Command: []string{"go", "build", "-o", ".laeufer-bin/main", "."}, Enabled: true},
		RunPhase:          &pb.RuntimePhase{Command: []string{".laeufer-bin/main"}, Enabled: true},
		DefaultLimits:     &pb.RuntimeLimits{CompileTimeoutMs: 10000, RunTimeoutMs: 3000, MemoryLimitBytes: 256 * 1024 * 1024, CpuMillis: 3000, OutputBytes: 1 * 1024 * 1024},
	}}}, nil
}

func TestRunRejectsExcessiveWaitTimeout(t *testing.T) {
	tests := []struct {
		name          string
		waitTimeoutMs uint32
	}{
		{name: "one millisecond above limit", waitTimeoutMs: maxHTTPWaitTimeoutMs + 1},
		{name: "forty nine days", waitTimeoutMs: 49 * 24 * 60 * 60 * 1000},
		{name: "max uint32", waitTimeoutMs: ^uint32(0)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, route := range []struct{ path, language string }{
				{path: "/v1/run", language: "go"},
				{path: "/v1/go/run", language: "go"},
				{path: "/v1/python/run", language: "python"},
			} {
				service := &fakeService{}
				body, err := json.Marshal(runRequest{Language: route.language, Source: "package main\nfunc main() {}\n", WaitTimeoutMs: tt.waitTimeoutMs})
				if err != nil {
					t.Fatal(err)
				}
				rec := httptest.NewRecorder()

				New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, route.path, bytes.NewReader(body)))

				if rec.Code != http.StatusBadRequest || service.submitted != nil {
					t.Fatalf("%s: status = %d, submitted = %v, body = %s", route.path, rec.Code, service.submitted != nil, rec.Body.String())
				}
				var response errorResponse
				if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
					t.Fatal(err)
				}
				if response.Error != "invalid_request" || !strings.Contains(response.Message, "waitTimeoutMs") {
					t.Fatalf("%s: response = %+v", route.path, response)
				}
			}
		})
	}
}

func TestRunAcceptsWaitTimeoutAtLimit(t *testing.T) {
	service := &fakeService{
		job: &pb.Job{
			JobId:    "job-1",
			Status:   pb.JobStatus_JOB_STATUS_SUCCEEDED,
			Language: "go",
			Result:   &pb.JobResult{Stdout: []byte("ok\n")},
		},
	}
	body, err := json.Marshal(runRequest{Language: "go", Source: "package main\nfunc main() {}\n", WaitTimeoutMs: maxHTTPWaitTimeoutMs})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()

	New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/run", bytes.NewReader(body)))

	if rec.Code != http.StatusOK || service.submitted == nil {
		t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Status != "JOB_STATUS_SUCCEEDED" || response.Stdout != "ok\n" {
		t.Fatalf("response = %+v", response)
	}
}

func TestRunAcceptsWaitTimeoutAboveDefault(t *testing.T) {
	const waitTimeoutMs = uint32(30000)
	timeout, err := resolveHTTPWaitTimeout(waitTimeoutMs)
	if err != nil {
		t.Fatalf("resolveHTTPWaitTimeout(%d) = %v", waitTimeoutMs, err)
	}
	if timeout != 30*time.Second {
		t.Fatalf("resolveHTTPWaitTimeout(%d) = %v, want 30s", waitTimeoutMs, timeout)
	}
	service := &fakeService{
		job: &pb.Job{
			JobId:    "job-1",
			Status:   pb.JobStatus_JOB_STATUS_SUCCEEDED,
			Language: "go",
			Result:   &pb.JobResult{Stdout: []byte("ok\n")},
		},
	}
	body, err := json.Marshal(runRequest{Language: "go", Source: "package main\nfunc main() {}\n", WaitTimeoutMs: waitTimeoutMs})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()

	New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/run", bytes.NewReader(body)))

	if rec.Code != http.StatusOK || service.submitted == nil {
		t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Status != "JOB_STATUS_SUCCEEDED" || response.Stdout != "ok\n" {
		t.Fatalf("response = %+v", response)
	}
}

func TestWaitForJobBoundsTimeout(t *testing.T) {
	tests := []struct {
		name    string
		timeout time.Duration
		want    time.Duration
	}{
		{name: "excessive timeout clamps to maximum", timeout: 49 * 24 * time.Hour, want: maxHTTPWaitTimeout},
		{name: "zero timeout uses default", timeout: 0, want: defaultHTTPWaitTimeout},
		{name: "within limit is preserved", timeout: 5 * time.Second, want: 5 * time.Second},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			service := &deadlineRecordingService{}
			server := New(service, "", nil)
			before := time.Now()
			job, err := server.waitForJob(context.Background(), "job-1", tt.timeout)
			after := time.Now()
			if err != nil || job == nil {
				t.Fatalf("waitForJob = %v, %v", job, err)
			}
			if service.calls != 1 {
				t.Fatalf("GetJob calls = %d, want 1", service.calls)
			}
			if service.deadline.IsZero() {
				t.Fatal("GetJob context had no deadline")
			}
			minDeadline := before.Add(tt.want - time.Second)
			maxDeadline := after.Add(tt.want + time.Second)
			if service.deadline.Before(minDeadline) || service.deadline.After(maxDeadline) {
				t.Fatalf("deadline = %v, want between %v and %v", service.deadline, minDeadline, maxDeadline)
			}
		})
	}
}

func TestRunGoFromSourceSubmitsArchive(t *testing.T) {
	service := &fakeService{}
	server := New(service, "dev-token", []string{"https://diewehmut.github.io"}).Handler()
	body := strings.NewReader(`{"source":"package main\nimport \"fmt\"\nfunc main(){fmt.Println(\"ok\")}","wait":false}`)
	req := httptest.NewRequest(http.MethodPost, "/v1/go/run", body)
	req.Header.Set("Authorization", "Bearer dev-token")
	req.Header.Set("Origin", "https://diewehmut.github.io")
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://diewehmut.github.io" {
		t.Fatalf("CORS origin = %q", rec.Header().Get("Access-Control-Allow-Origin"))
	}
	if service.submitted == nil || len(service.submitted.ArchiveTargz) == 0 {
		t.Fatal("archive was not submitted")
	}
	var response submitResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.JobID != "job-1" || response.Status != "JOB_STATUS_QUEUED" {
		t.Fatalf("response = %+v", response)
	}
}

func TestRunGoFromSourcePreservesSourceBytes(t *testing.T) {
	service := &fakeService{}
	server := New(service, "", nil).Handler()
	source := "package main\n\nimport \"fmt\"\n\nfunc main(){\n\tfmt.Println(\"# kept\") // keep trailing comment\n}\n"
	body, err := json.Marshal(map[string]any{
		"source": source,
		"wait":   false,
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/go/run", bytes.NewReader(body))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	files := readArchiveFiles(t, service.submitted.GetArchiveTargz())
	if got := string(files["main.go"]); got != source {
		t.Fatalf("main.go = %q, want exact source %q", got, source)
	}
}

func TestRunGoFromSourceIncludesFiles(t *testing.T) {
	service := &fakeService{}
	server := New(service, "", nil).Handler()
	source := "package main\n\nimport \"os\"\n\nfunc main(){\n\t_, _ = os.ReadFile(\"test.txt\")\n}\n"
	body, err := json.Marshal(map[string]any{
		"source": source,
		"files": []map[string]string{
			{"name": "test.txt", "content": "a,b,cc\n"},
		},
		"wait": false,
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/go/run", bytes.NewReader(body))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	files := readArchiveFiles(t, service.submitted.GetArchiveTargz())
	if got := string(files["main.go"]); got != source {
		t.Fatalf("main.go = %q, want exact source %q", got, source)
	}
	if got := string(files["test.txt"]); got != "a,b,cc\n" {
		t.Fatalf("test.txt = %q", got)
	}
}

func TestRunGoSourceEntrypointMatchesArchive(t *testing.T) {
	const source = "package main\nfunc main() {}\n"
	for _, route := range []string{"/v1/go/run", "/v1/run"} {
		for _, entrypoint := range []struct {
			input string
			want  string
			file  string
		}{
			{input: "", want: ".", file: "main.go"},
			{input: ".", want: ".", file: "main.go"},
			{input: "main.go", want: "main.go", file: "main.go"},
			{input: "tool.go", want: "tool.go", file: "tool.go"},
			{input: "tool/main.go", want: "tool/main.go", file: "tool/main.go"},
			{input: "./tool/main.go", want: "tool/main.go", file: "tool/main.go"},
			{input: `tool\main.go`, want: "tool/main.go", file: "tool/main.go"},
			{input: " tool/main.go ", want: "tool/main.go", file: "tool/main.go"},
		} {
			t.Run(route+"/"+entrypoint.input, func(t *testing.T) {
				service := &fakeService{}
				body, err := json.Marshal(runRequest{Language: "go", Source: source, Entrypoint: entrypoint.input, Files: []runFile{{Name: "data.txt", Content: "input file"}}})
				if err != nil {
					t.Fatal(err)
				}
				rec := httptest.NewRecorder()
				New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, route, bytes.NewReader(body)))
				if rec.Code != http.StatusAccepted {
					t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
				}
				if service.submitted.GetEntrypoint() != entrypoint.want {
					t.Fatalf("entrypoint = %q, want %q", service.submitted.GetEntrypoint(), entrypoint.want)
				}
				files := readArchiveFiles(t, service.submitted.GetArchiveTargz())
				if len(files) != 4 || string(files[entrypoint.file]) != source || string(files["data.txt"]) != "input file" || string(files["go.mod"]) != "module example.com/sandkasten/http-run\n\ngo 1.22\n" || string(files["vendor/modules.txt"]) != "# no external module dependencies\n" {
					t.Fatalf("archive files do not match the source entrypoint and root Go module: %v", mapKeys(files))
				}
			})
		}
	}
}

func TestRunGoSourceRejectsFileConflicts(t *testing.T) {
	for _, test := range []struct{ entrypoint, file string }{
		{entrypoint: ".", file: "main.go"},
		{entrypoint: "tool.go", file: "tool.go"},
		{entrypoint: "tool/main.go", file: "./tool/main.go"},
		{entrypoint: "tool/main.go", file: "go.mod"},
		{entrypoint: "tool/main.go", file: "vendor/modules.txt"},
		{entrypoint: "tool/main.go", file: "tool"},
		{entrypoint: "tool.go", file: "tool.go/data.txt"},
		{entrypoint: "tool.go", file: "go.mod/data.txt"},
		{entrypoint: "tool.go", file: "vendor"},
	} {
		t.Run(test.entrypoint+"/"+test.file, func(t *testing.T) {
			service := &fakeService{}
			body, err := json.Marshal(runRequest{Language: "go", Source: "package main\nfunc main() {}\n", Entrypoint: test.entrypoint, Files: []runFile{{Name: test.file, Content: "conflicting file"}}})
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", bytes.NewReader(body)))
			if rec.Code != http.StatusBadRequest || service.submitted != nil {
				t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
			}
			var response errorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			if response.Error != "invalid_request" || !strings.Contains(response.Message, "conflicts with") {
				t.Fatalf("response = %+v", response)
			}
		})
	}
}

func TestRunGoSourceRejectsInvalidEntrypoints(t *testing.T) {
	for _, entrypoint := range []string{
		"tool", "./tool", "tool/", "go.mod", "vendor", "vendor/modules.txt", "main.py",
		"go.mod/main.go", "vendor/main.go", "vendor/modules.txt/main.go",
		"../main.go", "tool/../../main.go", "/tmp/main.go", `\tmp\main.go`, "null\x00.go",
		".laeufer-bin/main.go", "tool/.laeufer-cache/main.go",
	} {
		t.Run(entrypoint, func(t *testing.T) {
			service := &fakeService{}
			body, err := json.Marshal(runRequest{Language: "go", Source: "package main\nfunc main() {}\n", Entrypoint: entrypoint})
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/run", bytes.NewReader(body)))
			if rec.Code != http.StatusBadRequest || service.submitted != nil {
				t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
			}
			var response errorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			if response.Error != "invalid_request" || response.Message == "" {
				t.Fatalf("response = %+v", response)
			}
		})
	}
}

func TestRunRejectsUnsafeFileName(t *testing.T) {
	for _, name := range []string{
		"../test.txt", "safe/../../outside.txt", "safe/../../../outside.txt", "/tmp/outside.txt", "//tmp/outside.txt", `\\server\share\outside.txt`, `\\?\C:\outside.txt`, "C:/tmp/outside.txt", `C:..\outside.txt`, "C:relative.txt", `safe\..\..\outside.txt`, "data\x00.txt",
	} {
		t.Run(name, func(t *testing.T) {
			service := &fakeService{}
			body, err := json.Marshal(runRequest{Source: "package main\nfunc main() {}\n", Files: []runFile{{Name: name, Content: "bad"}}})
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()

			New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", bytes.NewReader(body)))

			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
			}
			if service.submitted != nil {
				t.Fatal("unsafe file name was submitted")
			}
			var response errorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			if response.Error != "invalid_request" || !strings.Contains(response.Message, "relative path") {
				t.Fatalf("response = %+v", response)
			}
		})
	}
}

func TestRunRejectsReservedFileName(t *testing.T) {
	service := &fakeService{}
	body, err := json.Marshal(runRequest{Source: "package main\nfunc main() {}\n", Files: []runFile{{Name: "safe/.laeufer-bin/main", Content: "bad"}}})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()

	New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", bytes.NewReader(body)))

	if rec.Code != http.StatusBadRequest || service.submitted != nil {
		t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
	}
	var response errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Error != "invalid_request" || !strings.Contains(response.Message, "reserved") {
		t.Fatalf("response = %+v", response)
	}
}

func TestRunAcceptsCleanableRelativeFileNames(t *testing.T) {
	for input, want := range map[string]string{
		"data.txt":               "data.txt",
		`safe\nested\data.txt`:   "safe/nested/data.txt",
		"safe//nested/data.txt":  "safe/nested/data.txt",
		"safe/./nested/data.txt": "safe/nested/data.txt",
	} {
		t.Run(input, func(t *testing.T) {
			service := &fakeService{}
			body, err := json.Marshal(runRequest{Source: "package main\nfunc main() {}\n", Files: []runFile{{Name: input, Content: "data"}}})
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()

			New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", bytes.NewReader(body)))

			if rec.Code != http.StatusAccepted {
				t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
			}
			files := readArchiveFiles(t, service.submitted.GetArchiveTargz())
			if got := string(files[want]); got != "data" {
				t.Fatalf("archive file %q = %q", want, got)
			}
		})
	}
}

func TestRunLanguageFromSourceSubmitsLanguage(t *testing.T) {
	service := &fakeService{}
	server := New(service, "", nil).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/python/run", strings.NewReader(`{"source":"print('ok')","wait":false}`))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if service.submitted == nil {
		t.Fatal("request was not submitted")
	}
	if service.submitted.Language != "python" || service.submitted.Entrypoint != "main.py" {
		t.Fatalf("submitted = %+v", service.submitted)
	}
}

func TestRunRFromSourceSubmitsMainR(t *testing.T) {
	service := &fakeService{}
	server := New(service, "", nil).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/r/run", strings.NewReader(`{"source":"cat('ok\n')","wait":false}`))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if service.submitted == nil {
		t.Fatal("request was not submitted")
	}
	if service.submitted.Language != "r" || service.submitted.Entrypoint != "main.R" {
		t.Fatalf("submitted = %+v", service.submitted)
	}
}

func TestRunLanguagePathRejectsMismatchedBodyLanguage(t *testing.T) {
	service := &fakeService{}
	server := New(service, "", nil).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/fortran/run", strings.NewReader(`{"language":"python","source":"print('wrong')","wait":false}`))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if service.submitted != nil {
		t.Fatalf("mismatched request was submitted: %+v", service.submitted)
	}
}

func TestRunSourceUsesCustomEntrypointArchivePath(t *testing.T) {
	service := &fakeService{}
	server := New(service, "", nil).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/fortran/run", strings.NewReader(`{"source":"program alt\nend program alt\n","entrypoint":"alt.f90","wait":false}`))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if service.submitted == nil {
		t.Fatal("request was not submitted")
	}
	if service.submitted.GetEntrypoint() != "alt.f90" {
		t.Fatalf("Entrypoint = %q", service.submitted.GetEntrypoint())
	}
	files := readArchiveFiles(t, service.submitted.GetArchiveTargz())
	if _, ok := files["alt.f90"]; !ok {
		t.Fatalf("archive files = %v, want alt.f90", mapKeys(files))
	}
	if _, ok := files["main.f90"]; ok {
		t.Fatalf("archive unexpectedly contains default entrypoint: %v", mapKeys(files))
	}
}

func TestNormalizeLanguageDoesNotMapNasmToAssembly(t *testing.T) {
	if got := normalizeLanguage("asm"); got != "assembly" {
		t.Fatalf("normalizeLanguage(asm) = %q", got)
	}
	if got := normalizeLanguage("gas"); got != "assembly" {
		t.Fatalf("normalizeLanguage(gas) = %q", got)
	}
	if got := normalizeLanguage("nasm"); got != "nasm" {
		t.Fatalf("normalizeLanguage(nasm) = %q", got)
	}
}

func TestRunNewLanguagesFromSourceSubmitDefaultEntrypoints(t *testing.T) {
	tests := []struct {
		path       string
		language   string
		entrypoint string
		source     string
	}{
		{path: "/v1/shell/run", language: "bash", entrypoint: "main.sh", source: `printf '%s\n' ok`},
		{path: "/v1/cj/run", language: "cangjie", entrypoint: "main.cj", source: "main() {\n    println(\"ok\")\n}"},
		{path: "/v1/clj/run", language: "clojure", entrypoint: "main.clj", source: `(println "ok")`},
		{path: "/v1/css/run", language: "css", entrypoint: "main.css", source: `main { color: #0f766e; }`},
		{path: "/v1/coqc/run", language: "coq", entrypoint: "main.v", source: `Goal True. Proof. exact I. Qed.`},
		{path: "/v1/cr/run", language: "crystal", entrypoint: "main.cr", source: `puts "ok"`},
		{path: "/v1/dart/run", language: "dart", entrypoint: "main.dart", source: `void main(){ print("ok"); }`},
		{path: "/v1/exs/run", language: "elixir", entrypoint: "main.exs", source: `IO.puts("ok")`},
		{path: "/v1/erl/run", language: "erlang", entrypoint: "main.erl", source: "-module(main).\n-export([main/0]).\nmain() -> io:format(\"ok~n\", []).\n"},
		{path: "/v1/f%23/run", language: "fsharp", entrypoint: "main.fs", source: "printfn \"ok\"\n"},
		{path: "/v1/f90/run", language: "fortran", entrypoint: "main.f90", source: "program main\n  print *, 'ok'\nend program main\n"},
		{path: "/v1/godot/run", language: "gdscript", entrypoint: "main.gd", source: "extends SceneTree\nfunc _init():\n    print(\"ok\")\n    quit()\n"},
		{path: "/v1/gleamlang/run", language: "gleam", entrypoint: "src/main.gleam", source: "pub fn main() { 1 }\n"},
		{path: "/v1/dot/run", language: "graphviz", entrypoint: "main.dot", source: "digraph G { ok -> done }\n"},
		{path: "/v1/hs/run", language: "haskell", entrypoint: "Main.hs", source: "main :: IO ()\nmain = putStrLn \"ok\"\n"},
		{path: "/v1/htm/run", language: "html", entrypoint: "index.html", source: `<main>Hello, HTML</main>`},
		{path: "/v1/julia/run", language: "julia", entrypoint: "main.jl", source: `println("ok")`},
		{path: "/v1/kt/run", language: "kotlin", entrypoint: "Main.kt", source: `fun main(){ println("ok") }`},
		{path: "/v1/lean/run", language: "lean4", entrypoint: "Main.lean", source: `def main : IO Unit := IO.println "ok"`},
		{path: "/v1/tex/run", language: "latex", entrypoint: "main.tex", source: "\\documentclass{article}\\begin{document}ok\\end{document}\n"},
		{path: "/v1/lua5.4/run", language: "lua", entrypoint: "main.lua", source: `print("ok")`},
		{path: "/v1/md/run", language: "markdown", entrypoint: "main.md", source: "# ok\n\n```mermaid\ngraph TD; A-->B;\n```\n"},
		{path: "/v1/mdx/run", language: "mdx", entrypoint: "main.mdx", source: "# ok\n\n<strong>static</strong>\n"},
		{path: "/v1/mojolang/run", language: "mojo", entrypoint: "main.mojo", source: "def main():\n    print(\"ok\")\n"},
		{path: "/v1/next/run", language: "nextjs", entrypoint: "app/page.tsx", source: `export default function Page(){ return <main>Hello, Next</main>; }`},
		{path: "/v1/nf/run", language: "nextflow", entrypoint: "main.nf", source: "workflow {\n  println \"ok\"\n}\n"},
		{path: "/v1/nimrod/run", language: "nim", entrypoint: "main.nim", source: `echo "ok"`},
		{path: "/v1/gnu-octave/run", language: "octave", entrypoint: "main.m", source: "disp('ok')\n"},
		{path: "/v1/ml/run", language: "ocaml", entrypoint: "main.ml", source: `print_endline "ok"`},
		{path: "/v1/fpc/run", language: "pascal", entrypoint: "main.pas", source: "program main;\nbegin\n  writeln('ok');\nend.\n"},
		{path: "/v1/asm/run", language: "assembly", entrypoint: "main.s", source: ".global main\nmain:\n  mov $0, %eax\n  ret\n"},
		{path: "/v1/perl5/run", language: "perl", entrypoint: "main.pl", source: `print "ok\n";`},
		{path: "/v1/php8.2/run", language: "php", entrypoint: "main.php", source: `<?php echo "ok\n";`},
		{path: "/v1/swipl/run", language: "prolog", entrypoint: "main.pl", source: `main :- writeln(ok).`},
		{path: "/v1/qtqml/run", language: "qml", entrypoint: "main.qml", source: "import QtQml 2.15\nQtObject { Component.onCompleted: { console.log(\"ok\"); Qt.quit() } }\n"},
		{path: "/v1/rkt/run", language: "racket", entrypoint: "main.rkt", source: "#lang racket/base\n(displayln \"ok\")"},
		{path: "/v1/rb/run", language: "ruby", entrypoint: "main.rb", source: `puts "ok"`},
		{path: "/v1/sc/run", language: "scala", entrypoint: "Main.scala", source: `object Main extends App { println("ok") }`},
		{path: "/v1/sass/run", language: "scss", entrypoint: "main.scss", source: `$color: #0f766e; main { color: $color; }`},
		{path: "/v1/sqlite3/run", language: "sql", entrypoint: "main.sql", source: `select 'ok';`},
		{path: "/v1/swift/run", language: "swift", entrypoint: "main.swift", source: `print("ok")`},
		{path: "/v1/tailwind/run", language: "tailwindcss", entrypoint: "main.css", source: `/* text-red-500 font-bold */ @tailwind utilities;`},
		{path: "/v1/react/run", language: "tsx", entrypoint: "main.tsx", source: `import React from 'react'; export default function App(){ return <main>Hello, TSX</main>; }`},
		{path: "/v1/typ/run", language: "typst", entrypoint: "main.typ", source: "= ok\n"},
		{path: "/v1/v/run", language: "vlang", entrypoint: "main.vv", source: "fn main() { println('ok') }\n"},
		{path: "/v1/vue/run", language: "vue3", entrypoint: "main.vue", source: `<template><main>Hello, Vue</main></template>`},
		{path: "/v1/workflow-description-language/run", language: "wdl", entrypoint: "main.wdl", source: "version 1.0\nworkflow hello { output { String message = \"ok\" } }\n"},
		{path: "/v1/zig/run", language: "zig", entrypoint: "main.zig", source: "extern fn write(fd: i32, buf: [*]const u8, count: usize) isize;\npub fn main() void { const msg = \"ok\\n\"; _ = write(1, msg.ptr, msg.len); }"},
	}

	for _, tt := range tests {
		t.Run(tt.language, func(t *testing.T) {
			service := &fakeService{}
			server := New(service, "", nil).Handler()
			body, err := json.Marshal(map[string]any{"source": tt.source, "wait": false})
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, tt.path, bytes.NewReader(body))
			rec := httptest.NewRecorder()

			server.ServeHTTP(rec, req)

			if rec.Code != http.StatusAccepted {
				t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
			}
			if service.submitted == nil {
				t.Fatal("request was not submitted")
			}
			if service.submitted.Language != tt.language || service.submitted.Entrypoint != tt.entrypoint {
				t.Fatalf("submitted = %+v", service.submitted)
			}
			files := readArchiveFiles(t, service.submitted.GetArchiveTargz())
			if got := string(files[tt.entrypoint]); got != tt.source {
				t.Fatalf("%s = %q, want %q", tt.entrypoint, got, tt.source)
			}
		})
	}
}

func readArchiveFiles(t *testing.T, archive []byte) map[string][]byte {
	t.Helper()
	gzipReader, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		t.Fatal(err)
	}
	defer gzipReader.Close()
	tarReader := tar.NewReader(gzipReader)
	files := map[string][]byte{}
	for {
		header, err := tarReader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(tarReader)
		if err != nil {
			t.Fatal(err)
		}
		files[header.Name] = body
	}
	return files
}

func mapKeys[K comparable, V any](values map[K]V) []K {
	keys := make([]K, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	return keys
}

func TestRunReturnsServiceUnavailableOnResourceExhaustion(t *testing.T) {
	service := &fakeService{submitErr: jobs.ErrResourceExhausted}
	server := New(service, "", nil).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/python/run", strings.NewReader(`{"source":"print('ok')"}`))
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var response errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Error != "resource_exhausted" {
		t.Fatalf("response = %+v", response)
	}
}

func TestRootRedirectsToRuntimes(t *testing.T) {
	server := New(&fakeService{}, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/v1/runtimes" {
		t.Fatalf("status = %d, location = %q", rec.Code, rec.Header().Get("Location"))
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("headers = %+v", rec.Header())
	}
}

func TestUnknownGETDoesNotUseRootRedirect(t *testing.T) {
	server := New(&fakeService{}, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/missing", nil))

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, location = %q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestRuntimesReturnJSONByDefault(t *testing.T) {
	server := New(&fakeService{}, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/runtimes", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("content-type = %q", rec.Header().Get("Content-Type"))
	}
	var response pb.ListRuntimesResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.GetRuntimes()) != 1 || response.GetRuntimes()[0].GetLanguage() != "go" {
		t.Fatalf("response = %+v", response.GetRuntimes())
	}
}

func TestRuntimesReturnJSONWhenJSONAcceptWins(t *testing.T) {
	server := New(&fakeService{}, "", nil).Handler()
	req := httptest.NewRequest(http.MethodGet, "/v1/runtimes", nil)
	req.Header.Set("Accept", "application/json, text/html")
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("content-type = %q", rec.Header().Get("Content-Type"))
	}
}

func TestRuntimesReturnHTMLForBrowsers(t *testing.T) {
	server := New(&fakeService{}, "", nil).Handler()
	req := httptest.NewRequest(http.MethodGet, "/v1/runtimes", nil)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("content-type = %q", rec.Header().Get("Content-Type"))
	}
	body := rec.Body.String()
	for _, want := range []string{
		"Sandkasten Runtimes",
		"<summary class=\"runtime-summary\">",
		"<h2>go</h2>",
		"1.26",
		"active",
		"<details class=\"runtime-card",
		"<div class=\"runtime-detail",
		"border-color: rgba(31, 196, 31, 0.45)",
		"background: rgba(31, 196, 31, 0.04)",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("HTML body missing %q: %s", want, body)
		}
	}
	if strings.Contains(body, "<article") {
		t.Fatalf("HTML should use compact details cards instead of always-open articles: %s", body)
	}
}

func TestGetJobReturnsAutoEncodedArtifacts(t *testing.T) {
	service := &fakeService{
		job: &pb.Job{
			JobId:    "job-1",
			Status:   pb.JobStatus_JOB_STATUS_SUCCEEDED,
			Language: "go",
			Runtime:  &pb.Runtime{Version: "1.26"},
			Result: &pb.JobResult{
				Stdout:             []byte("hello\n"),
				Stderr:             []byte{0xff, 0x00},
				WallTimeMs:         42,
				MemoryPeakBytes:    1024,
				ExitCode:           0,
				CpuUsageUsec:       7000,
				CpuThrottledUsec:   300,
				PidsPeak:           8,
				MemoryOomKillCount: 1,
			},
		},
	}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("security headers = %v", rec.Header())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Status != "JOB_STATUS_SUCCEEDED" || response.Stdout != "hello\n" || response.DurationMs != 42 {
		t.Fatalf("response = %+v", response)
	}
	if response.StdoutEnc != "utf8" || response.Stderr != "/wA=" || response.StderrEnc != "base64" {
		t.Fatalf("response = %+v", response)
	}
	if response.Diagnostics.MemoryPeakBytes != 1024 ||
		response.Diagnostics.CPUUsageUsec != 7000 ||
		response.Diagnostics.CPUThrottledUsec != 300 ||
		response.Diagnostics.PidsPeak != 8 ||
		response.Diagnostics.MemoryOOMKillCount != 1 {
		t.Fatalf("diagnostics = %+v", response.Diagnostics)
	}
}

func TestGetJobReportsOutputReadiness(t *testing.T) {
	tests := []struct {
		name   string
		job    *pb.Job
		ready  bool
		stdout string
	}{
		{"running without artifact", &pb.Job{Status: pb.JobStatus_JOB_STATUS_RUNNING, StartedAt: "2026-11-10T00:00:00Z"}, false, ""},
		{"canceling leased job before output arrives", &pb.Job{Status: pb.JobStatus_JOB_STATUS_CANCELED, StartedAt: "2026-11-10T00:00:00Z"}, false, ""},
		{"canceling never leased job", &pb.Job{Status: pb.JobStatus_JOB_STATUS_CANCELED}, true, ""},
		{"canceled job with empty completed artifact", &pb.Job{Status: pb.JobStatus_JOB_STATUS_CANCELED, StartedAt: "2026-11-10T00:00:00Z", Result: &pb.JobResult{}}, true, ""},
		{"canceled job with final output", &pb.Job{Status: pb.JobStatus_JOB_STATUS_CANCELED, StartedAt: "2026-11-10T00:00:00Z", Result: &pb.JobResult{Stdout: []byte("before stop\n")}}, true, "before stop\n"},
		{"dead letter has no future artifact", &pb.Job{Status: pb.JobStatus_JOB_STATUS_SYSTEM_ERROR, StartedAt: "2026-11-10T00:00:00Z", ErrorMessage: "maximum attempts exceeded"}, true, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			test.job.JobId = "job-1"
			server := New(&fakeService{job: test.job}, "", nil).Handler()
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1", nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
			}
			var body map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			// false must be explicit: absence means the server predates this field.
			ready, present := body["outputReady"]
			if !present || ready != test.ready {
				t.Fatalf("outputReady = %v, present = %t, want %t", ready, present, test.ready)
			}
			if body["stdout"] != test.stdout {
				t.Fatalf("stdout = %q, want %q", body["stdout"], test.stdout)
			}
		})
	}
}

func TestGetJobCanForceBase64Artifacts(t *testing.T) {
	service := &fakeService{
		job: &pb.Job{
			JobId:    "job-1",
			Status:   pb.JobStatus_JOB_STATUS_SUCCEEDED,
			Language: "go",
			Result:   &pb.JobResult{Stdout: []byte("hello\n")},
		},
	}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1?outputEncoding=base64", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Stdout != "aGVsbG8K" || response.StdoutEnc != "base64" {
		t.Fatalf("response = %+v", response)
	}
}

func TestGetJobRedactsRunnerPaths(t *testing.T) {
	const backendPath = "/var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/.laeufer-bin/main"
	service := &fakeService{
		job: &pb.Job{
			JobId:        "job-1",
			Status:       pb.JobStatus_JOB_STATUS_RUNTIME_FAILED,
			Language:     "go",
			ErrorMessage: "failed in " + backendPath,
			Result: &pb.JobResult{
				Stdout:        []byte(backendPath + "\n"),
				Stderr:        []byte("open /var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/user_info.txt: permission denied\n"),
				CompileStderr: []byte("# example.com/demo\n" + backendPath + ": error\n"),
			},
		},
	}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	body := rec.Body.String()
	if strings.Contains(body, "/var/lib/sandkasten/laeufer") || strings.Contains(body, "3c349dbd-ad6a-4d2b-9314-899f04fa4a9d") {
		t.Fatalf("response leaked runner path: %s", body)
	}
	if response.Stdout != "./main\n" {
		t.Fatalf("stdout = %q", response.Stdout)
	}
	if !strings.Contains(response.Stderr, "/workspace/user_info.txt") {
		t.Fatalf("stderr = %q", response.Stderr)
	}
	if !strings.Contains(response.CompileErr, "./main: error") {
		t.Fatalf("compile stderr = %q", response.CompileErr)
	}
	if !strings.Contains(response.ErrorMessage, "failed in ./main") {
		t.Fatalf("error message = %q", response.ErrorMessage)
	}
}

func TestGetJobRedactsTextBeforeBase64Encoding(t *testing.T) {
	const backendPath = "/var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/.laeufer-bin/main"
	service := &fakeService{
		job: &pb.Job{
			JobId:  "job-1",
			Status: pb.JobStatus_JOB_STATUS_SUCCEEDED,
			Result: &pb.JobResult{
				Stdout: []byte(backendPath + "\n"),
			},
		},
	}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1?outputEncoding=base64", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Stdout != base64.StdEncoding.EncodeToString([]byte("./main\n")) || response.StdoutEnc != "base64" {
		t.Fatalf("response = %+v", response)
	}
}

func TestRedactArtifactValidUTF8KeepsExistingBehavior(t *testing.T) {
	const backendPath = "/var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/.laeufer-bin/main"
	got := redactArtifact([]byte("run " + backendPath + "\n"))
	if string(got) != "run ./main\n" {
		t.Fatalf("redactArtifact() = %q, want %q", got, "run ./main\n")
	}
	unchanged := []byte("plain output\n")
	if got := redactArtifact(unchanged); !bytes.Equal(got, unchanged) {
		t.Fatalf("redactArtifact() = %q, want original", got)
	}
}

func TestRedactArtifactRedactsRunnerPathsInNonUTF8Output(t *testing.T) {
	const backendPath = "/var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/.laeufer-bin/main"
	body := append([]byte{0xff, '\n'}, []byte("stderr: "+backendPath+"\n")...)
	body = append(body, []byte("open .laeufer-cache/obj-12345: permission denied\n")...)
	body = append(body, 0xfe)

	got := redactArtifact(body)

	want := append([]byte{0xff, '\n'}, []byte("stderr: ./main\nopen [runner internal file]: permission denied\n")...)
	want = append(want, 0xfe)
	if !bytes.Equal(got, want) {
		t.Fatalf("redactArtifact() = %v, want %v", got, want)
	}
	if utf8.Valid(got) {
		t.Fatalf("redactArtifact() = %q, want binary bytes preserved verbatim", got)
	}
	if strings.Contains(string(got), "/var/lib/sandkasten/laeufer") || strings.Contains(string(got), "3c349dbd-ad6a-4d2b-9314-899f04fa4a9d") {
		t.Fatalf("redactArtifact() leaked runner path: %q", got)
	}
	if strings.Contains(string(got), ".laeufer-cache") {
		t.Fatalf("redactArtifact() leaked internal runner file: %q", got)
	}
}

func TestRedactArtifactPreservesBinaryBytesAroundRunnerPath(t *testing.T) {
	const backendPath = "/var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/.laeufer-bin/main"
	prefix := []byte{0x00, 0xff, 0x80, 0xfe, '\n'}
	suffix := []byte{0x81, 0x00, 0xfd}
	body := append(append(append([]byte{}, prefix...), []byte(backendPath)...), suffix...)

	got := redactArtifact(body)

	want := append(append(append([]byte{}, prefix...), []byte("./main")...), suffix...)
	if !bytes.Equal(got, want) {
		t.Fatalf("redactArtifact() = %v, want %v", got, want)
	}
}

func TestRedactArtifactLeavesNonUTF8OutputWithoutRunnerPathsUnchanged(t *testing.T) {
	body := []byte{0xff, 'o', 'k', 0xfe, '\n', 0x80}
	got := redactArtifact(body)
	if !bytes.Equal(got, body) {
		t.Fatalf("redactArtifact() = %v, want original bytes %v", got, body)
	}
}

func TestGetJobRedactsRunnerPathsInNonUTF8Base64Output(t *testing.T) {
	const backendPath = "/var/lib/sandkasten/laeufer/3c349dbd-ad6a-4d2b-9314-899f04fa4a9d/src/.laeufer-bin/main"
	rawOutput := append([]byte{0xff, '\n'}, []byte(backendPath+"\n")...)
	service := &fakeService{
		job: &pb.Job{
			JobId:  "job-1",
			Status: pb.JobStatus_JOB_STATUS_SUCCEEDED,
			Result: &pb.JobResult{Stdout: rawOutput},
		},
	}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1?outputEncoding=base64", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var response jobResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.StdoutEnc != "base64" {
		t.Fatalf("stdout encoding = %q, want base64", response.StdoutEnc)
	}
	decoded, err := base64.StdEncoding.DecodeString(response.Stdout)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(decoded), "/var/lib/sandkasten/laeufer") || strings.Contains(rec.Body.String(), base64.StdEncoding.EncodeToString([]byte(backendPath))) {
		t.Fatalf("response leaked runner path: %s", rec.Body.String())
	}
	want := append([]byte{0xff, '\n'}, []byte("./main\n")...)
	if !bytes.Equal(decoded, want) {
		t.Fatalf("decoded stdout = %v, want %v", decoded, want)
	}
	if utf8.Valid(decoded) {
		t.Fatalf("decoded stdout = %q, want binary bytes preserved verbatim", decoded)
	}
}

func TestGetJobRejectsInvalidOutputEncoding(t *testing.T) {
	service := &fakeService{
		job: &pb.Job{JobId: "job-1", Status: pb.JobStatus_JOB_STATUS_SUCCEEDED, Result: &pb.JobResult{}},
	}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1?outputEncoding=hex", nil))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestCancelJobCancelsRequestedJob(t *testing.T) {
	service := &fakeService{}
	server := New(service, "dev-token", nil).Handler()
	req := httptest.NewRequest(http.MethodPost, "/v1/jobs/job-1/cancel", nil)
	req.Header.Set("Authorization", "Bearer dev-token")
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if service.canceled == nil || service.canceled.JobId != "job-1" {
		t.Fatalf("cancel request = %+v", service.canceled)
	}
	var response submitResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.JobID != "job-1" || response.Status != "JOB_STATUS_CANCELED" {
		t.Fatalf("response = %+v", response)
	}
}

func TestCancelJobMapsServiceErrors(t *testing.T) {
	service := &fakeService{cancelErr: jobs.ErrNotFound}
	server := New(service, "", nil).Handler()
	rec := httptest.NewRecorder()

	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/jobs/missing/cancel", nil))

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestRunRejectsOversizedRequestBody(t *testing.T) {
	service := &fakeService{}
	rec := httptest.NewRecorder()
	body := `{"source":"` + strings.Repeat("x", 512*1024) + `"}`

	New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", strings.NewReader(body)))

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusRequestEntityTooLarge, rec.Body.String())
	}
	if service.submitted != nil {
		t.Fatal("oversized request was submitted")
	}
	var response errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Error != "request_too_large" {
		t.Fatalf("error response = %+v", response)
	}
}

func TestRunRejectsOversizedTrailingData(t *testing.T) {
	body := `{"source":"package main"}` + strings.Repeat(" ", 512*1024)
	service := &fakeService{}
	rec := httptest.NewRecorder()

	New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", strings.NewReader(body)))

	if rec.Code != http.StatusRequestEntityTooLarge || service.submitted != nil {
		t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
	}
}

func TestRunRejectsTrailingJSON(t *testing.T) {
	for _, body := range []string{`{"source":"package main"} {}`, `{"source":"package main"} trailing`} {
		service := &fakeService{}
		rec := httptest.NewRecorder()

		New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/go/run", strings.NewReader(body)))

		if rec.Code != http.StatusBadRequest || service.submitted != nil {
			t.Fatalf("status = %d, submitted = %v, body = %s", rec.Code, service.submitted != nil, rec.Body.String())
		}
	}
}

func TestGetJobRedactsInternalErrors(t *testing.T) {
	const sensitiveDetail = "pq: connection failed at 10.0.0.12:5432"
	service := &fakeService{jobErr: errors.New(sensitiveDetail)}
	rec := httptest.NewRecorder()

	New(service, "", nil).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/jobs/job-1", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusInternalServerError)
	}
	if strings.Contains(rec.Body.String(), sensitiveDetail) {
		t.Fatalf("response leaked sensitive detail: %s", rec.Body.String())
	}
	var response errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Error != "internal_error" || response.Message != "internal server error" {
		t.Fatalf("response = %+v", response)
	}
}

func TestInternalErrorIsLoggedWithoutLeakingToClient(t *testing.T) {
	var logs bytes.Buffer
	api := New(&fakeService{submitErr: errors.New("database connection refused")}, "", nil)
	api.logger = log.New(&logs, "", 0)
	rec := httptest.NewRecorder()

	api.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/run?token=secret", strings.NewReader(`{"language":"go","source":"package main"}`)))

	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "database connection refused") {
		t.Fatalf("response = %d %s", rec.Code, rec.Body.String())
	}
	var response errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Error != "internal_error" || response.Message != "internal server error" {
		t.Fatalf("response = %+v", response)
	}
	got := logs.String()
	if !strings.Contains(got, `method=POST path=/v1/run status=500`) || !strings.Contains(got, "database connection refused") || strings.Contains(got, "token=secret") {
		t.Fatalf("server log = %q", got)
	}
}
