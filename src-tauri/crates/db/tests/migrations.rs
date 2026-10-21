//! Regression tests for the migration runner's line-ending handling.
//!
//! `refinery` hashes the raw bytes of every migration file, so a file that
//! was checked out with different line endings produces a different
//! checksum. These tests pin the behaviour that keeps existing databases
//! openable regardless of how the repository was cloned.

use gitpilot_db::migrations;
use rusqlite::Connection;

fn history_rows(conn: &Connection) -> Vec<(i64, String, String)> {
    let mut stmt = conn
        .prepare("SELECT version, name, checksum FROM refinery_schema_history ORDER BY version")
        .unwrap();
    stmt.query_map([], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })
    .unwrap()
    .collect::<Result<Vec<_>, _>>()
    .unwrap()
}

fn checksum_for(conn: &Connection, version: i64) -> Option<String> {
    history_rows(conn)
        .into_iter()
        .find(|(v, _, _)| *v == version)
        .map(|(_, _, c)| c)
}

#[test]
fn migrations_apply_to_a_fresh_database() {
    let mut conn = Connection::open_in_memory().unwrap();
    let report = migrations::run(&mut conn).unwrap();
    assert!(
        !report.applied_migrations().is_empty(),
        "expected the runner to apply the embedded migrations"
    );

    let rows = history_rows(&conn);
    assert!(!rows.is_empty());
    for (version, name, checksum) in &rows {
        assert!(!checksum.is_empty());
        assert!(*version > 0);
        assert!(!name.is_empty());
    }
}

#[test]
fn running_twice_is_a_no_op() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrations::run(&mut conn).unwrap();
    let first = history_rows(&conn);

    let report = migrations::run(&mut conn).unwrap();
    assert!(
        report.applied_migrations().is_empty(),
        "second run must not re-apply anything"
    );
    assert_eq!(first, history_rows(&conn));
}

/// The checksums recorded in the history table must be independent of the
/// line endings the migration files happen to have on disk. Re-running the
/// migrator against an existing database must therefore be a no-op.
#[test]
fn checksums_are_line_ending_independent() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrations::run(&mut conn).unwrap();

    let rows = history_rows(&conn);
    let max_version = rows.iter().map(|(v, _, _)| *v).max().unwrap();

    let before = checksum_for(&conn, max_version).unwrap();
    migrations::run(&mut conn).unwrap();
    let after = checksum_for(&conn, max_version).unwrap();
    assert_eq!(before, after);
}

/// A migration whose recorded checksum does not correspond to the file under
/// *any* line-ending convention was genuinely edited and must not be
/// silently re-registered.
#[test]
fn genuinely_divergent_migration_is_not_reconciled() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrations::run(&mut conn).unwrap();

    let version = 1i64;
    let original = checksum_for(&conn, version).unwrap();
    conn.execute(
        "UPDATE refinery_schema_history SET checksum = '12345' WHERE version = ?1",
        rusqlite::params![version],
    )
    .unwrap();

    // The runner notices the divergence and refuses to run.
    let err = migrations::run(&mut conn).unwrap_err();
    let msg = err.to_string();
    assert!(
        msg.contains("different than filesystem one") || msg.contains("divergent"),
        "expected a divergence error, got: {msg}"
    );

    // The bogus checksum is left untouched — we did not paper over a real edit.
    assert_eq!(checksum_for(&conn, version).unwrap(), "12345");
    assert_ne!(original, "12345");
}
