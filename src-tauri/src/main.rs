mod glass;
mod login;
mod trayhl;

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::{Components, DiskRefreshKind, Disks, Networks, System};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const HISTORY: usize = 260; // ~2 минуты при опросе 2 раза в секунду
const POLL_MS: u64 = 500;
const TRAY_ID: &str = "main-tray";
const METRICS: [&str; 5] = ["cpu", "temp", "ram", "disk", "net"];

// Размеры мини-окна: отступы сверху/снизу, высота строки графика, зазор между строками
// Поля вокруг панелей нужны для тени, свечения и будущего покачивания
const MINI_W: f64 = 372.0; // панель 292 + поля по 40
const MINI_PAD: f64 = 54.0; // padding #mini: 14 сверху + 40 снизу
const MINI_ROW: f64 = 62.0;
const MINI_GAP: f64 = 20.0;

#[derive(Serialize, Clone, Default)]
struct Stats {
    t: u64,
    cpu: f32,
    cores: Vec<f32>,
    temp: Option<f32>,
    net_rx: f64, // байт/с
    net_tx: f64,
    disk_r: f64, // байт/с
    disk_w: f64,
    mem_used: u64,
    mem_total: u64,
}

// Настройки пользователя (JSON в ~/Library/Application Support/<id>/settings.json)
#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Prefs {
    tray_metric: String,      // что показывать в строке меню
    mini_metrics: Vec<String>, // какие графики показывать в мини-окне
    glass: bool,               // стиль: false — прозрачные панели, true — Liquid Glass
    float: bool,               // панели плавают в невесомости (false — стоят на месте)
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            tray_metric: "cpu".into(),
            mini_metrics: METRICS.iter().map(|s| s.to_string()).collect(),
            glass: false,
            float: true,
        }
    }
}

impl Prefs {
    // Отбрасываем мусор из файла; хотя бы один график должен остаться
    fn sanitized(mut self) -> Self {
        if !METRICS.contains(&self.tray_metric.as_str()) {
            self.tray_metric = "cpu".into();
        }
        let picked: Vec<String> = METRICS
            .iter()
            .filter(|m| self.mini_metrics.iter().any(|x| x == *m))
            .map(|m| m.to_string())
            .collect();
        self.mini_metrics = if picked.is_empty() { Prefs::default().mini_metrics } else { picked };
        self
    }
}

struct AppState {
    history: Mutex<VecDeque<Stats>>,
    prefs: Mutex<Prefs>,
    mini_hidden_at: Mutex<Option<Instant>>,
}

// ---------- команды для интерфейса ----------

#[tauri::command]
fn history(state: tauri::State<AppState>) -> Vec<Stats> {
    state.history.lock().unwrap().iter().cloned().collect()
}

#[tauri::command]
fn get_prefs(state: tauri::State<AppState>) -> Prefs {
    state.prefs.lock().unwrap().clone()
}

#[tauri::command]
fn set_prefs(app: AppHandle, prefs: Prefs) -> Prefs {
    apply_prefs(&app, prefs.sanitized())
}

/// «Запускать при входе»: "on" | "off" | "approve" | "unavailable"
#[tauri::command]
fn login_status() -> String {
    login::status().into()
}

#[tauri::command]
fn set_login(on: bool) -> Result<String, String> {
    login::set(on).map(String::from)
}

#[tauri::command]
fn open_login_settings() {
    login::open_settings();
}

/// Liquid Glass: где сейчас панели (координаты окна). Пустой список — стёкла убрать
#[tauri::command]
fn glass_layout(window: WebviewWindow, panes: Vec<glass::Pane>) {
    let Ok(ptr) = window.ns_window() else { return };
    let ptr = ptr as usize;
    let _ = window.run_on_main_thread(move || glass::layout(ptr, &panes));
}

#[tauri::command]
fn glass_available() -> bool {
    glass::available()
}

// Интерфейс спрашивает при старте, виден ли он, чтобы не рисовать впустую
#[tauri::command]
fn window_visible(window: WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false)
}

