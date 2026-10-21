//! Migration runner wiring. Embeds all `.sql` files in `migrations/` at
//! compile time via `refinery::embed_migrations!`.
//!
//! Pattern from refinery docs:
//!
//! ```ignore
//! mod embedded {
//!     use refinery::embed_migrations;
//!     embed_migrations!("./tests/sql_migrations");
//! }
//! // ... embedded::migrations::runner().run(&mut conn)
//! ```

pub(crate) mod embedded {
    use refinery::embed_migrations;
    embed_migrations!("migrations");
}

/// Run all pending migrations synchronously against `conn`.
///
/// The migrations are handed to refinery in a canonical (line-ending
/// independent) form and the checksums of already-applied migrations are
/// re-registered first, so an existing database opens no matter how the
/// repository was checked out. See [`crate::migration_checksum`] for details.
pub fn run(conn: &mut rusqlite::Connection) -> Result<refinery::Report, refinery::Error> {
    let migrations = crate::migration_checksum::migrations();
    crate::migration_checksum::reconcile_checksums(conn, &migrations);
    refinery::Runner::new(&migrations).run(conn)
}
