use flate2::read::GzDecoder;
use laeufer_core::RunnerError;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};
use tar::Archive;
use thiserror::Error;

use crate::constants::{
    DEFAULT_MAX_ARCHIVE_BYTES, DEFAULT_MAX_ARCHIVE_FILES, RUNNER_BIN_DIR, RUNNER_CACHE_DIR,
    RUNNER_SHARED_DIR, RUNNER_TMP_DIR,
};
use crate::language::normalize_language;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ArchiveLimits {
    pub max_archive_bytes: u64,
    pub max_files: usize,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_archive_bytes: DEFAULT_MAX_ARCHIVE_BYTES,
            max_files: DEFAULT_MAX_ARCHIVE_FILES,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ArchiveLayout {
    pub file_count: usize,
    pub unpacked_bytes: u64,
}

#[derive(Debug, Error)]
pub enum ArchiveError {
    #[error("unsupported language {0:?}")]
    UnsupportedLanguage(String),
    #[error("archive must contain go.mod as a regular file at the project root")]
    MissingGoMod,
    #[error("archive must contain vendor/ at the project root")]
    MissingVendor,
    #[error("archive path {0:?} is unsafe")]
    UnsafePath(PathBuf),
    #[error("archive path {0:?} is reserved for runner output")]
    ReservedPath(PathBuf),
    #[error("archive entry {path:?} has unsupported tar type {entry_type}")]
    UnsupportedEntry { path: PathBuf, entry_type: u8 },
    #[error("archive has too many entries; limit is {limit}")]
    TooManyFiles { limit: usize },
    #[error("archive unpacks to too many bytes; limit is {limit}")]
    TooLarge { limit: u64 },
    #[error("archive read failed: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ArchiveRequirements {
    require_go_mod: bool,
    require_vendor: bool,
}

pub(crate) fn validate_archive(
    language: &str,
    archive_targz: &[u8],
    limits: ArchiveLimits,
) -> Result<ArchiveLayout, ArchiveError> {
    inspect_archive(archive_targz, limits, archive_requirements(language)?)
}

pub(crate) fn extract_archive(
    language: &str,
    archive_targz: &[u8],
    destination: &Path,
    limits: ArchiveLimits,
) -> Result<ArchiveLayout, ArchiveError> {
    let layout = validate_archive(language, archive_targz, limits)?;
    fs::create_dir_all(destination)?;

    let decoder = GzDecoder::new(Cursor::new(archive_targz));
    let mut archive = Archive::new(decoder);
    for entry in archive.entries()? {
        let mut entry = entry?;
        let normalized = checked_entry_path(&entry)?;
        if normalized.as_os_str().is_empty() {
            continue;
        }
        if !entry.unpack_in(destination)? {
            return Err(ArchiveError::UnsafePath(normalized));
        }
    }

    Ok(layout)
}

fn archive_requirements(language: &str) -> Result<ArchiveRequirements, ArchiveError> {
    let language = normalize_language(language)
        .ok_or_else(|| ArchiveError::UnsupportedLanguage(language.to_owned()))?;
    Ok(ArchiveRequirements {
        require_go_mod: language == "go",
        require_vendor: language == "go",
    })
}

fn inspect_archive(
    archive_targz: &[u8],
    limits: ArchiveLimits,
    requirements: ArchiveRequirements,
) -> Result<ArchiveLayout, ArchiveError> {
    if archive_targz.len() as u64 > limits.max_archive_bytes {
        return Err(ArchiveError::TooLarge {
            limit: limits.max_archive_bytes,
        });
    }

    let decoder = GzDecoder::new(Cursor::new(archive_targz));
    let mut archive = Archive::new(decoder);
    let mut has_go_mod = false;
    let mut has_vendor = false;
    let mut file_count = 0usize;
    let mut entry_count = 0usize;
    let mut unpacked_bytes = 0u64;

    for entry in archive.entries()? {
        let mut entry = entry?;
        let normalized = checked_entry_path(&entry)?;
        let entry_type = entry.header().entry_type();

        // Every tar entry, including directories and other metadata entries
        // rejected above, counts against the entry budget so an archive with a
        // flood of directory entries cannot exhaust CPU or inodes while being
        // validated or unpacked.
        entry_count = entry_count.saturating_add(1);
        if entry_count > limits.max_files {
            return Err(ArchiveError::TooManyFiles {
                limit: limits.max_files,
            });
        }

        // Validate the declared decompressed size of every entry. Directory
        // entries normally declare zero bytes, but a malicious header may claim
        // otherwise, so account for all of them in the byte budget. Use the
        // effective entry size rather than the raw ustar header field because a
        // PAX `size=` extension overrides it and is what `unpack_in` honors.
        unpacked_bytes = unpacked_bytes.saturating_add(entry.size());
        if unpacked_bytes > limits.max_archive_bytes {
            return Err(ArchiveError::TooLarge {
                limit: limits.max_archive_bytes,
            });
        }

        if normalized.as_os_str().is_empty() {
            continue;
        }

        if entry_type.is_file() {
            file_count += 1;
            if normalized == Path::new("go.mod") {
                has_go_mod = true;
            }
        }

        if (entry_type.is_dir() && normalized == Path::new("vendor"))
            || (normalized.starts_with(Path::new("vendor")) && normalized != Path::new("vendor"))
        {
            has_vendor = true;
        }

        let mut sink = [0u8; 8192];
        while entry.read(&mut sink)? != 0 {}
    }

    if requirements.require_go_mod && !has_go_mod {
        return Err(ArchiveError::MissingGoMod);
    }
    if requirements.require_vendor && !has_vendor {
        return Err(ArchiveError::MissingVendor);
    }

    Ok(ArchiveLayout {
        file_count,
        unpacked_bytes,
    })
}

fn checked_entry_path<R: Read>(entry: &tar::Entry<'_, R>) -> Result<PathBuf, ArchiveError> {
    let entry_type = entry.header().entry_type();
    let raw_path = entry.path()?.into_owned();
    let normalized = normalize_archive_path(&raw_path)?;

    if is_reserved_runner_path(&normalized) {
        return Err(ArchiveError::ReservedPath(normalized));
    }

    if entry_type.is_file() || entry_type.is_dir() {
        Ok(normalized)
    } else {
        Err(ArchiveError::UnsupportedEntry {
            path: normalized,
            entry_type: entry_type.as_byte(),
        })
    }
}

pub(crate) fn checked_entrypoint(entrypoint: &str, language: &str) -> Result<PathBuf, RunnerError> {
    let trimmed = entrypoint.trim();
    if trimmed.is_empty() {
        return Err(RunnerError::Validation("entrypoint is required".to_owned()));
    }
    if language == "go" && trimmed == "." {
        return Ok(PathBuf::from("."));
    }
    let normalized = normalize_archive_path(Path::new(trimmed))
        .map_err(|error| RunnerError::Validation(error.to_string()))?;
    if normalized.as_os_str().is_empty() || is_reserved_runner_path(&normalized) {
        return Err(RunnerError::Validation(format!(
            "entrypoint {:?} is reserved or empty",
            entrypoint
        )));
    }
    Ok(normalized)
}

fn normalize_archive_path(path: &Path) -> Result<PathBuf, ArchiveError> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::Prefix(_) | Component::RootDir | Component::ParentDir => {
                return Err(ArchiveError::UnsafePath(path.to_path_buf()));
            }
        }
    }
    Ok(normalized)
}

