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

mod embedded {
    use refinery::embed_migrations;
    embed_migrations!("migrations");
}

/// Run all pending migrations synchronously against `conn`.
pub fn run(conn: &mut rusqlite::Connection) -> Result<refinery::Report, refinery::Error> {
    embedded::migrations::runner().run(conn)
}
