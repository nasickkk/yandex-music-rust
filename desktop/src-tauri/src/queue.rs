use crate::{library::LibraryTrack,store::Store};
use rusqlite::params;
use serde::Serialize;
use std::{collections::HashSet,sync::Mutex};
use tauri::State;
const MAX_QUEUE:usize=20_000;
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct QueueState { tracks:Vec<LibraryTrack>, selected_id:Option<i64>, repeat_mode:String }

impl Store {
    fn queue_read(&self)->Result<QueueState,String>{
        let mut stmt=self.0.prepare("SELECT t.id,t.source_kind,t.source_id,t.title,t.artists,t.favorite
            FROM playback_queue q JOIN library_track t ON q.track_id=t.id ORDER BY q.position").map_err(|e|e.to_string())?;
        let rows=stmt.query_map([],|r|Ok(LibraryTrack{id:r.get(0)?,source_kind:r.get(1)?,source_id:r.get(2)?,title:r.get(3)?,artists:r.get(4)?,favorite:r.get(5)?})).map_err(|e|e.to_string())?;
        let tracks=rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        let (selected_id,repeat_mode):(Option<i64>,String)=self.0.query_row("SELECT selected_id,repeat_mode FROM queue_settings WHERE singleton=1",[],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
        let selected_id=selected_id.filter(|id|tracks.iter().any(|t|t.id==*id));
        Ok(QueueState{tracks,selected_id,repeat_mode})
    }
    fn queue_replace(&self,ids:Vec<i64>,selected:Option<i64>,repeat:&str)->Result<QueueState,String>{
        if ids.len()>MAX_QUEUE || !matches!(repeat,"off"|"all"|"one"){return Err("Некорректная очередь".into());}
        let unique:HashSet<_>=ids.iter().copied().collect();
        if unique.len()!=ids.len() || selected.is_some_and(|id|!unique.contains(&id)){return Err("Некорректный выбор трека или дубликаты".into());}
        let tx=self.0.unchecked_transaction().map_err(|e|e.to_string())?;
        tx.execute("DELETE FROM playback_queue",[]).map_err(|e|e.to_string())?;
        for (i,id) in ids.into_iter().enumerate(){
            tx.execute("INSERT INTO playback_queue(position,track_id) VALUES(?1,?2)",params![i as i64,id]).map_err(|e|e.to_string())?;
        }
        tx.execute("UPDATE queue_settings SET selected_id=?1,repeat_mode=?2 WHERE singleton=1",params![selected,repeat]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;
        self.queue_read()
    }
    fn queue_select(&self,id:i64)->Result<(),String>{
        if self.0.execute("UPDATE queue_settings SET selected_id=?1 WHERE singleton=1 AND EXISTS(SELECT 1 FROM playback_queue WHERE track_id=?1)",[id]).map_err(|e|e.to_string())?==0 {
            return Err("Трек больше не находится в очереди".into());
        }
        Ok(())
    }
}
#[tauri::command]
pub fn queue_read(db:State<'_,Mutex<Store>>)->Result<QueueState,String>{db.lock().map_err(|_|"Ошибка базы данных")?.queue_read()}
#[tauri::command]
pub fn queue_replace(ids:Vec<i64>,selected:Option<i64>,repeat:String,db:State<'_,Mutex<Store>>)->Result<QueueState,String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.queue_replace(ids,selected,&repeat)
}
#[tauri::command]
pub fn queue_select(id:i64,db:State<'_,Mutex<Store>>)->Result<(),String>{db.lock().map_err(|_|"Ошибка базы данных")?.queue_select(id)}
#[tauri::command]
pub fn queue_repeat(repeat:String,db:State<'_,Mutex<Store>>)->Result<(),String>{
    if !matches!(repeat.as_str(),"off"|"all"|"one"){return Err("Некорректный режим повтора".into());}
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("UPDATE queue_settings SET repeat_mode=?1 WHERE singleton=1",[repeat]).map_err(|e|e.to_string())?;Ok(())
}

#[cfg(test)]
mod tests{
    use super::*;
    fn db()->Store{
        let db=Store::init(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        db.0.execute_batch("INSERT INTO library_track(id,source_kind,source_id,title) VALUES(1,'yandex','42','A'),(2,'local','file.mp3','B');").unwrap();db
    }
    #[test]
    fn mixed_queue_order_and_selection(){
        let db=db();let q=db.queue_replace(vec![2,1],Some(2),"all").unwrap();
        assert_eq!(q.tracks.iter().map(|t|t.id).collect::<Vec<_>>(),vec![2,1]);
        assert_eq!(q.selected_id,Some(2));assert_eq!(q.repeat_mode,"all");
        db.queue_select(1).unwrap();assert_eq!(db.queue_read().unwrap().selected_id,Some(1));
    }
    #[test]
    fn invalid_queue_is_atomic(){
        let db=db();db.queue_replace(vec![1],Some(1),"off").unwrap();
        assert!(db.queue_replace(vec![2,999],Some(2),"all").is_err());
        assert!(db.queue_replace(vec![2,2],Some(2),"off").is_err());
        assert_eq!(db.queue_read().unwrap().tracks[0].id,1);
    }
    #[test]
    fn deleted_tracks_leave_queue_and_clear_selection(){
        let db=db();db.queue_replace(vec![1,2],Some(1),"one").unwrap();
        db.0.execute("DELETE FROM library_track WHERE id=1",[]).unwrap();
        let q=db.queue_read().unwrap();assert_eq!(q.selected_id,None);assert_eq!(q.tracks[0].id,2);
    }
}
