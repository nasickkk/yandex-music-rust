use playback_core::{Source, Wave};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Replacement {
    pub original_track_id: String,
    pub source_kind: String,
    pub source_id: String,
}

impl Replacement {
    pub fn source(&self) -> Result<Source, String> {
        if self.original_track_id.trim().is_empty() {
            return Err("Укажите ID оригинального трека".into());
        }
        match self.source_kind.as_str() {
            "youtube" if self.source_id.len() == 11 &&
                self.source_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') =>
                Ok(Source::YouTube { video_id: self.source_id.clone() }),
            "local" if Path::new(&self.source_id).is_absolute() =>
                Ok(Source::Local { path: self.source_id.clone() }),
            _ => Err("Некорректный источник или идентификатор".into()),
        }
    }
}

pub struct Store(pub(crate) Connection);

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::init(Connection::open(path).map_err(err)?)
    }

    pub(crate) fn init(db: Connection) -> Result<Self, String> {
        db.busy_timeout(std::time::Duration::from_secs(3)).map_err(err)?;
        db.execute_batch("PRAGMA foreign_keys = ON;").map_err(err)?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(err)?;
        match version {
            0 => db.execute_batch("BEGIN; CREATE TABLE IF NOT EXISTS replacement (
                original_track_id TEXT PRIMARY KEY NOT NULL,
                source_kind TEXT NOT NULL CHECK(source_kind IN ('youtube','local')),
                source_id TEXT NOT NULL
            ); PRAGMA user_version = 1; COMMIT;").map_err(err)?,
            1 | 2 | 3 | 4 | 5 | 6 => {},
            _ => return Err("База данных создана более новой версией приложения".into()),
        }
        if version < 2 {
            db.execute_batch("BEGIN;
                CREATE TABLE library_track (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source_kind TEXT NOT NULL CHECK(source_kind IN ('local','yandex')),
                    source_id TEXT NOT NULL, title TEXT NOT NULL, artists TEXT NOT NULL DEFAULT '',
                    favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
                    UNIQUE(source_kind, source_id)
                );
                CREATE TABLE library_playlist (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL);
                CREATE TABLE library_playlist_track (
                    playlist_id INTEGER NOT NULL REFERENCES library_playlist(id) ON DELETE CASCADE,
                    track_id INTEGER NOT NULL REFERENCES library_track(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    PRIMARY KEY(playlist_id, track_id), UNIQUE(playlist_id, position)
                );
                PRAGMA user_version = 2; COMMIT;").map_err(err)?;
        }
        if version < 3 {
            db.execute_batch("BEGIN;
                CREATE TABLE playback_queue (
                    position INTEGER PRIMARY KEY CHECK(position >= 0),
                    track_id INTEGER NOT NULL UNIQUE REFERENCES library_track(id) ON DELETE CASCADE
                );
                CREATE TABLE queue_settings (
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                    selected_id INTEGER REFERENCES library_track(id) ON DELETE SET NULL,
                    repeat_mode TEXT NOT NULL CHECK(repeat_mode IN ('off','all','one'))
                );
                INSERT INTO queue_settings VALUES(1,NULL,'off');
                PRAGMA user_version=3; COMMIT;").map_err(err)?;
        }
        if version < 4 {
            db.execute_batch("BEGIN;
                CREATE TABLE sound_settings (
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
                    band0 INTEGER NOT NULL CHECK(band0 BETWEEN -12 AND 12),
                    band1 INTEGER NOT NULL CHECK(band1 BETWEEN -12 AND 12),
                    band2 INTEGER NOT NULL CHECK(band2 BETWEEN -12 AND 12),
                    band3 INTEGER NOT NULL CHECK(band3 BETWEEN -12 AND 12),
                    band4 INTEGER NOT NULL CHECK(band4 BETWEEN -12 AND 12)
                );
                INSERT INTO sound_settings VALUES(1,0,0,0,0,0,0);
                PRAGMA user_version=4; COMMIT;").map_err(err)?;
        }
        if version < 5 {
            db.execute_batch("BEGIN; ALTER TABLE sound_settings ADD COLUMN volume REAL NOT NULL DEFAULT 1.0 CHECK(volume BETWEEN 0.0 AND 1.0); PRAGMA user_version=5; COMMIT;").map_err(err)?;
        }
        if version < 6 {
            db.execute_batch("BEGIN;
                CREATE TABLE appearance (
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                    background BLOB,
                    blur INTEGER NOT NULL CHECK(blur BETWEEN 0 AND 40),
                    dim INTEGER NOT NULL CHECK(dim BETWEEN 0 AND 85),
                    glass INTEGER NOT NULL CHECK(glass BETWEEN 35 AND 95),
                    accent TEXT NOT NULL
                );
                INSERT INTO appearance VALUES(1,NULL,12,48,70,'#c0c5ff');
                PRAGMA user_version=6; COMMIT;").map_err(err)?;
        }
        Ok(Self(db))
    }

    pub fn save(&self, entry: &Replacement) -> Result<(), String> {
        entry.source()?;
        self.0.execute("INSERT INTO replacement (original_track_id, source_kind, source_id)
            VALUES (?1, ?2, ?3) ON CONFLICT(original_track_id) DO UPDATE SET
            source_kind = excluded.source_kind, source_id = excluded.source_id",
            params![entry.original_track_id, entry.source_kind, entry.source_id]).map_err(err)?;
        Ok(())
    }

    pub fn get(&self, id: &str) -> Result<Option<Replacement>, String> {
        self.0.query_row("SELECT original_track_id, source_kind, source_id
            FROM replacement WHERE original_track_id = ?1", [id], |r| Ok(Replacement {
            original_track_id: r.get(0)?, source_kind: r.get(1)?, source_id: r.get(2)?,
        })).optional().map_err(err)
    }

    pub fn list(&self) -> Result<Vec<Replacement>, String> {
        let mut stmt = self.0.prepare("SELECT original_track_id, source_kind, source_id
            FROM replacement ORDER BY original_track_id").map_err(err)?;
        let rows = stmt.query_map([], |r| Ok(Replacement {
            original_track_id: r.get(0)?, source_kind: r.get(1)?, source_id: r.get(2)?,
        })).map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        self.0.execute("DELETE FROM replacement WHERE original_track_id = ?1", [id]).map_err(err)?;
        Ok(())
    }

    // Adapter for a newly created recommendation session. Playback availability is
    // determined by the actual source adapter, not by the presence of a mapping.
    #[allow(dead_code)]
    pub fn load_into(&self, wave: &mut Wave) -> Result<(), String> {
        for entry in self.list()? {
            let source = entry.source()?;
            wave.bind(entry.original_track_id, source);
        }
        Ok(())
    }
}

fn err(e: rusqlite::Error) -> String { e.to_string() }

#[cfg(test)]
mod tests {
    use super::*;
    use playback_core::Recommendation;
    fn entry() -> Replacement {
        Replacement { original_track_id: "42".into(), source_kind: "youtube".into(), source_id: "abcdefghijk".into() }
    }
    #[test]
    fn mapping_crud_and_wave_adapter() {
        let store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        let mut e = entry();
        store.save(&e).unwrap();
        assert_eq!(store.list().unwrap(), vec![e.clone()]);
        assert_eq!(store.get("42").unwrap(), Some(e.clone()));
        assert!(store.get("missing").unwrap().is_none());
        e.source_id = "12345678901".into();
        store.save(&e).unwrap();
        assert_eq!(store.list().unwrap(), vec![e.clone()]);
        let mut wave = Wave::new("session".into());
        store.load_into(&mut wave).unwrap();
        wave.enqueue(Recommendation { session_id: "session".into(), batch_id: "batch".into(), track_id: "42".into() });
        assert_eq!(wave.start_next(|_| true).unwrap().source, e.source().unwrap());
        store.remove("42").unwrap();
        assert!(store.list().unwrap().is_empty());
    }
    #[test]
    fn replacement_survives_database_reopen() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "ympp-store-test-{}-{}", std::process::id(), nonce));
        std::fs::create_dir(&dir).unwrap();
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
        }
        let _cleanup = Cleanup(dir.clone());
        let path = dir.join("library.sqlite3");
        let expected = entry();
        {
            let store = Store::open(&path).unwrap();
            store.save(&expected).unwrap();
        }
        {
            let store = Store::open(&path).unwrap();
            assert_eq!(store.list().unwrap(), vec![expected.clone()]);
            let mut wave = Wave::new("new-session".into());
            store.load_into(&mut wave).unwrap();
            assert!(wave.enqueue(Recommendation {
                session_id: "new-session".into(),
                batch_id: "new-batch".into(),
                track_id: expected.original_track_id.clone(),
            }));
            assert_eq!(wave.start_next(|_| true).unwrap().source,
                expected.source().unwrap());
            store.remove(&expected.original_track_id).unwrap();
        }
        assert!(Store::open(&path).unwrap().list().unwrap().is_empty());
    }
    #[test]
    fn newer_database_version_is_rejected() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA user_version = 999;").unwrap();
        assert!(Store::init(db).is_err());
    }
    #[test]
    fn invalid_youtube_id_is_rejected() {
        let store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        let mut e = entry();
        e.source_id = "https://example.com".into();
        assert!(store.save(&e).is_err());
        assert!(store.list().unwrap().is_empty());
    }
}
