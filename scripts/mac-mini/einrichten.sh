#!/bin/bash
# mac-mini/einrichten.sh — läuft AUF dem Mac mini (Konto „hansdampf“), von cc per SSH angestoßen:
#   ssh hansdampf@<tailscale-ip> 'bash -s' < scripts/mac-mini/einrichten.sh
# Voraussetzung: Owner-Handgriffe 1–5 (Probelauf-Report 15.12.2026): Konto, Energie, SSH, Tailscale.
#
# Richtet ein (nur Programme, keine Daten von Herrn Bickel):
#   - Ollama mit bge-m3 (dasselbe Modell wie heute auf dem VPS → gleicher Index, kein Neueinlesen)
#   - whisper.cpp mit large-v3-turbo als Dienst für Sprachnachrichten (Port 8178)
#   Beide hören NUR auf der Tailscale-Adresse, nicht im Heimnetz.
# Rückweg: launchctl bootout gui/$(id -u)/de.bikosoc.ollama bzw. …whisper; brew uninstall ollama whisper-cpp.
set -euo pipefail
TS_IP=$(/Applications/Tailscale.app/Contents/MacOS/Tailscale ip -4 2>/dev/null || tailscale ip -4)
test -n "$TS_IP"
command -v brew >/dev/null || { echo "Homebrew fehlt — einmalig: /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""; exit 2; }
brew install ollama whisper-cpp
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/hd-modelle"

cat > "$HOME/Library/LaunchAgents/de.bikosoc.ollama.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>de.bikosoc.ollama</string>
  <key>ProgramArguments</key><array><string>$(brew --prefix)/bin/ollama</string><string>serve</string></array>
  <key>EnvironmentVariables</key><dict><key>OLLAMA_HOST</key><string>$TS_IP:11434</string><key>OLLAMA_KEEP_ALIVE</key><string>24h</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)/de.bikosoc.ollama" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/de.bikosoc.ollama.plist"
sleep 3
OLLAMA_HOST="$TS_IP:11434" ollama pull bge-m3

M="$HOME/hd-modelle/ggml-large-v3-turbo.bin"
test -s "$M" || curl -fL -o "$M" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin
cat > "$HOME/Library/LaunchAgents/de.bikosoc.whisper.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>de.bikosoc.whisper</string>
  <key>ProgramArguments</key><array><string>$(brew --prefix)/bin/whisper-server</string><string>-m</string><string>$M</string>
    <string>--host</string><string>$TS_IP</string><string>--port</string><string>8178</string><string>-l</string><string>de</string></array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)/de.bikosoc.whisper" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/de.bikosoc.whisper.plist"
echo "Mac mini bereit: Ollama $TS_IP:11434 (bge-m3), Whisper $TS_IP:8178"