// ---------- строка меню ----------

fn fmt_rate(b: f64) -> String {
    if b < 1024.0 {
        format!("{:.0}B", b)
    } else if b < 1024.0 * 1024.0 {
        format!("{:.0}K", b / 1024.0)
    } else if b < 1024.0 * 1024.0 * 1024.0 {
        format!("{:.1}M", b / 1024.0 / 1024.0)
    } else {
        format!("{:.1}G", b / 1024.0 / 1024.0 / 1024.0)
    }
}

fn tray_text(metric: &str, s: &Stats) -> String {
    match metric {
        "temp" => s.temp.map(|t| format!("{:.0}°", t)).unwrap_or("—°".into()),
        "ram" => format!("{:.0}%", s.mem_used as f64 / s.mem_total.max(1) as f64 * 100.0),
        "net" => format!("↓{} ↑{}", fmt_rate(s.net_rx), fmt_rate(s.net_tx)),
        "disk" => format!("R{} W{}", fmt_rate(s.disk_r), fmt_rate(s.disk_w)),
        _ => format!("{:.0}%", s.cpu),
    }
}

fn update_tray(app: &AppHandle, metric: &str, s: &Stats) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_title(Some(format!(" {}", tray_text(metric, s))));
    }
}

// ---------- настройки ----------

fn settings_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_prefs(app: &AppHandle) -> Prefs {
    migrate_old_settings(app);
    settings_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Prefs>(&t).ok())
        .unwrap_or_default()
        .sanitized()
}

// Приложение раньше называлось Neon Monitor (id app.neonmonitor.local) — переносим настройки
fn migrate_old_settings(app: &AppHandle) {
    let Some(new) = settings_path(app) else { return };
    if new.exists() {
        return;
    }
    let Some(old) = new.parent().and_then(|d| d.parent()).map(|d| d.join("app.neonmonitor.local/settings.json")) else { return };
    if old.exists() {
        if let Some(dir) = new.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::copy(old, new);
    }
}

fn save_prefs(app: &AppHandle, p: &Prefs) {
    let Some(path) = settings_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string_pretty(p) {
        let _ = std::fs::write(path, text);
    }
}

fn mini_height(rows: usize) -> f64 {
    let n = rows.max(1) as f64;
    MINI_PAD + n * MINI_ROW + (n - 1.0) * MINI_GAP
}

fn apply_prefs(app: &AppHandle, prefs: Prefs) -> Prefs {
    let state = app.state::<AppState>();
    *state.prefs.lock().unwrap() = prefs.clone();
    save_prefs(app, &prefs);
    if let Some(s) = state.history.lock().unwrap().back() {
        update_tray(app, &prefs.tray_metric, s);
    }
    if let Some(m) = app.get_webview_window("mini") {
        let _ = m.set_size(LogicalSize::new(MINI_W, mini_height(prefs.mini_metrics.len())));
    }
    let _ = app.emit("prefs", &prefs);
    prefs
}

// ---------- окна ----------

// Показ/скрытие + сообщение окну, чтобы оно останавливало анимацию, пока его не видно
fn set_visible(w: &WebviewWindow, visible: bool) {
    let _ = if visible { w.show() } else { w.hide() };
    let _ = w.emit_to(w.label(), "visible", visible);
    if w.label() == "mini" {
        trayhl::set(w.app_handle(), TRAY_ID, visible);
    }
}

fn show_settings(app: &AppHandle) {
    if let Some(m) = app.get_webview_window("mini") {
        set_visible(&m, false);
    }
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.center();
        set_visible(&w, true);
        let _ = w.set_focus();
    }
}

