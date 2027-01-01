# Native audio prototype

Separate feature branch. Not wired to Tauri yet.

Windows smoke test (with an actual audio device):

    cargo run --manifest-path crates/native-audio/Cargo.toml --example play -- "C:\Music\track.wav"

Headless tests:

    cargo test --manifest-path crates/native-audio/Cargo.toml

Rodio 0.23, Symphonia codec support. Uses a dedicated worker and one active player. Status is polled; no background event dispatch yet. Test audio output on actual hardware; CI tests only decoding and validation. Device loss recovery, gapless, remote streams, equalizer, and UI integration are not implemented. Control requests are serialized and synchronous; Tauri must call them from a blocking worker, not the UI. Attempt IDs must increase within the engine lifetime. Do not mix external YouTube playback with the native audio stream.
