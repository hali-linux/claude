#!/bin/sh
# 컨테이너 진입점
#   web     : DB 마이그레이션 후 Next.js 웹 서버 실행
#   worker  : 수집 worker 실행
#   cli ... : 운영 CLI (예: cli create-admin --email admin@example.com)
#   demo-seed / demo-clear
set -e
cd /app
# 이미지에 사내 CA(deploy/container/ca-certs)가 들어 있으면 클라우드 API 호출에서도 신뢰한다
if [ -s /usr/local/share/mcc-extra-ca.pem ] && [ -z "${NODE_EXTRA_CA_CERTS:-}" ]; then
  export NODE_EXTRA_CA_CERTS=/usr/local/share/mcc-extra-ca.pem
fi
TSX="node_modules/.bin/tsx --conditions=react-server --tsconfig tsconfig.json"
case "${1:-web}" in
  web)
    # prisma migrate deploy 는 advisory lock 을 쓰므로 여러 번 동시에 실행돼도 안전하다
    node_modules/.bin/prisma migrate deploy
    # shellcheck disable=SC3028 # HOSTNAME 은 Containerfile 의 ENV 로 지정한다
    exec node node_modules/next/dist/bin/next start -H "${HOSTNAME:-0.0.0.0}" -p "${PORT:-3000}" ;;
  worker)
    exec $TSX src/worker/main.ts ;;
  cli)
    shift
    exec $TSX scripts/cli.ts "$@" ;;
  demo-seed)
    exec $TSX scripts/demo-seed.ts ;;
  demo-clear)
    exec $TSX scripts/demo-seed.ts --clear ;;
  *)
    exec "$@" ;;
esac
