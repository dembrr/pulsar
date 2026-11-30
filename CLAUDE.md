# Pulsar — монитор системы в строке меню macOS

Tauri 2 + Rust (sysinfo, objc2). UI: чистые HTML/CSS/JS в `ui/` без npm и сборщиков, Canvas 2D. Брат: `../quasar` (общие модули `glass.rs`, `trayhl.rs`, `login.rs`; правишь один, проверь другой).

## Команды
- Дев: `cd src-tauri && cargo run`
- Сборка + установка в /Applications: `tools/bundle.sh` (только arm64; `--universal` только для релиза)
- Иконки: `tools/make_icons.py` (Pillow)

## Устройство
- `src-tauri/src/main.rs`: трей, окно, сбор метрик. `glass.rs`: NSGlassEffectView (Liquid Glass, macOS 26). `login.rs`: автозапуск.
- `trayhl.rs`: подсветка иконки, пока окно открыто, своим слоем-таблеткой: системный `highlight` на новых macOS держится только во время нажатия.
- Подпись в `bundle.sh`: Apple Development → «Local Code Signing» → ad-hoc. Постоянная подпись нужна, чтобы не слетали разрешения.

## Процесс
- UI-правки проверять скриншотом перед тем, как сдавать.
- Коммиты на русском. Релизы на GitHub `dembrr/pulsar`.
