# Pulsar ✦
**English** · [Русский](README.ru.md)

A space-themed system monitor for the macOS menu bar. It's your Mac's onboard computer.

Pulsar lives in your menu bar. Choose what it shows there: CPU usage, temperature, memory, disk, or network. Click the icon to open a mini window. You only see floating instrument panels with live graphs. They sway in zero gravity against a twinkling star field. The Moon orbits behind the stack of panels, a small satellite circles the bottom panel, and comets and shooting stars sometimes pass by.

## Install

1. Download `Pulsar-…-macOS.zip` from [Releases](https://github.com/dembrr/pulsar/releases) and unzip it.
2. Drag **Pulsar.app** into the Applications folder.
3. Open the app. macOS will say it can't verify the developer because Apple hasn't notarized the app. Open **System Settings → Privacy & Security**, find the message about Pulsar near the bottom, and click **"Open Anyway"**. You only need to do this once.

Pulsar works on macOS 11 and later, on Apple Silicon and Intel. Liquid Glass requires macOS 26.

## Features

- **CPU** (overall and per-core usage), CPU **temperature** (Apple Silicon), **RAM**, **disk** (reads and writes), **network** (↓ ↑)
- A metric right in your menu bar
- The mini window below the icon shows only the graphs you choose and adjusts its height automatically
- **Settings** (right-click the icon → "Settings…"):
  - choose which graphs to show in the window and which metric to show in the menu bar;
  - **Liquid Glass**: real macOS 26 system glass behind the panels (`NSGlassEffectView`);
  - **floating panels**: let the instruments sway in zero gravity or keep them still;
  - **launch at login**: Pulsar adds itself to macOS Login Items (macOS 13+).
- Uses about 2% CPU and skips drawing the animation when the window is hidden
- No Dock icon

## Stack

[Tauri 2](https://tauri.app) · Rust ([sysinfo](https://crates.io/crates/sysinfo), [objc2](https://crates.io/crates/objc2)) · plain HTML/CSS/JS without bundlers or npm · Canvas 2D

## Build from source

You need macOS and [Rust](https://rustup.rs).

```sh
cd src-tauri
cargo run
```

To build `Pulsar.app` and install it in `/Applications`:

```sh
tools/bundle.sh                 # --universal — for Apple Silicon and Intel
```

`tools/make_icons.py` draws the icons (requires Pillow).

## Sibling app

[Quasar](https://github.com/dembrr/quasar) is a clipboard history app in the same style.