fn is_reserved_runner_path(path: &Path) -> bool {
    path.starts_with(Path::new(RUNNER_BIN_DIR))
        || path.starts_with(Path::new(RUNNER_CACHE_DIR))
        || path.starts_with(Path::new(RUNNER_SHARED_DIR))
        || path.starts_with(Path::new(RUNNER_TMP_DIR))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use tar::{Builder, EntryType, Header};

    #[test]
    fn rejects_directory_flood_over_entry_limit() {
        let archive = archive_with_directories(8);
        let limits = ArchiveLimits {
            max_archive_bytes: 1024 * 1024,
            max_files: 4,
        };

        let err = validate_archive("python", &archive, limits).expect_err("directory flood");

        assert!(matches!(err, ArchiveError::TooManyFiles { limit: 4 }));

        let dir = tempfile::tempdir().expect("tempdir");
        let destination = dir.path().join("src");
        let err = extract_archive("python", &archive, &destination, limits)
            .expect_err("directory flood extraction");
        assert!(matches!(err, ArchiveError::TooManyFiles { limit: 4 }));
        assert!(!destination.exists());
    }

    #[test]
    fn rejects_pax_size_override_over_byte_limit() {
        let mut targz = Vec::new();
        {
            let encoder = GzEncoder::new(&mut targz, Compression::default());
            let mut builder = Builder::new(encoder);
            builder
                .append_pax_extensions([("size", b"1073741824".as_slice())])
                .expect("append pax size extension");
            let mut header = Header::new_ustar();
            header.set_entry_type(EntryType::Regular);
            header.set_size(0);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(&mut header, "big.bin", std::io::empty())
                .expect("append pax override entry");
            let encoder = builder.into_inner().expect("finish tar");
            encoder.finish().expect("finish gzip");
        }
        let limits = ArchiveLimits {
            max_archive_bytes: 1024,
            max_files: 16,
        };
        assert!(targz.len() as u64 <= limits.max_archive_bytes);

        let err = validate_archive("python", &targz, limits).expect_err("pax size override");

        assert!(matches!(err, ArchiveError::TooLarge { limit: 1024 }));
    }

    #[test]
    fn rejects_directory_entry_with_oversized_declared_size() {
        let directory_data = [b'x'; 4096];
        let archive =
            archive_with_entries(&[("large/", EntryType::Directory, directory_data.as_slice())]);
        let limits = ArchiveLimits {
            max_archive_bytes: 1024,
            max_files: 16,
        };
        assert!(archive.len() as u64 <= limits.max_archive_bytes);

        let err = validate_archive("python", &archive, limits).expect_err("oversized dir");

        assert!(matches!(err, ArchiveError::TooLarge { limit: 1024 }));
    }

    #[test]
    fn accepts_archive_with_directories_within_entry_limit() {
        let archive = archive_with_entries(&[
            ("src/", EntryType::Directory, b"".as_slice()),
            (
                "src/main.rs",
                EntryType::Regular,
                b"fn main() { println!(\"hello\"); }\n".as_slice(),
            ),
            ("src/nested/", EntryType::Directory, b"".as_slice()),
            (
                "src/nested/mod.rs",
                EntryType::Regular,
                b"pub fn helper() -> i32 { 42 }\n".as_slice(),
            ),
        ]);
        let limits = ArchiveLimits {
            max_archive_bytes: ArchiveLimits::default().max_archive_bytes,
            max_files: 4,
        };

        let layout = validate_archive("rust", &archive, limits).expect("valid archive");

        assert_eq!(layout.file_count, 2);
        assert!(layout.unpacked_bytes > 0);

        let dir = tempfile::tempdir().expect("tempdir");
        let destination = dir.path().join("src");
        let extracted =
            extract_archive("rust", &archive, &destination, limits).expect("extract valid archive");
        assert_eq!(extracted, layout);
        assert!(destination.join("src/main.rs").is_file());
        assert!(destination.join("src/nested/mod.rs").is_file());
    }

    #[test]
    fn rejects_unsupported_entry_types() {
        let cases = [
            ("link", EntryType::Symlink, Some("../outside")),
            ("hardlink", EntryType::Link, Some("main.py")),
            ("device", EntryType::Char, None),
            ("unknown", EntryType::new(b'X'), None),
        ];

        for (entry_path, entry_type, link_name) in cases {
            let archive = archive_with_special(
                entry_path,
                entry_type,
                link_name,
                &[("main.py", b"print('hello')\n".as_slice())],
            );

            let err = validate_archive("python", &archive, ArchiveLimits::default())
                .expect_err("unsupported entry type");

            match err {
                ArchiveError::UnsupportedEntry {
                    path,
                    entry_type: rejected_type,
                } => {
                    assert_eq!(path, PathBuf::from(entry_path));
                    assert_eq!(rejected_type, entry_type.as_byte());
                }
                other => panic!("unexpected error: {other:?}"),
            }
        }
    }

    fn archive_with_directories(count: usize) -> Vec<u8> {
        let mut targz = Vec::new();
        {
            let encoder = GzEncoder::new(&mut targz, Compression::default());
            let mut builder = Builder::new(encoder);
            for index in 0..count {
                let mut header = Header::new_gnu();
                header.set_entry_type(EntryType::Directory);
                header.set_size(0);
                header.set_mode(0o755);
                header.set_cksum();
                builder
                    .append_data(&mut header, format!("dir-{index}/"), std::io::empty())
                    .expect("append fixture directory");
            }
            let encoder = builder.into_inner().expect("finish tar");
            encoder.finish().expect("finish gzip");
        }
        targz
    }

    fn archive_with_entries(entries: &[(&str, EntryType, &[u8])]) -> Vec<u8> {
        let mut targz = Vec::new();
        {
            let encoder = GzEncoder::new(&mut targz, Compression::default());
            let mut builder = Builder::new(encoder);
            for (path, entry_type, bytes) in entries {
                let mut header = Header::new_gnu();
                header.set_entry_type(*entry_type);
                header.set_size(bytes.len() as u64);
                header.set_mode(if entry_type.is_dir() { 0o755 } else { 0o644 });
                header.set_cksum();
                builder
                    .append_data(&mut header, *path, *bytes)
                    .expect("append fixture entry");
            }
            let encoder = builder.into_inner().expect("finish tar");
            encoder.finish().expect("finish gzip");
        }
        targz
    }

    fn archive_with_special(
        path: &str,
        entry_type: EntryType,
        link_name: Option<&str>,
        regular_files: &[(&str, &[u8])],
    ) -> Vec<u8> {
        let mut targz = Vec::new();
        {
            let encoder = GzEncoder::new(&mut targz, Compression::default());
            let mut builder = Builder::new(encoder);
            for (file_path, bytes) in regular_files {
                let mut header = Header::new_gnu();
                header.set_entry_type(EntryType::Regular);
                header.set_size(bytes.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                builder
                    .append_data(&mut header, *file_path, *bytes)
                    .expect("append fixture file");
            }
            let mut header = Header::new_gnu();
            header.set_entry_type(entry_type);
            header.set_size(0);
            header.set_mode(0o777);
            if let Some(link_name) = link_name {
                header.set_link_name(link_name).expect("set link name");
            }
            header.set_cksum();
            builder
                .append_data(&mut header, path, std::io::empty())
                .expect("append fixture special entry");
            let encoder = builder.into_inner().expect("finish tar");
            encoder.finish().expect("finish gzip");
        }
        targz
    }
}
