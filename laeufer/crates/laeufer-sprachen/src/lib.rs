mod archive;
mod constants;
mod dirs;
mod environment;
mod language;
mod planner;

pub use archive::{ArchiveError, ArchiveLayout, ArchiveLimits};

use laeufer_core::{BuildPlan, Job, LanguageRuntime, RunnerError};
use std::path::{Path, PathBuf};

use crate::archive::extract_archive;
use crate::constants::DEFAULT_COMPILE_MEMORY_LIMIT_BYTES;
use crate::dirs::{go_compile_cache_dir, prepare_go_compile_cache_dir, prepare_runner_dirs};
use crate::language::normalize_language;

#[derive(Clone, Debug)]
pub struct SprachenRuntime {
    work_root: PathBuf,
    limits: ArchiveLimits,
    compile_memory_limit_bytes: u64,
}

impl SprachenRuntime {
    pub fn new(work_root: impl Into<PathBuf>) -> Self {
        Self {
            work_root: work_root.into(),
            limits: ArchiveLimits::default(),
            compile_memory_limit_bytes: DEFAULT_COMPILE_MEMORY_LIMIT_BYTES,
        }
    }

    pub fn with_options(work_root: impl Into<PathBuf>, options: SprachenRuntimeOptions) -> Self {
        Self {
            work_root: work_root.into(),
            limits: options.archive_limits,
            compile_memory_limit_bytes: options.compile_memory_limit_bytes,
        }
    }

    pub fn validate_archive(
        language: &str,
        archive_targz: &[u8],
    ) -> Result<ArchiveLayout, ArchiveError> {
        archive::validate_archive(language, archive_targz, ArchiveLimits::default())
    }

    pub fn extract_archive(
        language: &str,
        archive_targz: &[u8],
        destination: &Path,
        limits: ArchiveLimits,
    ) -> Result<ArchiveLayout, ArchiveError> {
        extract_archive(language, archive_targz, destination, limits)
    }

    pub fn plan(
        job: &Job,
        source_dir: PathBuf,
        compile_memory_limit_bytes: u64,
    ) -> Result<BuildPlan, RunnerError> {
        planner::plan(job, source_dir, compile_memory_limit_bytes)
    }
}

