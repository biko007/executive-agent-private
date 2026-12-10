#!/usr/bin/env bash
# scripts/aus-deploy.sh — Timer-Skript aus dem zuletzt GRÜN ausgerollten Stand ausführen
# (Owner-Freigabe 10.12.2026, Punkt 6: „Timer-Skripte laufen aus dem deployten Stand, nicht aus der Arbeitskopie“).
#
# ANLASS: Am 10.12.2026 21:07 führte der Stundenlauf (WorkingDirectory = Arbeitskopie) einen noch nicht
# getesteten, nicht ausgerollten Zwischenstand aus — das Gate (deploy.sh: Build, Tests, Smoke) war umgangen.
#
# Ablauf:
#   1. Commit aus der Marke lesen, die NUR deploy.sh nach grünem Smoke schreibt
#      (~/.deploy-markers/.deploy-last-good-openclaw-gateway). deploy.sh selbst bleibt unverändert (C8).
#   2. Eigener git-Arbeitsbaum ~/.openclaw/deployed/executive-agent auf genau diesen Commit (detached).
#      Nur wenn er abweicht, wird umgestellt; flock gegen zwei Timer gleichzeitig.
#   3. node_modules als Verweis auf die Arbeitskopie (Abhängigkeiten ändern sich selten; npm ci läuft dort).
#   4. Im Arbeitsbaum das übergebene Kommando ausführen.
# Fail-closed: Marke fehlt/kaputt oder Arbeitsbaum verändert → Abbruch mit Exit 3, NIE Rückfall auf die Arbeitskopie.
#
# Nutzung (Unit): ExecStart=/bin/bash %h/…/executive-agent/scripts/aus-deploy.sh /home/biko/.bun/bin/bun scripts/x.ts [args]
# Rückweg: in der Unit wieder WorkingDirectory=<Arbeitskopie> und ExecStart ohne dieses Skript.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ZIEL="${OPENCLAW_DEPLOYED_DIR:-$HOME/.openclaw/deployed/executive-agent}"
MARKE="${OPENCLAW_DEPLOY_MARKER:-$HOME/.deploy-markers/.deploy-last-good-openclaw-gateway}"

abbruch() { echo "aus-deploy: $*" >&2; exit 3; }

[[ $# -ge 1 ]] || abbruch "kein Kommando"
[[ -r "$MARKE" ]] || abbruch "Marke $MARKE fehlt – noch kein grünes Deploy"
SHA="$(tr -d '[:space:]' < "$MARKE")"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || abbruch "Marke ungültig"
git -C "$REPO" cat-file -e "${SHA}^{commit}" 2>/dev/null || abbruch "Commit ${SHA:0:12} fehlt im Repo"

mkdir -p "$(dirname "$ZIEL")"
exec 9>"${ZIEL}.lock"
flock -w 120 9 || abbruch "Sperre nicht erhalten"

if [[ ! -e "$ZIEL/.git" ]]; then
  git -C "$REPO" worktree prune
  git -C "$REPO" worktree add --detach --quiet "$ZIEL" "$SHA" || abbruch "Arbeitsbaum nicht anlegbar"
fi
# Der ausgerollte Stand wird nie von Hand bearbeitet: Abweichung = Abbruch statt Überschreiben.
[[ -z "$(git -C "$ZIEL" status --porcelain --untracked-files=no)" ]] || abbruch "Arbeitsbaum $ZIEL verändert – bitte prüfen"
if [[ "$(git -C "$ZIEL" rev-parse HEAD)" != "$SHA" ]]; then
  git -C "$ZIEL" checkout --detach --quiet "$SHA" || abbruch "Umstellen auf ${SHA:0:12} fehlgeschlagen"
fi
[[ -L "$ZIEL/node_modules" || ! -e "$ZIEL/node_modules" ]] || abbruch "node_modules im Arbeitsbaum ist kein Verweis"
ln -sfn "$REPO/node_modules" "$ZIEL/node_modules"
flock -u 9

cd "$ZIEL"
export OPENCLAW_STAND="$SHA"
exec "$@"
