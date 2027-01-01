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
