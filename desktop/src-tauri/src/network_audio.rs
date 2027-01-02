use native_audio::MAX_MEMORY_AUDIO_BYTES;
use std::{sync::OnceLock,time::Duration};

static HTTP: OnceLock<Result<reqwest::Client,String>> = OnceLock::new();
fn http_client() -> Result<&'static reqwest::Client,String> {
    HTTP.get_or_init(|| reqwest::Client::builder().tls_built_in_native_certs(false)
        .https_only(true).redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(35))
        .pool_idle_timeout(Duration::from_secs(60)).pool_max_idle_per_host(2)
        .build().map_err(|_| "Не удалось создать аудиоклиент".to_string()))
        .as_ref().map_err(Clone::clone)
}


pub(crate) fn allowed_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "Некорректный адрес аудиопотока")?;
    let host = url.host_str().unwrap_or("");
    let allowed = ["yandex.net", "yandex.ru", "yandex.com"].iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")));
    if url.scheme() != "https" || !allowed || url.port_or_known_default() != Some(443)
        || !url.username().is_empty() || url.password().is_some() {
        return Err("Неподдерживаемый адрес аудиопотока".into());
    }
    Ok(url)
}

fn extend_buffer(out: &mut Vec<u8>, chunk: &[u8]) -> Result<(), String> {
    if chunk.len() > MAX_MEMORY_AUDIO_BYTES.saturating_sub(out.len()) {
        return Err("Аудиопоток превышает лимит буфера 24 МиБ".into());
    }
    out.extend_from_slice(chunk);
    Ok(())
}

pub async fn fetch(raw: &str) -> Result<Vec<u8>, String> {
    let url = allowed_url(raw)?;
    // No OAuth header, cookies, redirect, disk file or frontend URL exposure.
    let http = http_client()?;
    let mut res = http.get(url).send().await.map_err(|_| "Не удалось получить аудиопоток")?;
    if res.status() != reqwest::StatusCode::OK {
        return Err("Сервер не предоставил полный аудиопоток".into());
    }
    if res.content_length().is_some_and(|n| n > MAX_MEMORY_AUDIO_BYTES as u64) {
        return Err("Аудиопоток превышает лимит буфера 24 МиБ".into());
    }
    // Reserve only a small initial buffer for untrusted Content-Length.
    let capacity = res.content_length().unwrap_or(64 * 1024).min(1024 * 1024) as usize;
    let mut out = Vec::with_capacity(capacity);
    while let Some(chunk) = res.chunk().await.map_err(|_| "Ошибка чтения аудиопотока")? {
        extend_buffer(&mut out, &chunk)?;
    }
    if out.is_empty() { return Err("Пустой аудиопоток".into()); }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn client_is_reused() {
        assert!(std::ptr::eq(http_client().unwrap(), http_client().unwrap()));
    }
    #[test]
    fn restricts_transport_and_hosts() {
        assert!(allowed_url("https://storage.yandex.net/test").is_ok());
        for url in ["http://storage.yandex.net/test", "https://yandex.net.example.org/test",
            "https://127.0.0.1/test", "https://user@yandex.net/test",
            "https://storage.yandex.net:444/test"] {
            assert!(allowed_url(url).is_err());
        }
    }

    #[test]
    fn bounded_buffer_rejects_overflow_without_mutation() {
        let mut data = vec![0; MAX_MEMORY_AUDIO_BYTES - 1];
        extend_buffer(&mut data, &[1]).unwrap();
        assert!(extend_buffer(&mut data, &[2]).is_err());
        assert_eq!(data.len(), MAX_MEMORY_AUDIO_BYTES);
    }
}
