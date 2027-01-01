# Desktop 0.1.0 — базовый каркас

Windows: установите Rust stable (MSVC), Visual Studio Build Tools с C++ и Windows SDK, WebView2 Runtime, Node.js 22.12+.
https://v2.tauri.app/start/prerequisites/

Из корня репозитория в PowerShell:

    cd desktop
    npm install
    npm run tauri icon -- app-icon.svg
    npm run tauri dev

Сборка без установщика:

    npm run tauri build -- --no-bundle

Тесты:

    cargo test --manifest-path src-tauri/Cargo.toml

## Что реализовано
- Нативное окно Tauri, React/TypeScript, тёмный интерфейс.
- Системный выбор аудиофайлов, очередь в памяти, стандартные элементы WebView2 для воспроизведения.
- SQLite в каталоге app_local_data_dir. CRUD соответствий ID трека Яндекса — ID видео либо абсолютный путь к локальному файлу.
- Загрузка сохранённых соответствий в Wave через Store::load_into (тестовый адаптер).
- Доступ WebView к локальным файлам только после выбора через диалог. При перезапуске файлы необходимо выбрать заново.

## Ограничения
Проверка воспроизведения и поддерживаемых кодеков требуется на Windows. Это временный WebView-аудиоадаптер, не нативный Rust audio engine. Очередь не сохраняется. Нет каталога Яндекса, авторизации, реальной волны, YouTube-плеера или установщика. Привязки хранятся, но ещё не применяются к живой радиосессии. Версии зависимостей ограничены совместимыми диапазонами; lock-файлы нужно зафиксировать после первой успешной сборки.

## Ветка feature/yandex-catalog
Интеграция ya-music 0.7.1: импорт собственного OAuth-токена, проверка аккаунта, сохранение в Windows Credential Manager через keyring (windows-native), выход, поиск треков по страницам, переход к привязке по ID. Не сохранять токен в SQLite, .env, GitHub или localStorage. На других ОС авторизация явно не поддерживается, без небезопасного fallback. В этой версии нет встроенного получения токена, refresh flow, потокового воспроизведения или живой волны. Нужна ручная проверка собственного аккаунта и доступности API; CI использует только синтетические данные. Документация: https://docs.rs/ya-music/latest/ya_music/ и https://docs.rs/keyring/3.6.3/keyring/.
