use crate::{library::NewTrack,store::Store};
use serde::Serialize;
use std::{path::{Path,PathBuf},sync::Mutex};
const MAX_FILES: usize=20_000;
const MAX_ENTRIES: usize=100_000;
const MAX_DEPTH: usize=64;
#[derive(Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ScanReport { imported: usize, skipped: usize, truncated: bool }

fn supported(p:&Path)->bool{
    p.extension().and_then(|e|e.to_str()).is_some_and(|e|
        ["mp3","flac","wav","ogg","m4a","aac","opus"].contains(&e.to_ascii_lowercase().as_str()))
}
fn discover(root:&Path,report:&mut ScanReport)->Result<Vec<PathBuf>,String>{
    if !root.is_absolute() || !root.is_dir(){return Err("Выберите существующую папку".into());}
    let mut pending=vec![(root.to_path_buf(),0)];
    let mut result=Vec::new();
    let mut visited=0;
    while let Some((folder,depth))=pending.pop(){
        let entries=match std::fs::read_dir(folder){Ok(e)=>e,Err(_)=>{report.skipped+=1;continue;}};
        for entry in entries {
            visited+=1;
            if visited>MAX_ENTRIES || result.len()>=MAX_FILES {report.truncated=true;result.sort();return Ok(result);}
            let entry=match entry{Ok(e)=>e,Err(_)=>{report.skipped+=1;continue;}};
            let kind=match entry.file_type(){Ok(t)=>t,Err(_)=>{report.skipped+=1;continue;}};
            // Avoid symlinks, junctions and reparse points, including directory loops.
            if kind.is_symlink(){continue;}
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                match entry.metadata(){Ok(m) if m.file_attributes() & 0x400 == 0=>{},_=>{report.skipped+=1;continue;}}
            }
            if kind.is_dir(){
                if depth<MAX_DEPTH {pending.push((entry.path(),depth+1));}
                else {report.truncated=true;}
            } else if kind.is_file() && supported(&entry.path()){result.push(entry.path());}
        }
    }
    result.sort();Ok(result)
}

#[tauri::command]
pub async fn library_scan_folder(path:String,app:tauri::AppHandle)->Result<ScanReport,String>{
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move||{
        let mut report=ScanReport::default();
        let paths=discover(Path::new(&path),&mut report)?;
        // Read tags before acquiring the database lock. Commit in small batches.
        for batch in paths.chunks(100){
            let mut tracks=Vec::new();
            for p in batch {
                let Some(source_id)=p.to_str() else {report.skipped+=1;continue;};
                match (NewTrack{source_kind:"local".into(),source_id:source_id.into(),title:String::new(),artists:String::new()}).normalize(){
                    Ok(t)=>tracks.push(t),Err(_)=>report.skipped+=1,
                }
            }
            let state=app.state::<Mutex<Store>>();
            let db=state.lock().map_err(|_|"Ошибка базы данных")?;
            let tx=db.0.unchecked_transaction().map_err(|e|e.to_string())?;
            for track in &tracks{db.library_add(track)?;}
            tx.commit().map_err(|e|e.to_string())?;
            report.imported+=tracks.len();
        }
        Ok(report)
    }).await.map_err(|_|"Ошибка сканирования".to_string())?
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn scan_nested_files_and_ignore_other_extensions(){
        let dir=std::env::temp_dir().join(format!("ympp-scan-{}-{}",std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(dir.join("album")).unwrap();
        struct Cleanup(PathBuf);impl Drop for Cleanup{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
        let _cleanup=Cleanup(dir.clone());
        std::fs::write(dir.join("album/song.FLAC"),[]).unwrap();
        std::fs::write(dir.join("song.mp3"),[]).unwrap();
        std::fs::write(dir.join("notes.txt"),[]).unwrap();
        let mut report=ScanReport::default();
        assert_eq!(discover(&dir,&mut report).unwrap().len(),2);
        assert!(!report.truncated);
    }
    #[test]
    fn rejects_relative_root(){
        assert!(discover(Path::new("relative"),&mut ScanReport::default()).is_err());
    }
}
