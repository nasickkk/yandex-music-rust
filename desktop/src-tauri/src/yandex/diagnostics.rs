//! One local, bounded summary per process. No free-form strings from the
//! network, JS, paths, identifiers, exception text or timestamps.
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        mpsc::{sync_channel, SyncSender},
        OnceLock,
    },
    time::{Duration, Instant},
};

type Mark = (&'static str, Option<u16>);
static SENDER: OnceLock<SyncSender<Mark>> = OnceLock::new();
pub fn init(dir: &Path) {
    let file = dir.join("cover-diagnostics.txt");
    let (sender, receiver) = sync_channel::<Mark>(256);
    if SENDER.set(sender).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("cover-summary".into())
        .spawn(move || {
            let mut totals = BTreeMap::<Mark, u64>::new();
            while let Ok(first) = receiver.recv() {
                let deadline = Instant::now() + Duration::from_secs(1);
                let mut item = first;
                loop {
                    *totals.entry(item).or_default() += 1;
                    let Some(time) = deadline.checked_duration_since(Instant::now()) else {
                        break;
                    };
                    match receiver.recv_timeout(time) {
                        Ok(next) => item = next,
                        Err(_) => break,
                    }
                }
                let mut text = String::from("NOCTURN cover diagnostics v1\n");
                for ((name, status), count) in &totals {
                    let code = status.map(|c| format!(".{c}")).unwrap_or_default();
                    text.push_str(&format!("{name}{code} {count}\n"));
                }
                let _ = std::fs::write(&file, text);
            }
        });
    mark("started");
}
pub(super) fn mark(stage: &'static str) {
    record((stage, None))
}
pub(super) fn status(stage: &'static str, code: u16) {
    record((stage, Some(code)))
}
fn record(item: Mark) {
    if let Some(tx) = SENDER.get() {
        let _ = tx.try_send(item);
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebStage {
    Ready,
    Requested,
    IpcError,
    Empty,
    Invalid,
    Decoded,
    DecodeError,
    ImageError,
    Player,
    Tile,
    Blocked,
    Retry,
}
#[tauri::command]
pub fn cover_stage(stage: WebStage) {
    use WebStage::*;
    mark(match stage {
        Ready => "web.ready",
        Requested => "web.requested",
        IpcError => "web.ipc_error",
        Empty => "web.empty",
        Invalid => "web.invalid",
        Decoded => "web.decoded",
        DecodeError => "web.decode_error",
        ImageError => "web.image_error",
        Player => "web.player_loaded",
        Tile => "web.tile_loaded",
        Blocked => "web.img_csp",
        Retry => "web.retry",
    });
}
