#!/usr/bin/env bash
# Instala o aviso do Número da sorte no servidor. Rode como root, com o bingo-avisos.js na mesma pasta.
# Não mexe no Caddy, no servidor de mensagens, no BareNet nem no Baremon. Pode rodar de novo.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE="$(readlink -f "$(command -v node)")"
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "Precisa do Node 22 ou mais novo."; exit 1; }
case "$NODE" in /root/*|/home/*) echo "O Node está numa pasta pessoal ($NODE); me avise antes de seguir."; exit 1;; esac
id bingo-avisos >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin bingo-avisos
install -d -m 755 /opt/bingo-avisos
install -m 644 "$AQUI/bingo-avisos.js" /opt/bingo-avisos/bingo-avisos.js
[ -s /etc/bingo-avisos.json ] || "$NODE" /opt/bingo-avisos/bingo-avisos.js configurar
chown root:bingo-avisos /etc/bingo-avisos.json
chmod 640 /etc/bingo-avisos.json
cat > /etc/systemd/system/bingo-avisos.service <<S
[Unit]
Description=Avisos do Numero da sorte no Telegram
After=network-online.target mosquitto.service
Wants=network-online.target
[Service]
User=bingo-avisos
ExecStart=$NODE /opt/bingo-avisos/bingo-avisos.js
Restart=always
RestartSec=10
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
MemoryMax=200M
[Install]
WantedBy=multi-user.target
S
systemctl daemon-reload
systemctl enable bingo-avisos
systemctl restart bingo-avisos
sleep 3
systemctl is-active bingo-avisos && journalctl -u bingo-avisos -n 5 --no-pager -o cat