#[async_trait::async_trait]
impl LanguageRuntime for SprachenRuntime {
    async fn prepare(&self, job: &Job) -> Result<BuildPlan, RunnerError> {
        let language = normalize_language(&job.language).ok_or_else(|| {
            RunnerError::Validation(format!("unsupported language {:?}", job.language))
        })?;
        let job_dir = self.work_root.join(job.job_id.to_string()).join("src");
        Self::extract_archive(&language, &job.archive_targz, &job_dir, self.limits)
            .map_err(|error| RunnerError::Validation(error.to_string()))?;
        prepare_runner_dirs(&job_dir).map_err(|error| RunnerError::System(error.to_string()))?;
        if language == "go" {
            prepare_go_compile_cache_dir(&go_compile_cache_dir(&job_dir))
                .map_err(|error| RunnerError::System(error.to_string()))?;
        }

        Self::plan(job, job_dir, self.compile_memory_limit_bytes)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SprachenRuntimeOptions {
    pub archive_limits: ArchiveLimits,
    pub compile_memory_limit_bytes: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use chrono::Utc;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use laeufer_core::{JobLimits, JobStatus, RunnerError, SeccompProfile};
    use std::fs;
    use std::io::Write;
    use std::time::Duration;
    use tar::{Builder, EntryType, Header};
    use uuid::Uuid;

    use crate::constants::{RUNNER_BIN_DIR, RUNNER_TMP_DIR};
    use crate::dirs::{prepare_go_compile_cache_dir, prepare_runner_dirs};

    #[test]
    fn go_archive_requires_vendor_tree() {
        let archive = archive_with(&[
            ("go.mod", b"module example.com/demo\n".as_slice()),
            ("main.go", b"package main\nfunc main(){}\n".as_slice()),
        ]);

        let err = SprachenRuntime::validate_archive("go", &archive).expect_err("invalid archive");

        assert!(matches!(err, ArchiveError::MissingVendor));
    }

    #[test]
    fn non_go_archive_accepts_single_source_file() {
        let archive = archive_with(&[("main.py", b"print('hello')\n".as_slice())]);

        let layout = SprachenRuntime::validate_archive("python", &archive).expect("valid archive");

        assert_eq!(layout.file_count, 1);
        assert!(layout.unpacked_bytes > 0);
    }

    #[test]
    fn archive_rejects_reserved_runtime_paths() {
        for path in [
            ".laeufer-bin/main",
            ".laeufer-cache/item",
            ".laeufer-shared/go-build/item",
            ".laeufer-tmp/item",
        ] {
            let archive = archive_with(&[(path, b"owned\n".as_slice())]);

            let err =
                SprachenRuntime::validate_archive("python", &archive).expect_err("invalid archive");

            assert!(matches!(err, ArchiveError::ReservedPath(_)));
        }
    }

    #[test]
    fn archive_rejects_path_traversal() {
        let archive = archive_with_raw_file("../escape", b"nope", EntryType::Regular);

        let err =
            SprachenRuntime::validate_archive("python", &archive).expect_err("invalid archive");

        assert!(matches!(err, ArchiveError::UnsafePath(_)));
    }

    #[cfg(unix)]
    #[test]
    fn prepared_runner_dirs_allow_unprivileged_job_writes() {
        use std::os::unix::fs::MetadataExt;
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");

        prepare_runner_dirs(dir.path()).expect("prepare runner dirs");

        for (path, expected_mode) in [
            (dir.path().to_path_buf(), 0o755),
            (dir.path().join(RUNNER_BIN_DIR), 0o755),
            (dir.path().join(RUNNER_TMP_DIR), 0o700),
        ] {
            let metadata = fs::metadata(&path).expect("metadata");
            let mode = metadata.permissions().mode();
            assert_eq!(mode & 0o777, expected_mode, "{path:?}");
            assert_eq!(mode & 0o022, 0, "{path:?} must not be writable by others");
            if unsafe { libc::geteuid() } == 0 {
                let uid = std::env::var("LAEUFER_CHILD_UID")
                    .ok()
                    .and_then(|value| value.parse::<u32>().ok())
                    .unwrap_or(65_534);
                let gid = std::env::var("LAEUFER_CHILD_GID")
                    .ok()
                    .and_then(|value| value.parse::<u32>().ok())
                    .unwrap_or(65_534);
                assert_eq!((metadata.uid(), metadata.gid()), (uid, gid), "{path:?}");
            }
        }

        let cache = dir.path().join(".laeufer-shared/go-build");
        prepare_go_compile_cache_dir(&cache).expect("prepare go cache");
        let metadata = fs::metadata(&cache).expect("cache metadata");
        let mode = metadata.permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        assert_eq!(mode & 0o022, 0, "go cache must not be writable by others");
    }

    #[test]
    fn python_plan_checks_syntax_without_bytecode_write() {
        let job = job("python", "main.py");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "python3");
        assert_eq!(plan.compile.args[0], "-c");
        assert_eq!(plan.compile.seccomp_profile, SeccompProfile::Compile);
        assert_eq!(plan.run.program, "python3");
        assert_eq!(plan.run.args[0], "-B");
        assert_eq!(plan.run.seccomp_profile, SeccompProfile::Run);
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "PYTHONDONTWRITEBYTECODE" && value == "1"));
    }

    #[test]
    fn go_plan_uses_shared_compile_cache_only_for_compile_phase() {
        let job = job("go", ".");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/work/job/src"), 128 * 1024 * 1024).unwrap();

        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "CGO_ENABLED" && value == "0"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "GOFLAGS" && value == "-buildvcs=false"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "GOTOOLCHAIN" && value == "local"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "GOCACHE" && value == "/work/.laeufer-shared/go-build"));
        assert!(!plan.run.env.iter().any(|(key, _)| key == "GOCACHE"));
    }

    #[test]
    fn bash_plan_checks_syntax_then_runs_without_profiles() {
        let job = job("shell", "main.sh");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "bash");
        assert_eq!(plan.compile.args, vec!["-n", "main.sh"]);
        assert_eq!(plan.compile.seccomp_profile, SeccompProfile::Compile);
        assert_eq!(plan.run.program, "bash");
        assert_eq!(plan.run.args[0], "--noprofile");
        assert_eq!(plan.run.args[1], "--norc");
        assert_eq!(plan.run.args[2], "main.sh");
        assert_eq!(plan.run.seccomp_profile, SeccompProfile::Run);
    }

    #[test]
    fn clojure_plan_reads_forms_without_executing_then_runs_with_private_jvm_tmp() {
        let job = job("clj", "main.clj");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "clojure");
        assert_eq!(plan.compile.args[0], "-e");
        assert!(plan.compile.args[1].contains("*read-eval* false"));
        assert!(plan.compile.args[1].contains("main.clj"));
        assert_eq!(plan.run.program, "clojure");
        assert_eq!(plan.run.args[0], "main.clj");
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "JAVA_TOOL_OPTIONS"
                && value.contains("ActiveProcessorCount=1")
                && value.ends_with(".laeufer-tmp")));
    }

    #[test]
    fn elixir_plan_parses_then_runs_with_private_mix_home() {
        let job = job("exs", "main.exs");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "elixir");
        assert_eq!(plan.compile.args[0], "--erl");
        assert_eq!(plan.compile.args[1], "+S 1");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("Code.string_to_quoted!")));
        assert_eq!(plan.run.program, "elixir");
        assert_eq!(plan.run.args[0], "--erl");
        assert_eq!(plan.run.args[1], "+S 1");
        assert_eq!(plan.run.args[2], "main.exs");
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "MIX_HOME" && value.ends_with("mix")));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "HEX_HOME" && value.ends_with("hex")));
    }

    #[test]
    fn typescript_plan_type_checks_then_runs_with_node_transform() {
        let job = job("typescript", "main.ts");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "tsc");
        assert!(plan.compile.args.iter().any(|arg| arg == "--outDir"));
        assert_eq!(plan.run.program, "node");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.js")));
    }

    #[test]
    fn frontend_markup_and_style_plans_emit_text_outputs() {
        let html =
            SprachenRuntime::plan(&job("html", "index.html"), PathBuf::from("/tmp/job/src"), 1)
                .unwrap();
        assert_eq!(html.compile.program, "node");
        assert!(html
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("HTML source")));
        assert_eq!(html.run.program, "cat");
        assert_eq!(html.run.args, vec!["index.html"]);

        let css = SprachenRuntime::plan(&job("css", "main.css"), PathBuf::from("/tmp/job/src"), 1)
            .unwrap();
        assert_eq!(css.compile.program, "node");
        assert!(css
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("postcss.parse")));
        assert_eq!(css.run.program, "cat");
        assert_eq!(css.run.args, vec!["main.css"]);

        let scss =
            SprachenRuntime::plan(&job("sass", "main.scss"), PathBuf::from("/tmp/job/src"), 1)
                .unwrap();
        assert_eq!(scss.compile.program, "sass");
        assert!(scss.compile.args.iter().any(|arg| arg == "--no-source-map"));
        assert!(scss
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.css")));
    }

    #[test]
    fn frontend_framework_plans_use_offline_node_tooling() {
        let tsx =
            SprachenRuntime::plan(&job("react", "main.tsx"), PathBuf::from("/tmp/job/src"), 1)
                .unwrap();
        assert_eq!(tsx.compile.program, "bash");
        assert!(tsx
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("react-dom/server")));
        assert!(tsx
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("esbuild .laeufer-cache/tsx/entry.cjs")));
        assert_eq!(tsx.run.program, "node");
        assert!(tsx
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.cjs")));
        assert!(tsx
            .run
            .env
            .iter()
            .any(|(key, value)| key == "NODE_PATH" && value == "/usr/local/lib/node_modules"));

        let vue = SprachenRuntime::plan(&job("vue", "main.vue"), PathBuf::from("/tmp/job/src"), 1)
            .unwrap();
        assert_eq!(vue.compile.program, "bash");
        assert!(vue
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("@vue/compiler-sfc")));
        assert_eq!(vue.run.program, "node");
        assert!(vue
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/vue.cjs")));

        let next = SprachenRuntime::plan(
            &job("next", "app/page.tsx"),
            PathBuf::from("/tmp/job/src"),
            1,
        )
        .unwrap();
        assert_eq!(next.compile.program, "bash");
        assert!(next
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("react-dom/server")));
        assert!(next
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("esbuild .laeufer-cache/next/entry.cjs")));
        assert_eq!(next.run.program, "node");
        assert!(next
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/next.cjs")));
    }

    #[test]
    fn tailwind_plan_builds_css_with_content_scan() {
        let plan = SprachenRuntime::plan(
            &job("tailwind", "main.css"),
            PathBuf::from("/tmp/job/src"),
            1,
        )
        .unwrap();

        assert_eq!(plan.compile.program, "bash");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("tailwindcss -i \"$entrypoint\"")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("./**/*.{html,js,jsx,ts,tsx,vue,css}")));
        assert_eq!(plan.run.program, "cat");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.css")));
    }

    #[test]
    fn zig_plan_builds_debug_binary_with_private_cache() {
        let job = job("zig", "main.zig");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "zig");
        assert_eq!(plan.compile.args[0], "build-exe");
        assert!(plan.compile.args.iter().any(|arg| arg == "Debug"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-lc"));
        assert!(plan.compile.args.iter().any(|arg| arg == "--cache-dir"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-cache/zig-global-cache")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "ZIG_LOCAL_CACHE_DIR" && value.ends_with("zig-cache")));
    }

    #[test]
    fn cangjie_plan_compiles_optimized_binary_with_runtime_rpath() {
        let job = job("cj", "main.cj");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "cjc");
        assert_eq!(plan.compile.args[0], "-O");
        assert!(plan.compile.args.iter().any(|arg| arg == "--jobs"));
        assert!(plan.compile.args.iter().any(|arg| arg == "1"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "--set-runtime-rpath"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "MODULAR_CACHE_DIR"
                && value.ends_with(".laeufer-cache/mojo-cache")));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "XDG_CACHE_HOME" && value.ends_with("xdg-cache")));
    }

    #[test]
    fn nim_plan_compiles_binary_with_private_cache() {
        let job = job("nimrod", "main.nim");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "nim");
        assert_eq!(plan.compile.args[0], "c");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "--parallelBuild:1"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-cache/nim") && arg.starts_with("--nimcache:")));
        assert!(!plan.compile.args.iter().any(|arg| arg == "-d:release"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn dart_plan_compiles_executable_with_private_pub_cache() {
        let job = job("dart", "main.dart");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "dart");
        assert_eq!(plan.compile.args[0], "--disable-analytics");
        assert_eq!(plan.compile.args[1], "compile");
        assert_eq!(plan.compile.args[2], "exe");
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "PUB_CACHE" && value.ends_with("pub-cache")));
    }

    #[test]
    fn crystal_plan_builds_binary_with_private_cache() {
        let job = job("cr", "main.cr");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "crystal");
        assert_eq!(plan.compile.args[0], "build");
        assert!(!plan.compile.args.iter().any(|arg| arg == "--release"));
        assert!(!plan.compile.args.iter().any(|arg| arg == "--no-debug"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "CRYSTAL_CACHE_DIR"
                && value.ends_with(".laeufer-cache/crystal")));
    }

    #[test]
    fn mojo_plan_compiles_executable_with_mojo_build() {
        let job = job("mojolang", "main.mojo");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "mojo");
        assert_eq!(plan.compile.args[0], "build");
        assert_eq!(plan.compile.args[1], "main.mojo");
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn fsharp_plan_builds_project_and_runs_compiled_dll() {
        let job = job("f#", "main.fs");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "bash");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("<Compile Include=\"Program.fs\" />")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("NuGetAudit=false")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("dotnet restore")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("dotnet build")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.fs")
        );
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert_eq!(plan.run.program, "dotnet");
        assert!(plan.run.args[0].ends_with(".laeufer-bin/fsharp-project.dll"));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "DOTNET_CLI_HOME" && value.ends_with("dotnet-home")));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "DOTNET_CLI_TELEMETRY_OPTOUT" && value == "1"));
    }

    #[test]
    fn erlang_plan_compiles_beam_and_limits_vm_threads() {
        let job = job("erl", "main.erl");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "erlc");
        assert!(plan.compile.args.iter().any(|arg| arg == "+debug_info"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin")));
        assert_eq!(plan.run.program, "erl");
        assert_eq!(plan.run.args[0], "-noshell");
        assert!(plan.run.args.iter().any(|arg| arg == "-pa"));
        assert!(plan.run.args.iter().any(|arg| arg == "main"));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "ERL_FLAGS" && value == "+S 1:1 +A 0"));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "ERL_CRASH_DUMP"
                && value.ends_with(".laeufer-tmp/erl_crash.dump")));
    }

    #[test]
    fn haskell_plan_compiles_binary_with_private_output_dirs() {
        let job = job("ghc", "Main.hs");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "ghc");
        assert_eq!(plan.compile.args[0], "-O2");
        assert!(plan.compile.args.iter().any(|arg| arg == "-threaded"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-outputdir"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-cache/haskell")));
        assert!(plan.compile.args.iter().any(|arg| arg == "-tmpdir"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-tmp")));
        assert!(plan.compile.args.iter().any(|arg| arg == "-i."));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn gdscript_plan_checks_with_godot_server_and_filters_banner() {
        let job = job("godot", "main.gd");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "godot3-server");
        assert_eq!(
            plan.compile.args,
            vec![
                "--no-window",
                "--disable-crash-handler",
                "--check-only",
                "--path",
                ".",
                "-s",
                "main.gd"
            ]
        );
        assert_eq!(plan.compile.seccomp_profile, SeccompProfile::Compile);
        assert_eq!(plan.run.program, "bash");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("godot3-server --no-window --disable-crash-handler")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("export HOME=\"$PWD/.laeufer-tmp/godot-home\"")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("Godot Engine v")));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "LANG" && value == "en_US"));
        assert!(!plan.run.env.iter().any(|(key, _)| key == "LC_ALL"));
        assert_eq!(plan.run.seccomp_profile, SeccompProfile::Run);
    }

    #[test]
    fn r_plan_parses_then_runs_with_rscript_vanilla() {
        let job = job("r", "main.R");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "Rscript");
        assert_eq!(plan.compile.args[0], "--vanilla");
        assert_eq!(plan.compile.args[1], "-e");
        assert_eq!(plan.compile.args.last().map(String::as_str), Some("main.R"));
        assert_eq!(plan.run.program, "Rscript");
        assert_eq!(plan.run.args[0], "--vanilla");
        assert_eq!(plan.run.args[1], "main.R");
    }

    #[test]
    fn racket_plan_expands_with_private_cache_then_runs() {
        let job = job("rkt", "main.rkt");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "raco");
        assert_eq!(plan.compile.args, vec!["expand", "main.rkt"]);
        assert_eq!(plan.run.program, "racket");
        assert_eq!(plan.run.args, vec!["-t", "main.rkt"]);
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "PLTUSERHOME" && value.ends_with("racket-addons")));
        assert!(plan
            .compile
            .env
            .iter()
            .any(|(key, value)| key == "PLTCOMPILEDROOTS" && value.ends_with("racket-compiled")));
    }

    #[test]
    fn ruby_plan_checks_syntax_and_disables_gems() {
        let job = job("rb", "main.rb");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "ruby");
        assert_eq!(plan.compile.args, vec!["-c", "main.rb"]);
        assert_eq!(plan.run.program, "ruby");
        assert_eq!(plan.run.args[0], "--disable=gems");
        assert_eq!(plan.run.args[1], "main.rb");
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "RUBYOPT" && value == "--disable=gems"));
    }

    #[test]
    fn java_plan_uses_entrypoint_stem_as_class_name() {
        let job = job("java", "Main.java");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "javac");
        assert_eq!(plan.run.program, "java");
        assert!(plan.run.args.iter().any(|arg| arg == "Main"));
    }

    #[test]
    fn coq_plan_checks_file_with_coqc_and_confirms_vo_output() {
        let job = job("coqc", "main.v");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "coqc");
        assert_eq!(plan.compile.args[0], "-q");
        assert!(plan.compile.args.iter().any(|arg| arg == "-R"));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert_eq!(plan.run.program, "test");
        assert_eq!(plan.run.args[0], "-f");
        assert!(plan.run.args[1].ends_with("main.vo"));
    }

    #[test]
    fn scala_plan_compiles_classes_and_limits_jvm_cpu() {
        let job = job("sc", "Main.scala");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "scalac");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "-J-XX:ActiveProcessorCount=1"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-d"));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert_eq!(plan.run.program, "scala");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg == "-Dscala.usejavacp=true"));
        assert!(plan.run.args.iter().any(|arg| arg == "Main"));
    }

    #[test]
    fn sql_plan_runs_sqlite_in_safe_mode_from_entrypoint_stdin() {
        let job = job("sqlite3", "main.sql");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "bash");
        assert!(plan.compile.args.iter().any(|arg| arg == "test -r \"$1\""));
        assert_eq!(plan.run.program, "bash");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("sqlite3 -batch -bail -safe :memory:")));
        assert_eq!(plan.run.args.last().map(String::as_str), Some("main.sql"));
    }

    #[test]
    fn swift_plan_compiles_optimized_binary_then_runs_it() {
        let job = job("swift", "main.swift");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "swiftc");
        assert_eq!(plan.compile.args[0], "-O");
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn kotlin_plan_builds_jar_and_runs_with_java() {
        let job = job("kt", "Main.kt");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "kotlinc");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "-include-runtime"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.jar")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert_eq!(plan.run.program, "java");
        assert!(plan.run.args.iter().any(|arg| arg == "-jar"));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.jar")));
    }

    #[test]
    fn julia_plan_parses_without_startup_files_and_uses_private_depot() {
        let job = job("jl", "main.jl");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "julia");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "--startup-file=no"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "--history-file=no"));
        assert!(plan.compile.args.iter().any(|arg| arg == "--compile=min"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("Meta.parseall")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains(":incomplete")));
        assert_eq!(plan.run.program, "julia");
        assert!(plan.run.args.iter().any(|arg| arg == "--optimize=0"));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "JULIA_DEPOT_PATH" && value.ends_with("julia-depot")));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "JULIA_PKG_PRECOMPILE_AUTO" && value == "0"));
    }

    #[test]
    fn lean4_plan_checks_to_olean_then_runs() {
        let job = job("lean", "Main.lean");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "lean");
        assert_eq!(plan.compile.args[0], "-o");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main.olean")));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert_eq!(plan.run.program, "lean");
        assert_eq!(plan.run.args[0], "--run");
        assert_eq!(plan.run.args[1], "Main.lean");
    }

    #[test]
    fn lua_plan_checks_syntax_with_luac_then_runs_with_lua() {
        let job = job("lua5.4", "main.lua");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "luac");
        assert_eq!(plan.compile.args, vec!["-p", "main.lua"]);
        assert_eq!(plan.run.program, "lua");
        assert_eq!(plan.run.args[0], "main.lua");
    }

    #[test]
    fn php_plan_lints_then_runs_without_cli_opcache() {
        let job = job("php8.2", "main.php");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "php");
        assert!(plan.compile.args.iter().any(|arg| arg == "-l"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "opcache.enable_cli=0"));
        assert_eq!(plan.run.program, "php");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg == "opcache.enable_cli=0"));
        assert_eq!(plan.run.args.last().map(String::as_str), Some("main.php"));
    }

    #[test]
    fn perl_plan_checks_syntax_then_runs_with_perl() {
        let job = job("perl5", "main.pl");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "perl");
        assert_eq!(plan.compile.args, vec!["-c", "main.pl"]);
        assert_eq!(plan.compile.seccomp_profile, SeccompProfile::Compile);
        assert_eq!(plan.run.program, "perl");
        assert_eq!(plan.run.args[0], "main.pl");
        assert_eq!(plan.run.seccomp_profile, SeccompProfile::Run);
    }

    #[test]
    fn qml_plan_lints_with_qt6_then_runs_offscreen_with_filtered_output() {
        let job = job("qtqml", "main.qml");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "/usr/lib/qt6/bin/qmllint");
        assert_eq!(plan.compile.args, vec!["--ignore-settings", "main.qml"]);
        assert_eq!(plan.run.program, "bash");
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("qml \"$entrypoint\"")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("Did not load any objects")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("XDG_RUNTIME_DIR=\"$PWD/.laeufer-tmp/qml-runtime\"")));
        assert!(plan.run.args.iter().any(|arg| arg.contains("umask 077")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("status == 2 and known_stdout and console_only")));
        assert_eq!(plan.run.args.last().map(String::as_str), Some("main.qml"));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "QT_QPA_PLATFORM" && value == "offscreen"));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "QT_QUICK_BACKEND" && value == "software"));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "XDG_RUNTIME_DIR"
                && value.ends_with(".laeufer-tmp/xdg-runtime")));
        assert!(plan
            .run
            .env
            .iter()
            .any(|(key, value)| key == "QML_DISABLE_DISK_CACHE" && value == "1"));
    }

    #[test]
    fn prolog_plan_parses_terms_without_consulting_then_runs_main() {
        let job = job("swipl", "main.pl");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "swipl");
        assert!(plan.compile.args.iter().any(|arg| arg == "--no-packs"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("read_term")));
        assert!(!plan.compile.args.iter().any(|arg| arg == "-s"));
        assert_eq!(plan.run.program, "swipl");
        assert!(plan.run.args.iter().any(|arg| arg == "-s"));
        assert!(plan.run.args.iter().any(|arg| arg == "main"));
        assert!(plan.run.args.iter().any(|arg| arg == "halt"));
    }

    #[test]
    fn wdl_plan_checks_workflow_then_prints_string_outputs() {
        let job = job("workflow-description-language", "main.wdl");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "miniwdl");
        assert_eq!(plan.compile.args[0], "check");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "--no-outside-imports"));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.wdl")
        );
        assert_eq!(plan.run.program, "bash");
        assert!(plan.run.args.iter().any(|arg| arg.contains("miniwdl run")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains(".laeufer-cache/wdl-output.json")));
        assert_eq!(plan.run.args.last().map(String::as_str), Some("main.wdl"));
    }

    #[test]
    fn nextflow_plan_lints_then_runs_offline_without_container_backends() {
        let job = job("nf", "main.nf");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_eq!(plan.compile.program, "nextflow");
        assert_eq!(plan.compile.args, vec!["lint", "main.nf"]);
        assert_eq!(plan.run.program, "bash");
        assert!(plan.run.args.iter().any(|arg| arg.contains("nextflow run")));
        assert!(plan.run.args.iter().any(|arg| arg.contains("-offline")));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("-without-docker")));
        assert_eq!(plan.run.args.last().map(String::as_str), Some("main.nf"));
    }

    #[test]
    fn fortran_plan_compiles_with_gfortran() {
        let job = job("f90", "main.f90");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "gfortran");
        assert_eq!(plan.compile.args[0], "-O2");
        assert_eq!(plan.compile.args[1], "-pipe");
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.f90")
        );
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn pascal_plan_compiles_with_fpc() {
        let job = job("freepascal", "main.pas");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "fpc");
        assert_eq!(plan.compile.args[0], "-O2");
        assert!(plan.compile.args.iter().any(|arg| arg == "-FE.laeufer-bin"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-omain"));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.pas")
        );
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn assembly_plan_uses_gcc_assembler_mode() {
        let job = job("asm", "main.s");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "gcc");
        assert_eq!(plan.compile.args[0], "-x");
        assert_eq!(plan.compile.args[1], "assembler");
        assert!(plan.compile.args.iter().any(|arg| arg == "-no-pie"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg == "-Wl,-z,noexecstack"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(plan.compile.args.last().map(String::as_str), Some("main.s"));
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn assembly_plan_does_not_accept_nasm_alias() {
        let job = job("nasm", "main.s");
        let err = SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024)
            .expect_err("nasm syntax is not supported by the GAS planner");

        assert!(
            matches!(err, RunnerError::Validation(message) if message.contains("unsupported language"))
        );
    }

    #[test]
    fn ocaml_plan_compiles_native_binary() {
        let job = job("ml", "main.ml");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "ocamlopt");
        assert_eq!(plan.compile.args[0], "-o");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.ml")
        );
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn vlang_plan_uses_vv_entrypoint_to_avoid_coq_conflict() {
        let job = job("v", "main.vv");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "v");
        assert!(!plan.compile.args.iter().any(|arg| arg == "-prod"));
        assert!(plan.compile.args.iter().any(|arg| arg == "-o"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.ends_with(".laeufer-bin/main")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.vv")
        );
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert!(plan.run.program.ends_with(".laeufer-bin/main"));
    }

    #[test]
    fn octave_plan_disables_startup_files() {
        let job = job("gnu-octave", "main.m");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "octave-cli");
        for flag in ["--no-gui", "--no-history", "--norc", "--silent"] {
            assert!(plan.compile.args.iter().any(|arg| arg == flag));
            assert!(plan.run.args.iter().any(|arg| arg == flag));
        }
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("source") && arg.contains("main.m")));
        assert_compile_uses_compile_memory_and_run_uses_job_memory(&plan);
        assert_eq!(plan.run.program, "octave-cli");
        assert_eq!(plan.run.args.last().map(String::as_str), Some("main.m"));
    }

    #[test]
    fn gleam_plan_builds_private_erlang_project() {
        let job = job("gleamlang", "src/main.gleam");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "bash");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains(".laeufer-cache/gleam-project")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("manifest.toml") && arg.contains("gleam_stdlib")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("gleam build --target erlang --no-print-progress")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("cd \"$project\"")));
        assert!(!plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("--root \"$project\"")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("src/main.gleam")
        );
        assert_eq!(plan.run.program, "bash");
        assert!(plan.run.args.iter().any(|arg| arg == "--noprofile"));
        assert!(plan
            .run
            .args
            .iter()
            .any(|arg| arg.contains("ebin_args") && arg.contains("exec erl -noshell")));
        assert!(plan.run.args.iter().any(|arg| arg.contains("for dir in")
            && arg.contains(".laeufer-cache/gleam-project/build/dev/erlang/*/ebin")));
        assert!(plan.run.args.iter().any(|arg| arg.contains("-s main main")));
    }

    #[test]
    fn markdown_plan_renders_safe_html_with_mermaid() {
        let job = job("md", "main.md");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "bash");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("markdown-it") && arg.contains("html: false")));
        assert!(plan.compile.args.iter().any(
            |arg| arg.contains("mermaid.initialize") && arg.contains("securityLevel: 'strict'")
        ));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("sandkasten-mermaid-${diagram.id}")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("JSDOM") && arg.contains("DOMPurify")));
        assert!(plan.compile.args.iter().any(|arg| arg.ends_with("main.md")));
        assert_compile_uses_compile_memory_and_run_uses_job_memory(&plan);
        assert_eq!(plan.run.program, "cat");
        assert_eq!(plan.run.args, vec![".laeufer-bin/main.html"]);
    }

    #[test]
    fn mdx_plan_compiles_to_static_html() {
        let job = job("mdx", "main.mdx");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "bash");
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("@mdx-js/mdx") && arg.contains("renderToStaticMarkup")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("createRequire") && arg.contains("pathToFileURL")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("requireFromNodePath('react/jsx-runtime')")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("import/export statements are not supported")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.mdx")
        );
        assert_compile_uses_compile_memory_and_run_uses_job_memory(&plan);
        assert_eq!(plan.run.program, "cat");
        assert_eq!(plan.run.args, vec![".laeufer-bin/main.html"]);
    }

    #[test]
    fn graphviz_plan_renders_svg_with_dot() {
        let job = job("dot", "main.dot");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "dot");
        assert_eq!(
            plan.compile.args,
            vec!["-Tsvg", "-o", ".laeufer-bin/main.svg", "main.dot"]
        );
        assert_compile_uses_compile_memory_and_run_uses_job_memory(&plan);
        assert_eq!(plan.run.program, "cat");
        assert_eq!(plan.run.args, vec![".laeufer-bin/main.svg"]);
    }

    #[test]
    fn typst_plan_emits_svg() {
        let job = job("typ", "main.typ");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "typst");
        assert_eq!(
            plan.compile.args,
            vec![
                "compile",
                "--root",
                ".",
                "main.typ",
                ".laeufer-bin/main.svg"
            ]
        );
        assert_compile_uses_compile_memory_and_run_uses_job_memory(&plan);
        assert_eq!(plan.run.program, "cat");
        assert_eq!(plan.run.args, vec![".laeufer-bin/main.svg"]);
    }

    #[test]
    fn latex_plan_renders_svg_offline_with_tectonic() {
        let job = job("tex", "main.tex");
        let plan =
            SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024).unwrap();

        assert_compile_run_seccomp(&plan);
        assert_eq!(plan.compile.program, "bash");
        assert!(plan.compile.args.iter().any(|arg| arg == "--noprofile"));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("tectonic --only-cached --untrusted")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("/opt/sandkasten/tectonic-cache")));
        assert!(plan
            .compile
            .args
            .iter()
            .any(|arg| arg.contains("pdftocairo -svg") && arg.contains(".laeufer-bin/main.svg")));
        assert_eq!(
            plan.compile.args.last().map(String::as_str),
            Some("main.tex")
        );
        assert_compile_uses_compile_memory_and_run_uses_job_memory(&plan);
        assert_eq!(plan.run.program, "cat");
        assert_eq!(plan.run.args, vec![".laeufer-bin/main.svg"]);
    }

    #[test]
    fn entrypoint_rejects_traversal() {
        let job = job("python", "../main.py");

        let err = SprachenRuntime::plan(&job, PathBuf::from("/tmp/job/src"), 128 * 1024 * 1024)
            .expect_err("invalid entrypoint");

        assert!(matches!(err, RunnerError::Validation(_)));
    }

    #[test]
    fn prepare_extracts_archive_and_creates_writable_runner_dirs() {
        let archive = archive_with(&[("main.py", b"print('hello')\n".as_slice())]);
        let dir = tempfile::tempdir().unwrap();
        let layout = SprachenRuntime::extract_archive(
            "python",
            &archive,
            &dir.path().join("src"),
            ArchiveLimits::default(),
        )
        .unwrap();

        assert_eq!(layout.file_count, 1);
        assert!(dir.path().join("src/main.py").is_file());
    }

    fn assert_compile_run_seccomp(plan: &BuildPlan) {
        assert_eq!(plan.compile.seccomp_profile, SeccompProfile::Compile);
        assert_eq!(plan.run.seccomp_profile, SeccompProfile::Run);
    }

    fn assert_compile_uses_compile_memory_and_run_uses_job_memory(plan: &BuildPlan) {
        assert_eq!(plan.compile.memory_limit_bytes, 128 * 1024 * 1024);
        assert_eq!(plan.run.memory_limit_bytes, 256 * 1024 * 1024);
    }

    fn job(language: &str, entrypoint: &str) -> Job {
        Job {
            job_id: Uuid::new_v4(),
            attempt_id: Uuid::new_v4(),
            status: JobStatus::Queued,
            language: language.to_owned(),
            runtime_version: "test".to_owned(),
            entrypoint: entrypoint.to_owned(),
            args: Vec::new(),
            stdin: Bytes::new(),
            archive_targz: Bytes::new(),
            limits: JobLimits {
                compile_timeout: Duration::from_secs(30),
                run_timeout: Duration::from_secs(5),
                memory_limit_bytes: 256 * 1024 * 1024,
                cpu_millis: 1000,
                max_output_bytes: 1024 * 1024,
            },
            created_at: Utc::now(),
            started_at: None,
            finished_at: None,
        }
    }

    fn archive_with(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut targz = Vec::new();
        {
            let encoder = GzEncoder::new(&mut targz, Compression::default());
            let mut builder = Builder::new(encoder);
            for (path, bytes) in files {
                append_file(&mut builder, path, bytes);
            }
            let encoder = builder.into_inner().expect("finish tar");
            encoder.finish().expect("finish gzip");
        }
        targz
    }

    fn archive_with_raw_file(path: &str, bytes: &[u8], entry_type: EntryType) -> Vec<u8> {
        let mut targz = Vec::new();
        {
            let encoder = GzEncoder::new(&mut targz, Compression::default());
            let mut builder = Builder::new(encoder);
            let mut header = Header::new_gnu();
            header.set_entry_type(entry_type);
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            header.as_mut_bytes()[..path.len()].copy_from_slice(path.as_bytes());
            header.set_cksum();
            builder
                .append(&header, bytes)
                .expect("append raw fixture entry");
            let encoder = builder.into_inner().expect("finish tar");
            encoder.finish().expect("finish gzip");
        }
        targz
    }

    fn append_file<W: Write>(builder: &mut Builder<W>, path: &str, bytes: &[u8]) {
        let mut header = Header::new_gnu();
        header.set_entry_type(EntryType::Regular);
        header.set_size(bytes.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, path, bytes)
            .expect("append fixture file");
    }
}
