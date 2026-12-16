use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::constants::{
    GO_BUILD_CACHE_DIR, GO_BUILD_CACHE_ENV, RUNNER_BIN_DIR, RUNNER_CACHE_DIR, RUNNER_SHARED_DIR,
    RUNNER_TMP_DIR,
};

const DEFAULT_CHILD_UID: u32 = 65_534;
const DEFAULT_CHILD_GID: u32 = 65_534;
const WORKSPACE_DIR_MODE: u32 = 0o755;
const BIN_DIR_MODE: u32 = 0o755;
const PRIVATE_DIR_MODE: u32 = 0o700;

pub(crate) fn prepare_runner_dirs(job_dir: &Path) -> io::Result<()> {
    fs::create_dir_all(job_dir)?;
    prepare_child_dir(job_dir, WORKSPACE_DIR_MODE)?;
    prepare_child_dir(&job_dir.join(RUNNER_BIN_DIR), BIN_DIR_MODE)?;
    prepare_child_dir(&job_dir.join(RUNNER_TMP_DIR), PRIVATE_DIR_MODE)?;
    Ok(())
}

pub(crate) fn prepare_go_compile_cache_dir(cache_dir: &Path) -> io::Result<()> {
    fs::create_dir_all(cache_dir)?;
    prepare_child_dir(cache_dir, PRIVATE_DIR_MODE)
}

pub(crate) fn go_compile_cache_dir(job_dir: &Path) -> PathBuf {
    if let Some(path) = non_empty_env_path(GO_BUILD_CACHE_ENV) {
        return path;
    }
    if non_empty_env_path("LAEUFER_ROOTFS").is_some() {
        return job_dir.join(RUNNER_CACHE_DIR);
    }
    runner_work_dir(job_dir)
        .join(RUNNER_SHARED_DIR)
        .join(GO_BUILD_CACHE_DIR)
}

fn runner_work_dir(job_dir: &Path) -> PathBuf {
    job_dir
        .parent()
        .and_then(Path::parent)
        .unwrap_or(job_dir)
        .to_path_buf()
}

fn non_empty_env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn child_uid_gid() -> (u32, u32) {
    (
        env_u32("LAEUFER_CHILD_UID", DEFAULT_CHILD_UID),
        env_u32("LAEUFER_CHILD_GID", DEFAULT_CHILD_GID),
    )
}

fn env_u32(name: &str, fallback: u32) -> u32 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(fallback)
}

#[cfg(unix)]
fn prepare_child_dir(path: &Path, mode: u32) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::create_dir_all(path)?;
    let (uid, gid) = child_uid_gid();
    chown_for_child(path, uid, gid)?;
    let mut permissions = fs::metadata(path)?.permissions();
    permissions.set_mode(mode);
    fs::set_permissions(path, permissions)
}

#[cfg(unix)]
fn chown_for_child(path: &Path, uid: u32, gid: u32) -> io::Result<()> {
    match std::os::unix::fs::chown(path, Some(uid), Some(gid)) {
        Ok(()) => Ok(()),
        // Unprivileged local test/development runs cannot transfer ownership
        // to the child uid. Keep the current owner and still apply the strict
        // non-shared mode below; a privileged runner must never ignore failure.
        Err(error)
            if error.kind() == io::ErrorKind::PermissionDenied
                && unsafe { libc::geteuid() } != 0 =>
        {
            Ok(())
        }
        Err(error) => Err(error),
    }
}

#[cfg(not(unix))]
fn prepare_child_dir(path: &Path, _mode: u32) -> io::Result<()> {
    fs::create_dir_all(path)
}
