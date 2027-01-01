use serde::Deserialize;
use tauri::WebviewWindow;
#[cfg(windows)]
use tauri::Emitter;

#[derive(Clone,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct NowPlaying {
    attempt:u64,title:String,artist:String,phase:String,position:f64,duration:Option<f64>,
}

#[cfg(windows)]
mod platform {
    use super::*;
    use souvlaki::{MediaControls,MediaControlEvent,MediaMetadata,MediaPlayback,MediaPosition,PlatformConfig};
    use std::{cell::RefCell,time::Duration};
    thread_local! {
        static MEDIA:RefCell<Option<(MediaControls,Option<u64>)>>=RefCell::new(None);
    }
    pub fn init(window:&WebviewWindow)->Result<(),String>{
        let hwnd=window.hwnd().map_err(|e|e.to_string())?;
        let mut controls=MediaControls::new(PlatformConfig{
            dbus_name:"ymusicplusplus",display_name:"Yandex Music++",hwnd:Some(hwnd.0 as *mut std::ffi::c_void)
        }).map_err(|e|format!("{e:?}"))?;
        let target=window.clone();
        controls.attach(move|event|{
            let action=match event{
                MediaControlEvent::Play=>"play",MediaControlEvent::Pause=>"pause",
                MediaControlEvent::Toggle=>"toggle",MediaControlEvent::Next=>"next",
                MediaControlEvent::Previous=>"previous",MediaControlEvent::Stop=>"stop",_=>return,
            };
            let _=target.emit("system-media-action",action);
        }).map_err(|e|format!("{e:?}"))?;
        controls.set_playback(MediaPlayback::Stopped).map_err(|e|format!("{e:?}"))?;
        MEDIA.with(|cell|*cell.borrow_mut()=Some((controls,None)));
        Ok(())
    }
    pub fn publish(p:NowPlaying)->Result<(),String>{
        MEDIA.with(|cell|{
            let mut slot=cell.borrow_mut();
            let Some((controls,last))=slot.as_mut() else {return Err("Системный медиаплеер недоступен".into());};
            if p.phase=="idle" || p.phase=="ended" {
                controls.set_playback(MediaPlayback::Stopped).map_err(|e|format!("{e:?}"))?;
                *last=None;return Ok(());
            }
            if *last!=Some(p.attempt){
                controls.set_metadata(MediaMetadata{
                    title:Some(&p.title),artist:Some(&p.artist),
                    duration:p.duration.and_then(|s|Duration::try_from_secs_f64(s).ok()),
                    ..Default::default()
                }).map_err(|e|format!("{e:?}"))?;
                *last=Some(p.attempt);
            }
            let progress=Duration::try_from_secs_f64(p.position).ok().map(MediaPosition);
            let playback=if p.phase=="playing"{MediaPlayback::Playing{progress}}else{MediaPlayback::Paused{progress}};
            controls.set_playback(playback).map_err(|e|format!("{e:?}"))
        })
    }
}
pub fn init(window:&WebviewWindow)->Result<(),String>{
    #[cfg(windows)] {platform::init(window)}
    #[cfg(not(windows))] {let _=window;Err("Системное управление доступно в Windows".into())}
}
#[tauri::command]
pub async fn media_publish(window:WebviewWindow,now:NowPlaying)->Result<(),String>{
    if window.label()!="main" {return Err("Недоверенное окно".into());}
    if !matches!(now.phase.as_str(),"idle"|"ended"|"playing"|"paused") ||
        !now.position.is_finite() || now.position<0. || now.title.len()>4096 || now.artist.len()>4096{
        return Err("Некорректное состояние медиаплеера".into());
    }
    #[cfg(windows)] {
        let (tx,rx)=tokio::sync::oneshot::channel();
        window.run_on_main_thread(move||{let _=tx.send(platform::publish(now));}).map_err(|e|e.to_string())?;
        rx.await.map_err(|_|"Системный медиаплеер недоступен".to_string())?
    }
    #[cfg(not(windows))] {let _=now;Err("Системное управление доступно в Windows".into())}
}
#[tauri::command]
pub fn compact_window(window:WebviewWindow,compact:bool)->Result<(),String>{
    if window.label()!="main"{return Err("Недоверенное окно".into());}
    let result=(||->tauri::Result<()>{
        if compact {
            window.unmaximize()?;
            window.set_min_size(Some(tauri::LogicalSize::new(420.,220.)))?;
            window.set_size(tauri::LogicalSize::new(500.,260.))?;
            window.set_always_on_top(true)?;
        } else {
            window.set_always_on_top(false)?;
            window.set_min_size(Some(tauri::LogicalSize::new(760.,520.)))?;
            window.set_size(tauri::LogicalSize::new(1200.,800.))?;
        }
        Ok(())
    })();
    if let Err(e)=result{
        let _=window.set_always_on_top(false);
        let _=window.set_min_size(Some(tauri::LogicalSize::new(760.,520.)));
        let _=window.set_size(tauri::LogicalSize::new(1200.,800.));
        return Err(e.to_string());
    }
    Ok(())
}
