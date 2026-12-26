use crate::error::SftpError;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Apply local .gitignore rules equally to local and remote comparison paths.
pub(crate) struct GitignoreFilter {
    base: PathBuf,
    root: PathBuf,
    enabled: bool,
    rules: Mutex<HashMap<PathBuf, Gitignore>>,
}

impl GitignoreFilter {
    pub(crate) fn new(base: &Path, enabled: bool) -> Result<Self, SftpError> {
        let base = if base.is_absolute() {
            base.to_path_buf()
        } else {
            std::env::current_dir()?.join(base)
        };
        let root = base
            .ancestors()
            .find(|dir| dir.join(".git").exists())
            .or_else(|| base.ancestors().last())
            .unwrap_or(&base)
            .to_path_buf();
        Ok(Self {
            base,
            root,
            enabled,
            rules: Mutex::new(HashMap::new()),
        })
    }

    pub(crate) fn is_ignored(&self, relative: &str, is_dir: bool) -> bool {
        if !self.enabled {
            return false;
        }
        let target = self.base.join(relative);
        let Ok(relative_to_root) = target.strip_prefix(&self.root) else {
            return false;
        };
        let mut cache = self.rules.lock().expect("gitignore cache poisoned");
        let mut directory = self.root.clone();
        let mut ancestors = Vec::new();
        for component in relative_to_root.components() {
            cache.entry(directory.clone()).or_insert_with(|| {
                let mut builder = GitignoreBuilder::new(&directory);
                let file = directory.join(".gitignore");
                if file.is_file() {
                    if let Some(error) = builder.add(file) {
                        tracing::warn!("Could not read all .gitignore rules: {error}");
                    }
                }
                builder.build().unwrap_or_else(|error| {
                    tracing::warn!("Could not build .gitignore rules: {error}");
                    Gitignore::empty()
                })
            });
            ancestors.push(directory.clone());
            directory.push(component);
            let prefix_is_dir = directory != target || is_dir;
            // A deeper .gitignore overrides an ancestor. Excluded directories
            // stop traversal, so rules inside them cannot re-include children.
            for ancestor in ancestors.iter().rev() {
                let matched = cache[ancestor].matched(&directory, prefix_is_dir);
                if matched.is_ignore() {
                    return true;
                }
                if matched.is_whitelist() {
                    break;
                }
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("gitpilot-sftp-ignore-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(path.join(".git")).unwrap();
            Self(path)
        }

        fn write(&self, relative: &str, content: &str) {
            let path = self.0.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let root = self.0.canonicalize().unwrap();
            let temp = std::env::temp_dir().canonicalize().unwrap();
            assert!(root.starts_with(&temp) && root != temp);
            assert!(root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("gitpilot-sftp-ignore-"));
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn excludes_existing_and_remote_only_files_equally() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "config.database.php\n*.log\n");
        fixture.write("config.database.php", "downloaded");
        let filter = GitignoreFilter::new(&fixture.0, true).unwrap();
        assert!(filter.is_ignored("config.database.php", false));
        assert!(filter.is_ignored("nested/remote-only.log", false));
        assert!(!filter.is_ignored("index.php", false));
    }

    #[test]
    fn disabling_gitignore_includes_files_and_folders() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "config.database.php\ncache/\n");
        let filter = GitignoreFilter::new(&fixture.0, false).unwrap();
        assert!(!filter.is_ignored("config.database.php", false));
        assert!(!filter.is_ignored("cache", true));
        assert!(!filter.is_ignored("cache/remote-only.txt", false));
    }

    #[test]
    fn honors_anchored_rules_and_negation() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "/root-only.txt\n*.log\n!keep.log\n");
        let filter = GitignoreFilter::new(&fixture.0, true).unwrap();
        assert!(filter.is_ignored("root-only.txt", false));
        assert!(!filter.is_ignored("nested/root-only.txt", false));
        assert!(filter.is_ignored("nested/error.log", false));
        assert!(!filter.is_ignored("nested/keep.log", false));
    }

    #[test]
    fn nested_rules_override_parent_rules_only_inside_their_directory() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "*.txt\n");
        fixture.write("nested/.gitignore", "!keep.txt\n/secret.php\n");
        let filter = GitignoreFilter::new(&fixture.0, true).unwrap();
        assert!(!filter.is_ignored("nested/keep.txt", false));
        assert!(filter.is_ignored("keep.txt", false));
        assert!(filter.is_ignored("nested/secret.php", false));
        assert!(!filter.is_ignored("secret.php", false));
    }

    #[test]
    fn cannot_reinclude_files_inside_an_excluded_directory() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "cache/\n!cache/keep.txt\n");
        fixture.write("cache/.gitignore", "!keep.txt\n");
        let filter = GitignoreFilter::new(&fixture.0, true).unwrap();
        assert!(filter.is_ignored("cache", true));
        assert!(filter.is_ignored("cache/keep.txt", false));
        assert!(!filter.is_ignored("cache", false));
    }

    #[test]
    fn includes_reincluded_directory_with_specific_file_exception() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "cache/*\n!cache/keep.txt\n");
        let filter = GitignoreFilter::new(&fixture.0, true).unwrap();
        assert!(!filter.is_ignored("cache", true));
        assert!(!filter.is_ignored("cache/keep.txt", false));
        assert!(filter.is_ignored("cache/other.txt", false));
    }

    #[test]
    fn mapped_subdirectory_uses_repository_ancestor_rules() {
        let fixture = Fixture::new();
        fixture.write(".gitignore", "/site/config.database.php\n");
        fixture.write("site/.gitignore", "*.log\n");
        let filter = GitignoreFilter::new(&fixture.0.join("site"), true).unwrap();
        assert!(filter.is_ignored("config.database.php", false));
        assert!(filter.is_ignored("remote.log", false));
        assert!(!filter.is_ignored("index.php", false));
    }
}
