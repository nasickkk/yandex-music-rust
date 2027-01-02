use super::library_request;
use serde::Deserialize;
use ya_music::{Client, StationDiversity, StationId, StationMood, StationSettings};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Mode {
    #[serde(flatten)]
    base: Base,
    #[serde(default)]
    mood: Mood,
    #[serde(default)]
    diversity: Diversity,
}
#[derive(Deserialize, Default)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Base {
    #[default]
    Personal,
    Track {
        #[serde(rename = "trackId")]
        track_id: String,
    },
    Artist {
        #[serde(rename = "trackId")]
        track_id: String,
    },
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Mood {
    #[default]
    Any,
    Active,
    Fun,
    Calm,
    Sad,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Diversity {
    #[default]
    Any,
    Favorite,
    Discover,
    Popular,
}

pub(super) fn track_key(id: &str) -> Result<&str, String> {
    let mut parts = id.split(':');
    let key = parts.next().unwrap_or_default();
    let valid = |s: &str| {
        s.len() <= 20
            && s.bytes().all(|b| b.is_ascii_digit())
            && s.parse::<u64>().is_ok_and(|v| v > 0)
    };
    if !valid(key) || parts.next().is_some_and(|x| !valid(x)) || parts.next().is_some() {
        return Err("Некорректный ID трека".into());
    }
    Ok(key)
}

impl Mode {
    fn with_settings(&self, base: StationId) -> Vec<StationId> {
        let settings = StationSettings {
            mood: match self.mood {
                Mood::Any => StationMood::Any,
                Mood::Active => StationMood::Active,
                Mood::Fun => StationMood::Fun,
                Mood::Calm => StationMood::Calm,
                Mood::Sad => StationMood::Sad,
            },
            diversity: match self.diversity {
                Diversity::Any => StationDiversity::Any,
                Diversity::Favorite => StationDiversity::Favorite,
                Diversity::Discover => StationDiversity::Discover,
                Diversity::Popular => StationDiversity::Popular,
            },
            ..Default::default()
        };
        let mut seeds = vec![base];
        seeds.extend(settings.seeds());
        seeds
    }
    pub(super) async fn seeds(&self, client: &Client) -> Result<Vec<StationId>, String> {
        let base = match &self.base {
            Base::Personal => StationId::my_wave(),
            Base::Track { track_id } => StationId::track(track_key(track_id)?),
            Base::Artist { track_id } => {
                let t = library_request(client.track(track_key(track_id)?)).await?;
                let id = t
                    .artist_refs
                    .iter()
                    .find_map(|r| r.id)
                    .ok_or("У исполнителя нет страницы в каталоге")?;
                StationId::artist(id)
            }
        };
        Ok(self.with_settings(base))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn favorite_and_mood_are_session_scoped() {
        let mode: Mode =
            serde_json::from_str(r#"{"kind":"personal","mood":"calm","diversity":"favorite"}"#)
                .unwrap();
        let seeds: Vec<_> = mode
            .with_settings(StationId::my_wave())
            .into_iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            seeds,
            [
                "user:onyourwave",
                "settingMoodEnergy:calm",
                "settingDiversity:favorite"
            ]
        );
        assert_eq!(Mode::default().with_settings(StationId::my_wave()).len(), 1);
    }
    #[test]
    fn only_valid_track_ids_can_seed_a_station() {
        assert_eq!(track_key("13:6").unwrap(), "13");
        for bad in ["12:", "0", "2:1:3", "1/2", "", ":2"] {
            assert!(track_key(bad).is_err())
        }
        let mode: Mode = serde_json::from_str(r#"{"kind":"artist","trackId":"31"}"#).unwrap();
        assert!(matches!(mode.base, Base::Artist { .. }));
    }
}
