use native_audio::{Command, Engine, Phase};
use std::{thread, time::Duration};

fn main() -> Result<(), String> {
    let path = std::env::args_os().nth(1).ok_or("Usage: play <audio-file>")?;
    let engine = Engine::spawn()?;
    engine.request(Command::Volume(0.5))?;
    engine.request(Command::Play { attempt: 1, path: path.into() })?;
    loop {
        let status = engine.request(Command::Status)?;
        if status.phase == Phase::Ended { break; }
        thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}
