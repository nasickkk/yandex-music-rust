use crate::store::Store;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};
use tauri::State;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTrack {
    pub(crate) id: i64, pub(crate) source_kind: String, pub(crate) source_id: String,
    pub(crate) title: String, pub(crate) artists: String, pub(crate) favorite: bool,
}
#[derive(Serialize)]
pub struct Playlist {
    id: i64, title: String, count: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTrack {
    pub(crate) source_kind: String, pub(crate) source_id: String, pub(crate) title: String, pub(crate) artists: String,
}
fn err(e: rusqlite::Error) -> String { e.to_string() }
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_digit() || b == b':')
}
fn clean(value: &str, max: usize) -> String { value.trim().chars().take(max).collect() }

impl NewTrack {
    pub(crate) fn normalize(mut self) -> Result<Self,String> {
        match self.source_kind.as_str() {
            "local" => {
                let p=Path::new(&self.source_id);
                if !p.is_absolute() || !p.is_file() ||
                    !p.extension().and_then(|s|s.to_str()).is_some_and(|s|
                        ["mp3","flac","wav","ogg","m4a","aac","opus"].contains(&s.to_ascii_lowercase().as_str())) {
                    return Err("Недоступный или неподдерживаемый аудиофайл".into());
                }
                let canonical = p.canonicalize().map_err(|_| "Не удалось открыть путь")?;
                self.title=p.file_stem().and_then(|s|s.to_str()).unwrap_or("Аудиофайл").to_owned();
                self.artists.clear();
                use lofty::{file::TaggedFileExt, tag::Accessor};
                if let Ok(file)=lofty::read_from_path(&canonical) {
                    if let Some(tag)=file.primary_tag().or_else(||file.first_tag()) {
                        if let Some(title)=tag.title() { if !title.trim().is_empty() { self.title=title.into_owned(); } }
                        if let Some(artist)=tag.artist() { self.artists=artist.into_owned(); }
                    }
                }
                self.source_id=canonical.to_str().ok_or("Неподдерживаемый путь")?.to_owned();
            }
            "yandex" if valid_id(&self.source_id) => {}
            _ => return Err("Некорректный источник".into()),
        }
        self.title=clean(&self.title,512);
        self.artists=clean(&self.artists,512);
        if self.title.is_empty() { self.title=self.source_id.clone(); }
        Ok(self)
    }
}

