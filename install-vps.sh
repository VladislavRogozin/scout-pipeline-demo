#!/bin/sh
set -eu

usage() { printf '%s\n' 'Usage: install-vps.sh SOURCE_DIRECTORY'; }
if [ "$#" -ne 1 ]; then usage; exit 2; fi
src=$1
dest=/opt/forza-pipeline
unit=/etc/systemd/system/forza-pipeline.service

[ "$(id -u)" -eq 0 ] || { printf '%s\n' 'Root session required for the service install.'; exit 1; }
node=$(command -v node)
case "$node" in /*) ;; *) printf '%s\n' 'Use an absolute Node.js system installation.'; exit 1 ;; esac
"$node" --check "$src/server.mjs"
test -s "$src/index.html"

if [ -e "$unit" ] || [ -e "$dest" ]; then
  printf '%s\n' 'A Forza installation already exists; inspect it before changing it.'
  exit 1
fi

install -d -m 0755 "$dest"
install -m 0644 "$src"/index.html "$src"/server.mjs "$dest"/
cat > "$unit" <<EOF
[Unit]
Description=Forza Capital scouting prototype
After=network.target

[Service]
Type=simple
DynamicUser=yes
StateDirectory=forza-pipeline
WorkingDirectory=$dest
Environment=SCOUT_PORT=18700
Environment=SCOUT_DATA_FILE=/var/lib/forza-pipeline/records.json
ExecStart=$node $dest/server.mjs
Restart=on-failure
RestartSec=4s
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
MemoryMax=128M

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl start forza-pipeline.service
for retry in 1 2 3 4 5; do
  if curl --max-time 2 --fail --silent http://127.0.0.1:18700/api/records; then
    printf '\n'
    systemctl enable forza-pipeline.service
    exit 0
  fi
  sleep 1
done
systemctl status forza-pipeline.service --no-pager
exit 1