fn toggle_mini(app: &AppHandle, rect: tauri::Rect) {
    let Some(w) = app.get_webview_window("mini") else { return };
    if w.is_visible().unwrap_or(false) {
        set_visible(&w, false);
        return;
    }
    // Клик по иконке сначала снимает фокус с окна (и прячет его) — не открываем сразу обратно
    let state = app.state::<AppState>();
    if let Some(t) = *state.mini_hidden_at.lock().unwrap() {
        if t.elapsed() < Duration::from_millis(300) {
            return;
        }
    }
    let scale = w.scale_factor().unwrap_or(2.0);
    let p = rect.position.to_physical::<f64>(scale);
    let s = rect.size.to_physical::<f64>(scale);
    let ww = w.outer_size().map(|s| s.width as f64).unwrap_or(640.0);
    let _ = w.set_position(PhysicalPosition::new(
        p.x + s.width / 2.0 - ww / 2.0,
        p.y + s.height, // выше строки меню macOS окно не пускает — зазор задаёт верхний padding #mini
    ));
    set_visible(&w, true);
    let _ = w.set_focus();
}

// ---------- сбор метрик ----------

fn spawn_collector(app: AppHandle) {
    std::thread::spawn(move || {
        let mut sys = System::new().expect("sysinfo");
        let mut nets = Networks::new_with_refreshed_list().expect("sysinfo");
        let mut disks = Disks::new_with_refreshed_list().expect("sysinfo");
        let mut comps = Components::new_with_refreshed_list().expect("sysinfo");
        // Датчики температуры опрашивать дорого (~1 мс на датчик), поэтому один раз выбираем
        // только датчики процессора (на Apple Silicon — «tdie»), остальные не трогаем
        let valid = |t: Option<f32>| t.map_or(false, |t| t > 5.0 && t < 150.0);
        let mut temp_idx: Vec<usize> = comps
            .iter()
            .enumerate()
            .filter(|(_, c)| {
                let l = c.label().to_lowercase();
                (l.contains("tdie") || l.contains("cpu")) && valid(c.temperature())
            })
            .map(|(i, _)| i)
            .collect();
        if temp_idx.is_empty() {
            temp_idx = comps.iter().enumerate().filter(|(_, c)| valid(c.temperature())).map(|(i, _)| i).collect();
        }
        let mut temp: Option<f32> = None;
        // У дисков нужны только счётчики чтения/записи — без пересчёта места и списка дисков
        let disk_io = DiskRefreshKind::nothing().with_io_usage();
        sys.refresh_cpu_usage();
        let mut last = Instant::now();
        let mut tick: u64 = 0;

        if cfg!(debug_assertions) {
            for c in comps.iter() {
                println!("[sensor] {:<40} {:?}", c.label(), c.temperature());
            }
        }

        loop {
            std::thread::sleep(Duration::from_millis(POLL_MS));
            tick += 1;
            let dt = last.elapsed().as_secs_f64().max(0.001);
            last = Instant::now();

            sys.refresh_cpu_usage();
            sys.refresh_memory();
            nets.refresh(true);
            for d in &mut disks {
                d.refresh_specifics(disk_io);
            }
            // Температура меняется медленно — раз в 2 секунды достаточно
            if tick % 4 == 1 {
                let mut sum = 0.0;
                let mut n = 0;
                for (i, c) in comps.iter_mut().enumerate() {
                    if temp_idx.contains(&i) {
                        c.refresh();
                        if let Some(t) = c.temperature().filter(|t| *t > 5.0 && *t < 150.0) {
                            sum += t;
                            n += 1;
                        }
                    }
                }
                temp = if n > 0 { Some(sum / n as f32) } else { None };
            }

            let (rx, tx) = nets
                .iter()
                .filter(|(name, _)| !name.to_string_lossy().starts_with("lo"))
                .fold((0u64, 0u64), |a, (_, d)| (a.0 + d.received(), a.1 + d.transmitted()));

            // Несколько томов APFS сидят на одном физическом диске и отдают одинаковые
            // счётчики — считаем каждый уникальный набор один раз
            let mut seen = HashSet::new();
            let (dr, dw) = disks.iter().fold((0u64, 0u64), |a, d| {
                let u = d.usage();
                if seen.insert((u.total_read_bytes, u.total_written_bytes)) {
                    (a.0 + u.read_bytes, a.1 + u.written_bytes)
                } else {
                    a
                }
            });

            let s = Stats {
                t: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0),
                cpu: sys.global_cpu_usage(),
                cores: sys.cpus().iter().map(|c| c.usage()).collect(),
                temp,
                net_rx: rx as f64 / dt,
                net_tx: tx as f64 / dt,
                disk_r: dr as f64 / dt,
                disk_w: dw as f64 / dt,
                mem_used: sys.used_memory(),
                mem_total: sys.total_memory(),
            };

            if cfg!(debug_assertions) && tick % 4 == 0 {
                println!(
                    "[stats] cpu {:.1}% temp {:?} net ↓{} ↑{} disk R{} W{}",
                    s.cpu, s.temp, fmt_rate(s.net_rx), fmt_rate(s.net_tx),
                    fmt_rate(s.disk_r), fmt_rate(s.disk_w)
                );
            }

            let state = app.state::<AppState>();
            {
                let mut h = state.history.lock().unwrap();
                h.push_back(s.clone());
                while h.len() > HISTORY {
                    h.pop_front();
                }
            }
            let metric = state.prefs.lock().unwrap().tray_metric.clone();
            // Текст в строке меню обновляем раз в секунду — чтобы не мельтешил
            if tick % 2 == 0 {
                update_tray(&app, &metric, &s);
            }
            let _ = app.emit("stats", &s);
        }
    });
}

