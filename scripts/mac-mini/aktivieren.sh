#!/bin/bash
# mac-mini/aktivieren.sh — Weiche auf den Mac mini stellen (läuft auf dem VPS, nach einrichten.sh):
#   bash scripts/mac-mini/aktivieren.sh <tailscale-ip-des-mac-mini>
# Prüft: erreichbar, gleiches Modell (Digest) wie der VPS, gleiche Vektoren (Kosinus > 0,999).
# Dann HD_EMBED_URLS=<mac>,<vps> in env (Mac zuerst, VPS als Rückfall) und Gateway-Neustart.
# Gleiches Modell → der Index bleibt gültig, nichts wird neu eingelesen.
# Rückweg: Zeile HD_EMBED_URLS aus env entfernen (Sicherung env.bak-macmini-*), Gateway neu starten.
set -euo pipefail
IP="${1:?Tailscale-Adresse des Mac mini}"
MAC="http://$IP:11434"; VPS="http://127.0.0.1:11434"
ENV_DATEI="$HOME/.config/openclaw/env"
digest() { curl -fsS "$1/api/tags" | python3 -c "import json,sys;print(next(m['digest'] for m in json.load(sys.stdin)['models'] if m['name'].startswith('bge-m3')))"; }
D_MAC=$(digest "$MAC"); D_VPS=$(digest "$VPS")
echo "Digest Mac ${D_MAC:0:12}, VPS ${D_VPS:0:12}"
if [ "$D_MAC" != "$D_VPS" ]; then echo "Modell weicht ab — Weiche NICHT gestellt (sonst Neuindex nötig)"; exit 1; fi
python3 - "$MAC" "$VPS" <<'PY'
import json,sys,urllib.request,math
def e(u):
  r=urllib.request.urlopen(urllib.request.Request(u+'/api/embed',data=json.dumps({"model":"bge-m3","input":["Nebenkostenabrechnung N24 Heizung 2025"]}).encode()),timeout=60)
  return json.load(r)['embeddings'][0]
a,b=e(sys.argv[1]),e(sys.argv[2]); c=sum(x*y for x,y in zip(a,b))/math.sqrt(sum(x*x for x in a)*sum(y*y for y in b))
print(f"Kosinus Mac/VPS: {c:.5f}"); sys.exit(0 if c>0.999 else 1)
PY
cp -p "$ENV_DATEI" "$ENV_DATEI.bak-macmini-$(date +%Y%m%d-%H%M%S)"
grep -v '^HD_EMBED_URLS=' "$ENV_DATEI" > "$ENV_DATEI.neu"; echo "HD_EMBED_URLS=$MAC,$VPS" >> "$ENV_DATEI.neu"
chmod 600 "$ENV_DATEI.neu"; mv "$ENV_DATEI.neu" "$ENV_DATEI"
systemctl --user restart openclaw-gateway
echo "Weiche gestellt: Embeddings vom Mac mini, Rückfall VPS. Danach kann der VPS-Container hd-ollama auf --cpus 1 gesetzt werden."
