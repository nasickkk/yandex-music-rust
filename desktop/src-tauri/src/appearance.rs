use crate::store::Store;
use base64::{engine::general_purpose::STANDARD,Engine};
use image::{ImageReader,ImageFormat,Limits};
use serde::{Deserialize,Serialize};
use std::{io::{Cursor,Read},path::Path,sync::Mutex};
use tauri::{Manager,State};
const MAX_IMAGE_BYTES:usize=24*1024*1024;

#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
pub struct Style {
    pub blur:u8,pub dim:u8,pub glass:u8,pub accent:String,
}
impl Style{
    fn validate(&self)->Result<(),String>{
        if self.blur>40||self.dim>85||!(35..=95).contains(&self.glass)||
            self.accent.len()!=7||!self.accent.starts_with('#')||
            !self.accent.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit){
            return Err("Некорректные настройки оформления".into());
        }
        Ok(())
    }
}
#[derive(Serialize)]
pub struct Appearance{style:Style,background:Option<String>}
fn data_url(bytes:&[u8])->String{format!("data:image/jpeg;base64,{}",STANDARD.encode(bytes))}
pub(crate) fn cdn_image(bytes:&[u8])->Result<String,String>{
    let reader=ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_|"Формат обложки")?;
    let (w,h)=reader.into_dimensions().map_err(|_|"Размер обложки")?;
    if w>1024||h>1024{return Err("Слишком большая обложка".into())}
    normalize_image(bytes,400).map(|jpg|data_url(&jpg))
}
fn normalize_image(bytes:&[u8],size:u32)->Result<Vec<u8>,String>{
    if bytes.is_empty()||bytes.len()>MAX_IMAGE_BYTES{return Err("Размер изображения превышает 24 МиБ или файл пуст".into());}
    let mut reader=ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_|"Не удалось распознать изображение")?;
    if !matches!(reader.format(),Some(ImageFormat::Jpeg|ImageFormat::Png|ImageFormat::WebP)){
        return Err("Поддерживаются только JPEG, PNG и WebP".into());
    }
    let mut limits=Limits::default();
    limits.max_image_width=Some(8192);limits.max_image_height=Some(8192);limits.max_alloc=Some(256*1024*1024);
    reader.limits(limits);
    let image=reader.decode().map_err(|_|"Не удалось декодировать изображение")?;
    let thumb=image.thumbnail(size,size).to_rgb8();
    let mut encoded=Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut encoded,86).encode_image(&thumb)
        .map_err(|_|"Не удалось сохранить изображение")?;
    Ok(encoded)
}
fn read_image(path:&Path)->Result<Vec<u8>,String>{
    if !path.is_absolute(){return Err("Выберите изображение на компьютере".into());}
    let mut bytes=Vec::new();
    std::fs::File::open(path).map_err(|_|"Файл недоступен")?.take((MAX_IMAGE_BYTES+1) as u64)
        .read_to_end(&mut bytes).map_err(|_|"Ошибка чтения файла")?;
    Ok(bytes)
}
impl Store{
    fn appearance_read(&self)->Result<Appearance,String>{
        let (style,background)=self.0.query_row("SELECT blur,dim,glass,accent,background FROM appearance WHERE singleton=1",[],|r|{
            Ok((Style{blur:r.get(0)?,dim:r.get(1)?,glass:r.get(2)?,accent:r.get(3)?},r.get::<_,Option<Vec<u8>>>(4)?))
        }).map_err(|e|e.to_string())?;
        style.validate()?;Ok(Appearance{style,background:background.as_deref().map(data_url)})
    }
}
#[tauri::command]
pub fn appearance_read(db:State<'_,Mutex<Store>>)->Result<Appearance,String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.appearance_read()
}
#[tauri::command]
pub fn appearance_save(style:Style,db:State<'_,Mutex<Store>>)->Result<(),String>{
    style.validate()?;
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("UPDATE appearance SET blur=?1,dim=?2,glass=?3,accent=?4 WHERE singleton=1",
        rusqlite::params![style.blur,style.dim,style.glass,style.accent]).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn appearance_import(path:String,app:tauri::AppHandle)->Result<String,String>{
    tauri::async_runtime::spawn_blocking(move||{
        let bytes=normalize_image(&read_image(Path::new(&path))?,1920)?;
        let state=app.state::<Mutex<Store>>();
        state.lock().map_err(|_|"Ошибка базы данных")?.0.execute("UPDATE appearance SET background=?1 WHERE singleton=1",[&bytes]).map_err(|e|e.to_string())?;
        Ok(data_url(&bytes))
    }).await.map_err(|_|"Ошибка импорта изображения".to_string())?
}
#[tauri::command]
pub fn appearance_clear(db:State<'_,Mutex<Store>>)->Result<(),String>{
    db.lock().map_err(|_|"Ошибка базы данных")?.0.execute("UPDATE appearance SET background=NULL WHERE singleton=1",[]).map_err(|e|e.to_string())?;Ok(())
}
#[tauri::command]
pub async fn local_cover(path:String)->Result<Option<String>,String>{
    tauri::async_runtime::spawn_blocking(move||{
        use lofty::file::TaggedFileExt;
        let p=Path::new(&path);
        if !p.is_absolute()||!p.is_file()||!p.extension().and_then(|e|e.to_str()).is_some_and(|e|
            ["mp3","flac","wav","ogg","m4a","aac","opus"].contains(&e.to_ascii_lowercase().as_str())){
            return Ok(None);
        }
        let Ok(file)=lofty::read_from_path(p) else{return Ok(None);};
        let Some(tag)=file.primary_tag().or_else(||file.first_tag()) else{return Ok(None);};
        let Some(pic)=tag.pictures().iter().find(|p|p.pic_type()==lofty::picture::PictureType::CoverFront).or_else(||tag.pictures().first()) else{return Ok(None);};
        Ok(normalize_image(pic.data(),320).ok().map(|b|data_url(&b)))
    }).await.map_err(|_|"Ошибка чтения обложки".to_string())?
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn validates_appearance(){
        let mut s=Style{blur:12,dim:48,glass:70,accent:"#f4cb55".into()};
        assert!(s.validate().is_ok());s.accent="red;display:none".into();assert!(s.validate().is_err());
    }
    #[test]
    fn cdn_jpeg_roundtrips_as_a_webview_data_url(){
        let mut jpg=Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(400,400).write_to(&mut jpg,ImageFormat::Jpeg).unwrap();
        let data=cdn_image(jpg.get_ref()).unwrap();
        let bytes=STANDARD.decode(data.strip_prefix("data:image/jpeg;base64,").unwrap()).unwrap();
        assert_eq!(image::load_from_memory(&bytes).unwrap().width(),400);
        assert!(cdn_image(b"not an image").is_err());
    }
    #[test]fn normalizes_images_and_rejects_nonimages(){
        let mut png=Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(600,300).write_to(&mut png,ImageFormat::Png).unwrap();
        let jpeg=normalize_image(png.get_ref(),320).unwrap();
        let decoded=image::load_from_memory(&jpeg).unwrap();
        assert_eq!((decoded.width(),decoded.height()),(320,160));
        assert!(normalize_image(b"<svg></svg>",320).is_err());
    }
    #[test]fn appearance_migration_defaults(){
        let db=Store::init(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let a=db.appearance_read().unwrap();assert_eq!(a.style.blur,12);assert!(a.background.is_none());
    }
}