fn main() {
    let app = tauri::Builder::default()
        .manage(AppState {
            history: Mutex::new(VecDeque::with_capacity(HISTORY + 1)),
            prefs: Mutex::new(Prefs::default()),
            mini_hidden_at: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![history, get_prefs, set_prefs, window_visible, glass_layout, glass_available, login_status, set_login, open_login_settings])
        .setup(|app| {
            // Живём только в строке меню — без иконки в Dock
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            login::migrate_launch_agent(&app.config().identifier);

            let prefs = load_prefs(app.handle());
            *app.state::<AppState>().prefs.lock().unwrap() = prefs.clone();

            // Мини-окно под иконкой в строке меню
            WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html".into()))
                .title("Pulsar")
                .transparent(true) // окна «нет» — видны только парящие панели
                .shadow(false)
                .inner_size(MINI_W, mini_height(prefs.mini_metrics.len()))
                .resizable(false)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible(false)
                .build()?;

            // Окно настроек: заголовок прозрачный, кнопки окна лежат поверх содержимого
            let settings = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
                .title("Настройки — Pulsar")
                .inner_size(400.0, 730.0)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .theme(Some(tauri::Theme::Dark))
                .background_color(tauri::window::Color(7, 7, 26, 255))
                .visible(false);
            #[cfg(target_os = "macos")]
            let settings = settings
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
            settings.build()?;

            let menu = Menu::with_items(
                app,
                &[
                    &MenuItem::with_id(app, "settings", "Настройки…", true, Some("CmdOrCtrl+,"))?,
                    &PredefinedMenuItem::separator(app)?,
                    &MenuItem::with_id(app, "quit", "Выйти", true, Some("CmdOrCtrl+Q"))?,
                ],
            )?;

            TrayIconBuilder::with_id(TRAY_ID)
                .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .icon_as_template(true)
                .title(" …")
                .tooltip("Pulsar")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "settings" => show_settings(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        toggle_mini(tray.app_handle(), rect);
                    }
                })
                .build(app)?;

            spawn_collector(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| match (window.label(), event) {
            ("mini", WindowEvent::Focused(false)) => {
                if let Some(w) = window.app_handle().get_webview_window("mini") {
                    set_visible(&w, false);
                }
                *window.state::<AppState>().mini_hidden_at.lock().unwrap() = Some(Instant::now());
            }
            ("settings", WindowEvent::CloseRequested { api, .. }) => {
                // Закрытие настроек только прячет окно — приложение живёт в строке меню
                api.prevent_close();
                if let Some(w) = window.app_handle().get_webview_window("settings") {
                    set_visible(&w, false);
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to build app");

    app.run(|_, _| {});
}
