#!/usr/bin/env bash
# Coloca o porteiro na frente do servidor de mensagens. Rode como root.
#   bash barezone-porteiro-instalar.sh            instala (se um teste falhar, volta tudo como estava)
#   bash barezone-porteiro-instalar.sh desfazer   volta a ser como antes
# Só troca uma linha do Caddyfile (a do /mqtt) e guarda uma cópia antes. Não mexe no BareNet, Baremon nem Mosquitto.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
CF=/etc/caddy/Caddyfile
ANTES='reverse_proxy 127.0.0.1:9001'
DEPOIS='reverse_proxy 127.0.0.1:9010'
PUBLICO="${PORTEIRO_PUBLICO:-wss://barezone.tech/mqtt}"
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
troca() { # troca $1 por $2 no Caddyfile, conferindo antes de recarregar
  local novo; novo="$(mktemp)"
  sed "s|$1\$|$2|" "$CF" > "$novo"
  if ! caddy validate --adapter caddyfile --config "$novo" >/dev/null 2>&1; then rm -f "$novo"; echo "❌ O Caddy não aceitou a mudança. Nada foi alterado."; return 1; fi
  cat "$novo" > "$CF"; rm -f "$novo"
  systemctl reload caddy
}
if [ "${1:-}" = desfazer ]; then
  if grep -q "$DEPOIS\$" "$CF"; then troca "$DEPOIS" "$ANTES"; fi
  systemctl disable --now barezone-porteiro 2>/dev/null || true
  echo "Desfeito: o Caddy voltou a falar direto com o servidor de mensagens."; exit 0
fi
NODE="$(readlink -f "$(command -v node)")"
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "Precisa do Node 22 ou mais novo."; exit 1; }
case "$NODE" in /root/*|/home/*) echo "O Node está numa pasta pessoal ($NODE)."; exit 1;; esac
[ "$(grep -cE "($ANTES|$DEPOIS)\$" "$CF")" = 1 ] || { echo "Não achei a linha do /mqtt no Caddyfile. Nada foi alterado."; exit 1; }
id barezone-porteiro >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin barezone-porteiro
install -d -m 755 /opt/barezone-porteiro
install -m 644 "$AQUI/barezone-porteiro.js" /opt/barezone-porteiro/barezone-porteiro.js
cat > /etc/systemd/system/barezone-porteiro.service <<S
[Unit]
Description=Porteiro do servidor de mensagens (bingo e cartas)
After=network-online.target mosquitto.service
Wants=network-online.target
[Service]
User=barezone-porteiro
ExecStart=$NODE /opt/barezone-porteiro/barezone-porteiro.js
Restart=always
RestartSec=2
LimitNOFILE=16384
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
MemoryMax=500M
[Install]
WantedBy=multi-user.target
S
systemctl daemon-reload
systemctl enable barezone-porteiro >/dev/null 2>&1
systemctl restart barezone-porteiro
sleep 2
echo "— Teste 1: por dentro do servidor"
if ! "$NODE" /opt/barezone-porteiro/barezone-porteiro.js testar ws://127.0.0.1:9010/mqtt; then
  echo "❌ Falhou. O Caddy não foi alterado e tudo continua como antes."; exit 1
fi
if grep -q "$ANTES\$" "$CF"; then
  COPIA="$CF.antes-porteiro-$(date +%Y%m%d-%H%M%S)"; cp -p "$CF" "$COPIA"; echo "Cópia guardada em $COPIA"
  troca "$ANTES" "$DEPOIS"
  sleep 3
fi
echo "— Teste 2: pela internet, como os jogadores"
if ! "$NODE" /opt/barezone-porteiro/barezone-porteiro.js testar "$PUBLICO"; then
  echo "❌ Falhou. Voltando como estava…"; troca "$DEPOIS" "$ANTES"; exit 1
fi
echo "✅ Pronto: o servidor de mensagens está fechado para estranhos."