impl Store {
    pub(crate) fn library_add(&self, t: &NewTrack) -> Result<i64,String> {
        self.0.execute("INSERT INTO library_track(source_kind,source_id,title,artists) VALUES(?1,?2,?3,?4)
            ON CONFLICT(source_kind,source_id) DO UPDATE SET title=excluded.title,artists=excluded.artists",
            params![t.source_kind,t.source_id,t.title,t.artists]).map_err(err)?;
        self.0.query_row("SELECT id FROM library_track WHERE source_kind=?1 AND source_id=?2",
            params![t.source_kind,t.source_id],|r|r.get(0)).map_err(err)
    }
    fn library_list(&self, playlist: Option<i64>) -> Result<Vec<LibraryTrack>,String> {
        let sql = if playlist.is_some() {
            "SELECT t.id,t.source_kind,t.source_id,t.title,t.artists,t.favorite FROM library_playlist_track p
             JOIN library_track t ON p.track_id=t.id WHERE p.playlist_id=?1 ORDER BY p.position"
        } else {
            "SELECT id,source_kind,source_id,title,artists,favorite FROM library_track WHERE ?1 IS NULL ORDER BY id"
        };
        let mut stmt=self.0.prepare(sql).map_err(err)?;
        let rows=stmt.query_map([playlist], |r| Ok(LibraryTrack {
            id:r.get(0)?,source_kind:r.get(1)?,source_id:r.get(2)?,title:r.get(3)?,artists:r.get(4)?,favorite:r.get(5)?
        })).map_err(err)?;
        rows.collect::<Result<Vec<_>,_>>().map_err(err)
    }
    fn playlist_create(&self,title:&str)->Result<i64,String>{
        let title=clean(title,100);
        if title.is_empty(){return Err("Введите название плейлиста".into());}
        self.0.execute("INSERT INTO library_playlist(title) VALUES(?1)",[title]).map_err(err)?;
        Ok(self.0.last_insert_rowid())
    }
    fn playlist_add_remote(&self, playlist: i64, track: NewTrack) -> Result<(), String> {
        if track.source_kind != "yandex" { return Err("Некорректный источник".into()); }
        let track = track.normalize()?;
        let tx = self.0.unchecked_transaction().map_err(err)?;
        let id = self.library_add(&track)?;
        self.playlist_add(playlist, id)?;
        tx.commit().map_err(err)
    }
    fn playlist_create_with_track(&self, title: &str, track: i64) -> Result<i64, String> {
        let tx = self.0.unchecked_transaction().map_err(err)?;
        let id = self.playlist_create(title)?;
        self.playlist_add(id, track)?;
        tx.commit().map_err(err)?;
        Ok(id)
    }
    fn playlist_move(&self, playlist: i64, track: i64, direction: i64) -> Result<(), String> {
        if ![-1, 1].contains(&direction) { return Err("Некорректное направление".into()); }
        let tx = self.0.unchecked_transaction().map_err(err)?;
        let position: i64 = self.0.query_row(
            "SELECT position FROM library_playlist_track WHERE playlist_id=?1 AND track_id=?2",
            params![playlist, track], |r| r.get(0)
        ).map_err(err)?;
        use rusqlite::OptionalExtension;
        let sql = if direction < 0 {
            "SELECT track_id,position FROM library_playlist_track WHERE playlist_id=?1 AND position<?2 ORDER BY position DESC LIMIT 1"
        } else {
            "SELECT track_id,position FROM library_playlist_track WHERE playlist_id=?1 AND position>?2 ORDER BY position ASC LIMIT 1"
        };
        let other: Option<(i64, i64)> = self.0.query_row(sql, params![playlist, position], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(err)?;
        if let Some((neighbor, neighbor_position)) = other {
            let temporary: i64 = self.0.query_row(
                "SELECT COALESCE(MAX(position),-1)+1 FROM library_playlist_track WHERE playlist_id=?1",
                [playlist], |r| r.get(0)
            ).map_err(err)?;
            let update = |id, pos| self.0.execute(
                "UPDATE library_playlist_track SET position=?3 WHERE playlist_id=?1 AND track_id=?2",
                params![playlist, id, pos]
            ).map_err(err);
            update(track, temporary)?;
            update(neighbor, position)?;
            update(track, neighbor_position)?;
        }
        tx.commit().map_err(err)
    }
    fn playlist_add(&self,playlist:i64,track:i64)->Result<(),String>{
        self.0.execute("INSERT INTO library_playlist_track(playlist_id,track_id,position)
            VALUES(?1,?2,(SELECT COALESCE(MAX(position),-1)+1 FROM library_playlist_track WHERE playlist_id=?1))
            ON CONFLICT(playlist_id,track_id) DO NOTHING",params![playlist,track]).map_err(err)?;
        Ok(())
    }
}
type Db = Mutex<Store>;
#[tauri::command]
pub async fn library_add(tracks: Vec<NewTrack>, app: tauri::AppHandle) -> Result<Vec<i64>,String> {
    use tauri::Manager;
    if tracks.len()>1000 {return Err("Добавляйте не более 1000 треков за раз".into());}
    tauri::async_runtime::spawn_blocking(move ||{
        let tracks=tracks.into_iter().map(NewTrack::normalize).collect::<Result<Vec<_>,_>>()?;
        let state=app.state::<Db>();
        let db=state.lock().map_err(|_|"Ошибка базы данных")?;
        let tx=db.0.unchecked_transaction().map_err(err)?;
        let ids=tracks.iter().map(|t|db.library_add(t)).collect::<Result<Vec<_>,_>>()?;
        tx.commit().map_err(err)?;
        Ok(ids)
    }).await.map_err(|_|"Ошибка импорта".to_string())?
}
#[tauri::command]
pub fn library_list(playlist:Option<i64>,db:State<'_,Db>)->Result<Vec<LibraryTrack>,String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.library_list(playlist)
}
#[tauri::command]
pub fn library_favorite(id:i64,favorite:bool,db:State<'_,Db>)->Result<(),String>{
    let db=db.lock().map_err(|_|"Ошибка базы данных")?;
    if db.0.execute("UPDATE library_track SET favorite=?1 WHERE id=?2",params![favorite,id]).map_err(err)?==0 {
        return Err("Трек не найден".into());
    } Ok(())
}
#[tauri::command]
pub fn library_remove(id:i64,db:State<'_,Db>)->Result<(),String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("DELETE FROM library_track WHERE id=?1",[id]).map_err(err)?;
    Ok(())
}
#[tauri::command]
pub fn library_playlists(db:State<'_,Db>)->Result<Vec<Playlist>,String>{
    let db=db.lock().map_err(|_|"Ошибка базы данных")?;
    let mut stmt=db.0.prepare("SELECT p.id,p.title,COUNT(t.track_id) FROM library_playlist p
        LEFT JOIN library_playlist_track t ON t.playlist_id=p.id GROUP BY p.id ORDER BY p.id").map_err(err)?;
    let rows=stmt.query_map([],|r|Ok(Playlist{id:r.get(0)?,title:r.get(1)?,count:r.get(2)?})).map_err(err)?;
    rows.collect::<Result<Vec<_>,_>>().map_err(err)
}
#[tauri::command]
pub fn library_create_playlist(title:String,db:State<'_,Db>)->Result<i64,String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.playlist_create(&title)
}
#[tauri::command]
pub fn library_rename_playlist(id:i64,title:String,db:State<'_,Db>)->Result<(),String>{
    let title=clean(&title,100);
    if title.is_empty(){return Err("Введите название плейлиста".into());}
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("UPDATE library_playlist SET title=?1 WHERE id=?2",params![title,id]).map_err(err)?;
    Ok(())
}
#[tauri::command]
pub fn library_delete_playlist(id:i64,db:State<'_,Db>)->Result<(),String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("DELETE FROM library_playlist WHERE id=?1",[id]).map_err(err)?;
    Ok(())
}
#[tauri::command]
pub fn library_playlist_add(playlist:i64,track:i64,db:State<'_,Db>)->Result<(),String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.playlist_add(playlist,track)
}
#[tauri::command]
pub fn library_playlist_add_remote(playlist: i64, track: NewTrack, db: State<'_, Db>) -> Result<(), String> {
    db.lock().map_err(|_| "Ошибка базы данных")?.playlist_add_remote(playlist, track)
}
#[tauri::command]
pub fn library_playlist_create_with_track(title: String, track: i64, db: State<'_, Db>) -> Result<i64, String> {
    db.lock().map_err(|_| "Ошибка базы данных")?.playlist_create_with_track(&title, track)
}
#[tauri::command]
pub fn library_playlist_move(playlist: i64, track: i64, direction: i64, db: State<'_, Db>) -> Result<(), String> {
    db.lock().map_err(|_| "Ошибка базы данных")?.playlist_move(playlist, track, direction)
}
#[tauri::command]
pub fn library_playlist_remove(playlist:i64,track:i64,db:State<'_,Db>)->Result<(),String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("DELETE FROM library_playlist_track WHERE playlist_id=?1 AND track_id=?2",params![playlist,track]).map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn db()->Store{Store::init(rusqlite::Connection::open_in_memory().unwrap()).unwrap()}
    fn track(id:&str)->NewTrack{NewTrack{source_kind:"yandex".into(),source_id:id.into(),title:"test".into(),artists:"artist".into()}}
    #[test]
    fn remote_add_is_atomic_and_deduplicated() {
        let db = db();
        assert!(db.playlist_add_remote(999, track("1")).is_err());
        assert!(db.library_list(None).unwrap().is_empty());
        assert!(db.playlist_create_with_track("Missing", 999).is_err());
        let count: i64 = db.0.query_row("SELECT COUNT(*) FROM library_playlist", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
        let id = db.library_add(&track("2")).unwrap();
        let p = db.playlist_create_with_track("Mix", id).unwrap();
        db.playlist_add_remote(p, track("1")).unwrap();
        db.playlist_add_remote(p, track("1")).unwrap();
        assert_eq!(db.library_list(Some(p)).unwrap().iter().map(|t| t.source_id.as_str()).collect::<Vec<_>>(), vec!["2", "1"]);
    }
    #[test]
    fn playlist_moves_with_gaps_and_keeps_membership() {
        let db = db();
        let a = db.library_add(&track("1")).unwrap();
        let b = db.library_add(&track("2")).unwrap();
        let c = db.library_add(&track("3")).unwrap();
        let p = db.playlist_create("Mix").unwrap();
        for id in [a,b,c] { db.playlist_add(p,id).unwrap(); }
        db.0.execute("DELETE FROM library_playlist_track WHERE playlist_id=?1 AND track_id=?2", params![p,b]).unwrap();
        db.playlist_move(p,c,-1).unwrap();
        db.playlist_move(p,c,-1).unwrap();
        assert_eq!(db.library_list(Some(p)).unwrap().iter().map(|t| t.id).collect::<Vec<_>>(), vec![c,a]);
        db.playlist_move(p,c,1).unwrap();
        assert_eq!(db.library_list(Some(p)).unwrap().iter().map(|t| t.id).collect::<Vec<_>>(), vec![a,c]);
        assert!(db.playlist_move(p,c,0).is_err());
    }
    #[test]
    fn saving_mix_rolls_back_both_playlist_and_tracks_on_error(){
        let db=db();
        assert!(db.save_mix("Mix",vec![track("1"),track("bad")]).is_err());
        assert!(db.library_list(None).unwrap().is_empty());
        let count:i64=db.0.query_row("SELECT COUNT(*) FROM library_playlist",[],|r|r.get(0)).unwrap();
        assert_eq!(count,0);
        let id=db.save_mix("Mix",vec![track("3"),track("2")]).unwrap();
        let tracks=db.library_list(Some(id)).unwrap();
        assert_eq!(tracks[0].source_id,"3");
        assert_eq!(tracks[1].source_id,"2");
    }
    #[test]
    fn deduplicates_by_source_and_preserves_favorite(){
        let db=db();
        let id=db.library_add(&track("42")).unwrap();
        db.0.execute("UPDATE library_track SET favorite=1 WHERE id=?1",[id]).unwrap();
        assert_eq!(db.library_add(&track("42")).unwrap(),id);
        assert!(db.library_list(None).unwrap()[0].favorite);
    }
    #[test]
    fn mixed_playlist_preserves_order_and_cascades(){
        let db=db();
        let a=db.library_add(&track("42")).unwrap();
        let mut local=track("C:\\Music\\test.mp3");local.source_kind="local".into();
        let b=db.library_add(&local).unwrap();
        let p=db.playlist_create("Mixed").unwrap();
        db.playlist_add(p,b).unwrap();db.playlist_add(p,a).unwrap();db.playlist_add(p,b).unwrap();
        assert_eq!(db.library_list(Some(p)).unwrap().iter().map(|t|t.id).collect::<Vec<_>>(),vec![b,a]);
        db.0.execute("DELETE FROM library_track WHERE id=?1",[b]).unwrap();
        assert_eq!(db.library_list(Some(p)).unwrap().len(),1);
        assert!(db.playlist_add(p,999).is_err());
    }
    #[test]
    fn migration_preserves_existing_replacements(){
        let conn=rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE replacement(original_track_id TEXT PRIMARY KEY,source_kind TEXT,source_id TEXT);
            INSERT INTO replacement VALUES('42','youtube','abcdefghijk');PRAGMA user_version=1;").unwrap();
        let db=Store::init(conn).unwrap();
        assert!(db.get("42").unwrap().is_some());
        assert!(db.library_list(None).unwrap().is_empty());
    }
}

impl Store {
    fn save_mix(&self,title:&str,tracks:Vec<NewTrack>)->Result<i64,String>{
        if tracks.is_empty() || tracks.len()>50{return Err("Недопустимый размер плейлиста".into())}
        let tx=self.0.unchecked_transaction().map_err(err)?;
        let playlist=self.playlist_create(title)?;
        let mut ids=std::collections::HashSet::new();
        for t in tracks {
            if t.source_kind!="yandex" || !ids.insert(t.source_id.clone()) {return Err("Некорректная подборка".into())}
            let id=self.library_add(&t.normalize()?)?;
            self.playlist_add(playlist,id)?;
        }
        tx.commit().map_err(err)?;
        Ok(playlist)
    }
}
#[tauri::command]
pub async fn library_save_mix(title:String,tracks:Vec<NewTrack>,db:State<'_,Db>)->Result<i64,String>{
    db.lock().map_err(|_|"База данных недоступна")?.save_mix(&title,tracks)
}
