#!/bin/bash
# Полный установщик для Linux (x64): пакет .deb (Ubuntu, Mint, Debian и производные).
# Использование: tools/linux/build.sh <папка-для-результата> <папка-с-моделью-vosk>
#   модель речи (vosk-model-small-ru-0.4.tar.gz, 40 МБ) в репозиторий не входит — её берут из установленной программы.
# Дальше программа обновляется сама из ветки release-linux.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
MODELS="$2"
VER=$(node -p "require('$ROOT/package.json').version")
EV=$(node -p "require('$ROOT/package.json').devDependencies.electron")
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/va-build"; mkdir -p "$CACHE"
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
NAME=voice-assistant

ZIP="$CACHE/electron-v$EV-linux-x64.zip"
[ -s "$ZIP" ] || curl -fsSL -o "$ZIP" "https://github.com/electron/electron/releases/download/v$EV/electron-v$EV-linux-x64.zip"

# --- программа: Electron + resources/app ---
APPDIR="$WORK/$NAME"
mkdir -p "$APPDIR"; (cd "$APPDIR" && unzip -q "$ZIP")
mv "$APPDIR/electron" "$APPDIR/$NAME"
rm -f "$APPDIR/resources/default_app.asar"
# переводы Chromium — только русский, украинский и английский (остальные ~40 МБ)
find "$APPDIR/locales" -name '*.pak' ! -name 'ru.pak' ! -name 'uk.pak' ! -name 'en-US.pak' -delete
A="$APPDIR/resources/app"; mkdir -p "$A"
cp "$ROOT/package.json" "$A/"
(cd "$ROOT" && tar --exclude='src/models' -cf - src avatars) | (cd "$A" && tar -xf -)
mkdir -p "$A/src/models"; cp "$MODELS"/*.tar.gz "$A/src/models/"
(cd "$A" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null)
rm -f "$A/package-lock.json"
# лишние для Linux готовые сборки (Windows/macOS)
find "$A/node_modules" -path '*/prebuilds/*' -maxdepth 4 -type d \( -name 'win32*' -o -name 'darwin*' \) -prune -exec rm -rf {} + 2>/dev/null || true

DESKTOP="[Desktop Entry]
Type=Application
Name=Голосовой помощник
Name[en]=Voice Assistant
Comment=Голосовой помощник: письма, программы, напоминания
Exec=$NAME %U
Icon=$NAME
Terminal=false
Categories=Utility;
StartupWMClass=voice-assistant
"

# --- .deb ---
D="$WORK/deb"; mkdir -p "$D/opt" "$D/usr/bin" "$D/usr/share/applications" "$D/usr/share/icons/hicolor/256x256/apps" "$D/DEBIAN"
cp -a "$APPDIR" "$D/opt/$NAME"
ln -s "/opt/$NAME/$NAME" "$D/usr/bin/$NAME"
printf '%s' "$DESKTOP" > "$D/usr/share/applications/$NAME.desktop"
cp "$ROOT/src/icon-win.png" "$D/usr/share/icons/hicolor/256x256/apps/$NAME.png"
SIZE=$(du -sk "$D/opt" | cut -f1)
cat > "$D/DEBIAN/control" <<CTL
Package: $NAME
Version: $VER
Section: utils
Priority: optional
Architecture: amd64
Installed-Size: $SIZE
Maintainer: bondspear2020-maker <bondspear2020@gmail.com>
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libgbm1, libxss1, libnotify4, xdg-utils
Recommends: wmctrl, libappindicator3-1 | libayatana-appindicator3-1
Description: Голосовой помощник (VoiceAssistant)
 Голосовой помощник для компьютера: письма, программы и папки, напоминания,
 локальная языковая модель и Claude. Обновляется сам из GitHub.
CTL
cat > "$D/DEBIAN/postinst" <<'PI'
#!/bin/sh
set -e
# песочница Chromium: без suid на chrome-sandbox Electron не стартует в Ubuntu 24.04+
chown root:root /opt/voice-assistant/chrome-sandbox 2>/dev/null || true
chmod 4755 /opt/voice-assistant/chrome-sandbox 2>/dev/null || true
command -v update-desktop-database >/dev/null && update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q /usr/share/icons/hicolor || true
exit 0
PI
chmod 755 "$D/DEBIAN/postinst"
dpkg-deb --build --root-owner-group -Zxz "$D" "$OUT/${NAME}_${VER}_amd64.deb" >/dev/null

ls -la "$OUT"
