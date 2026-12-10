#!/usr/bin/env bash
# deploy/container/.env 생성 (이미 있으면 그대로 둠)
set -euo pipefail
cd "$(dirname "$0")"
if [[ -f .env ]]; then
  echo ".env 가 이미 있습니다. 비밀값을 바꾸면 기존 자격증명을 복호화할 수 없으니 주의하세요."
  exit 0
fi
umask 077
cat > .env <<ENV
# 멀티클라우드 콘솔 컨테이너 설정 — $(date '+%Y-%m-%d') 생성
# ENCRYPTION_KEY 를 잃어버리면 저장된 클라우드 자격증명을 복호화할 수 없습니다. 안전하게 따로 보관하세요.
POSTGRES_PASSWORD=$(openssl rand -hex 24)
AUTH_SECRET=$(openssl rand -base64 48 | tr -d '\n')
ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')
ENCRYPTION_KEY_PREVIOUS=
APP_URL=${APP_URL:-http://localhost:3000}
TRUST_PROXY=false
TZ=Asia/Seoul
COST_BASE_CURRENCY=USD
FX_RATES=KRW=0.00069,EUR=1.08,JPY=0.0066
MCC_PORT=3000
ALERT_WEBHOOK_URL=
ENV
echo "✔ .env 생성 완료 (권한 600). APP_URL 을 실제 접속 주소로 바꾸세요."
