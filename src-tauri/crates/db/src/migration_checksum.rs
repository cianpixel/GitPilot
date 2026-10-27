//! Line-ending independent checksums for refinery migrations.
//!
//! `refinery` hashes the *raw bytes* of every migration file and stores the
//! result in `refinery_schema_history`. That makes the checksum a function
//! of how the file happens to be checked out rather than of its content:
//! with Git's `core.autocrlf=true` (the default on Windows) the worktree
//! copy of a committed `LF` file is written as `CRLF`, so the checksum of
//! an *untouched* migration silently changes between machines. Existing
//! databases then refuse to open with `DivergentVersion`, even though no
//! migration was ever edited.
//!
//! This module makes the checksum depend only on the migration's content:
//! every migration is hashed in a canonical form, and databases that were
//! created before the canonical form existed are re-registered on startup
//! as long as the difference is a line-ending difference only.

use refinery::Migration;
use rusqlite::Connection;

/// The table refinery stores its applied-migration bookkeeping in.
pub(crate) const HISTORY_TABLE: &str = "refinery_schema_history";

/// The canonical line ending used to checksum migration SQL.
///
/// `LF` is canonical because that is how the files are stored in Git, and
/// `.gitattributes` pins `*.sql text eol=lf` so a checkout cannot rewrite
/// them.
const CANONICAL_EOL: &str = "\n";

/// Rewrite `sql` so that every line ending is exactly [`CANONICAL_EOL`].
///
/// Idempotent: CRLF, LF and lone-CR inputs all converge on the same output.
/// A UTF-8 BOM, if present, is preserved — it is part of the bytes that were
/// hashed when the migration was first applied.
pub(crate) fn canonicalize(sql: &str) -> String {
    sql.replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\n', CANONICAL_EOL)
}

/// The line-ending variants a migration file can have on disk.
///
/// Used to decide whether an already-applied migration differs from the
/// filesystem copy only by line endings.
fn eol_variants(sql: &str) -> Vec<String> {
    let lf = canonicalize(sql);
    let crlf = lf.replace('\n', "\r\n");
    let mut variants = vec![lf];
    if crlf != variants[0] {
        variants.push(crlf);
    }
    variants
}

/// The migration name refinery derives from a version and a name.
fn migration_name(version: u32, name: &str) -> String {
    format!("V{version}__{name}")
}

/// Build the migrations to hand to refinery, with canonicalized SQL.
pub(crate) fn migrations() -> Vec<Migration> {
    crate::migrations::embedded::migrations::runner()
        .get_migrations()
        .iter()
        .map(|m| {
            let sql = canonicalize(m.sql().unwrap_or_default());
            Migration::unapplied(&migration_name(m.version(), m.name()), &sql)
                .expect("embedded migration name is always valid")
        })
        .collect()
}

/// Re-register the checksums of already-applied migrations.
///
/// A migration that was applied before the checksum became line-ending
/// independent carries whatever checksum the file had on disk at the time
/// (CRLF on some checkouts, LF on others). Those checksums are recorded in
/// `refinery_schema_history` and refinery compares them against the
/// filesystem copy, so a database created on a machine with a different
/// line-ending configuration fails to open even though no migration was
/// ever edited.
///
/// For every applied migration we check whether the recorded checksum still
/// corresponds to the current file under *any* line-ending convention. If it
/// does, the content is unchanged and we simply rewrite the stored checksum
/// to the canonical one. If it does not, the migration really was modified
/// after being applied and we leave it alone — refinery then reports
/// `DivergentVersion` as before.
pub(crate) fn reconcile_checksums(conn: &mut Connection, migrations: &[Migration]) {
    let Ok(mut stmt) = conn.prepare(&format!(
        "SELECT version, checksum FROM {HISTORY_TABLE} ORDER BY version"
    )) else {
        // No history table yet: the database is brand new.
        return;
    };

    let rows: Vec<(i64, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("history table is readable")
        .collect::<Result<Vec<_>, _>>()
        .expect("history table is readable");
    drop(stmt);

    for (version, stored) in rows {
        let Some(migration) = migrations.iter().find(|m| m.version() as i64 == version) else {
            // Applied migration is not on disk; refinery will report it.
            continue;
        };

        let canonical = migration.checksum().to_string();
        if stored == canonical {
            continue;
        }

        let sql = migration.sql().unwrap_or_default();
        let name = migration_name(migration.version(), migration.name());
        let matches_known_variant = eol_variants(sql).iter().any(|variant| {
            Migration::unapplied(&name, variant)
                .map(|m| m.checksum().to_string() == stored)
                .unwrap_or(false)
        });

        if !matches_known_variant {
            // Genuine divergence — let refinery surface it.
            continue;
        }

        if let Err(err) = conn.execute(
            &format!("UPDATE {HISTORY_TABLE} SET checksum = ?1 WHERE version = ?2"),
            rusqlite::params![canonical, version],
        ) {
            tracing::warn!(
                target: "db",
                version,
                error = %err,
                "could not re-register migration checksum"
            );
        } else {
            tracing::info!(
                target: "db",
                version,
                "re-registered migration checksum (line-ending normalisation)"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{canonicalize, eol_variants};

    #[test]
    fn canonicalize_is_idempotent() {
        for input in ["a\nb\n", "a\r\nb\r\n", "a\nb\r\nc\n", "a\rb\r", ""] {
            let once = canonicalize(input);
            assert_eq!(once, canonicalize(&once));
        }
    }

    #[test]
    fn canonicalize_normalizes_all_line_endings() {
        assert_eq!(canonicalize("a\nb\n"), "a\nb\n");
        assert_eq!(canonicalize("a\r\nb\r\n"), "a\nb\n");
        assert_eq!(canonicalize("a\rb\r"), "a\nb\n");
    }

    #[test]
    fn canonicalize_preserves_bom() {
        let bom = "\u{feff}-- comment\n";
        assert!(canonicalize(bom).starts_with('\u{feff}'));
    }

    #[test]
    fn eol_variants_covers_both_conventions() {
        let variants = eol_variants("a\nb\n");
        assert!(variants.contains(&"a\nb\n".to_string()));
        assert!(variants.contains(&"a\r\nb\r\n".to_string()));
    }
}
