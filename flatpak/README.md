# Flatpak (draft)

`io.github.mikeholp87.taskmanager.yml` is a draft manifest. It has not been built
yet, and it is not on Flathub. The app ID matches the Linux bundle identifier in
`src-tauri/tauri.linux.conf.json`.

Before the first build, generate the two offline source lists (see the header of
the manifest). `desktop-file-validate` and `appstreamcli validate` pass on the
desktop file and metainfo.

## Sandbox limits

Tasky is a system monitor, and a Flatpak sandbox hides most of the system it
monitors. These need decisions before submitting:

- **Processes.** The sandbox has its own PID namespace, so `/proc` lists only the
  app's own processes, and `kill`/`setpriority` cannot reach host processes. A
  working build needs a host bridge (`--talk-name=org.freedesktop.Flatpak` and
  `flatpak-spawn --host`) in the process engine and the control code. Flathub
  reviewers examine that permission closely.
- **Services and volumes.** `systemctl`, `lsblk` and `udisksctl` are run from
  `PATH`. They are not in the runtime, so they also need `flatpak-spawn --host`.
  `--system-talk-name=org.freedesktop.UDisks2` is already granted for volumes.
- **Startup programs.** The app reads and writes `~/.config/autostart`, which is
  the sandbox's own config directory. Real login items need the Background portal.
- **Sensors and hardware pages** read `/sys` and `/proc`, which show the host
  only partly.

Without those changes the app starts and draws, but shows only itself.
