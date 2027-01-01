# Yandex Music++ — интеграционная сборка 0.1.0

Windows: Rust stable (MSVC), Visual Studio Build Tools с C++ и Windows SDK, WebView2 Runtime, Node.js 22.12+.
https://v2.tauri.app/start/prerequisites/

Из корня репозитория в PowerShell:

    cd desktop
    npm install
    npm run tauri icon -- app-icon.svg
    npm run tauri dev

Сборка EXE без установщика:

    npm run tauri build -- --no-bundle

## Состав сборки
- Tauri 2, React/TypeScript, локальная очередь в памяти.
- Нативное воспроизведение локальных файлов через Rodio, без HTML audio.
- SQLite: сохранение и удаление соответствий ID оригинального трека и альтернативного источника.
- ya-music 0.7.1: импорт собственного OAuth-токена, проверка профиля, поиск и переход к привязке альтернативы.
- Windows Credential Manager через keyring. Не сохранять токен в SQLite, .env, GitHub или localStorage.
- На других ОС авторизация явно не поддерживается.

## Проверка
    cargo test --manifest-path src-tauri/Cargo.toml
    cargo test --manifest-path ../crates/native-audio/Cargo.toml
    cargo test --manifest-path ../Cargo.toml

GitHub Actions проверяет компиляцию и тесты. Реальное аудиоустройство, кодеки и собственный аккаунт проверяются вручную. Пока нет браузерного OAuth, сетевого аудио, живой волны, YouTube-плеера, установщика или подтверждённого gapless. Очередь локальных файлов не сохраняется. Lock-файлы необходимо зафиксировать после интеграционной сборки.
