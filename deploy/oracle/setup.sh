#!/usr/bin/env bash
# One-command deploy on a fresh Ubuntu server (made for an Oracle Cloud Always Free VM, works on any Ubuntu box).
#
#   curl -fsSL https://raw.githubusercontent.com/csjames03/cedric-voice-agent/main/deploy/oracle/setup.sh | bash
#
# Re-run it any time to pull the latest code and redeploy. Your .env (Gemini key) is kept.
# Optional: SITE_ADDRESS=voice.example.com bash setup.sh   (your own domain, pointed at this server)
set -euo pipefail

REPO="${REPO:-https://github.com/csjames03/cedric-voice-agent.git}"
DIR="${DIR:-$HOME/cedric-voice-agent}"
COMPOSE="docker compose -f deploy/oracle/docker-compose.yml"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

step "Installing Docker (if needed)"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi
sudo systemctl enable --now docker >/dev/null

step "Opening ports 80 and 443 in the server's own firewall"
# Oracle's Ubuntu images ship iptables rules that reject everything except SSH.
for port in 80 443; do
  if ! sudo iptables -C INPUT -p tcp --dport "$port" -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null; then
    sudo iptables -I INPUT -p tcp --dport "$port" -m conntrack --ctstate NEW -j ACCEPT
  fi
done
if command -v netfilter-persistent >/dev/null 2>&1; then sudo netfilter-persistent save >/dev/null; fi

step "Getting the code"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  sudo apt-get install -y -qq git >/dev/null 2>&1 || true
  git clone "$REPO" "$DIR"
fi
cd "$DIR"

step "Settings"
if [ ! -f .env ]; then
  cp .env.example .env
  printf 'Paste your Gemini API key (input hidden): '
  read -rs key </dev/tty
  echo
  sed -i "s|^GEMINI_API_KEY=.*|GEMINI_API_KEY=${key}|" .env
  chmod 600 .env
else
  echo "Keeping the existing .env"
fi

if [ -z "${SITE_ADDRESS:-}" ]; then
  ip="$(curl -fsS https://api.ipify.org)"
  SITE_ADDRESS="${ip//./-}.sslip.io"   # free hostname that points at this IP
fi
echo "SITE_ADDRESS=${SITE_ADDRESS}" > deploy/oracle/.env
echo "Address: https://${SITE_ADDRESS}"

step "Building and starting (the first build takes a few minutes)"
sudo $COMPOSE up -d --build

step "Waiting for the app to answer"
for _ in $(seq 1 60); do
  if sudo $COMPOSE exec -T app node -e "fetch('http://localhost:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    printf '\n\033[1mLive at: https://%s\033[0m\n' "$SITE_ADDRESS"
    echo "Logs:    cd $DIR && sudo $COMPOSE logs -f app"
    exit 0
  fi
  sleep 5
done
echo "The app didn't report healthy yet. Check: cd $DIR && sudo $COMPOSE logs app"
exit 1
