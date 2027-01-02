//! Select an authorized lossy rendition. Standard is the lower bitrate
//! in ya-music 0.7.1. Never turn a preview into a full-track request.
use super::library_request;
use native_audio::MAX_MEMORY_AUDIO_BYTES;
use ya_music::{Client, Playback, PlaybackAccess, StreamQuality};

pub(super) fn quality(plus: bool) -> StreamQuality {
    if plus {
        StreamQuality::High
    } else {
        StreamQuality::Standard
    }
}

fn downgrade(access: PlaybackAccess, has_stream: bool, size: Option<u64>) -> bool {
    matches!(access, PlaybackAccess::Full)
        && (!has_stream || size.is_some_and(|len| len > MAX_MEMORY_AUDIO_BYTES as u64))
}

pub(super) async fn resolve(c: &Client, id: &str, plus: bool) -> Result<Playback, String> {
    let p = library_request(c.playback(id, quality(plus))).await?;
    if plus
        && downgrade(
            p.access,
            p.stream.is_some(),
            p.stream.as_ref().and_then(|s| s.byte_len),
        )
    {
        return library_request(c.playback(id, StreamQuality::Standard)).await;
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_plus_prefers_high_and_restricted_access_is_final() {
        assert_eq!(quality(false), StreamQuality::Standard);
        assert_eq!(quality(true), StreamQuality::High);
        assert!(!downgrade(PlaybackAccess::Unavailable, false, None));
        assert!(!downgrade(
            PlaybackAccess::Preview {
                duration: std::time::Duration::from_secs(30)
            },
            false,
            None
        ));
        assert!(downgrade(
            PlaybackAccess::Full,
            true,
            Some(MAX_MEMORY_AUDIO_BYTES as u64 + 1)
        ));
        assert!(!downgrade(PlaybackAccess::Full, true, None));
    }
}
