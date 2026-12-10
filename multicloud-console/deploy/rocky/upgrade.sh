#!/usr/bin/env bash
# 멀티클라우드 콘솔 업그레이드 (무중단에 가깝게: 새 릴리스를 옆에서 빌드한 뒤 전환)
#
#   git pull   (또는 새 소스 압축 해제)
#   sudo ./deploy/rocky/upgrade.sh [--source DIR] [--no-backup]
#
# 순서: 새 릴리스 빌드(기존 서비스는 계속 동작) → DB 백업 → 마이그레이션 → 링크 전환 → 재시작 → 상태 확인
# 문제가 생기면: sudo mcc-cli rollback
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

SRC_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BACKUP=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --source) SRC_DIR="$(cd "${2:?}" && pwd)"; shift 2 ;;
    --no-backup) BACKUP=0; shift ;;
    -h | --help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "알 수 없는 옵션: $1" ;;
  esac
done

require_root
detect_os
[[ -f "$MCC_ENV" && -L "$MCC_APP" ]] || die "설치된 멀티클라우드 콘솔이 없습니다. 먼저 install.sh 를 실행하세요."
check_node

old="$(readlink -f "$MCC_APP")"
echo "${C_BOLD}멀티클라우드 콘솔 업그레이드${C_RESET}  현재: $(basename "$old")  소스: ${SRC_DIR}"

build_release "$SRC_DIR"

if [[ $BACKUP -eq 1 ]]; then
  step "업그레이드 전 DB 백업"
  "${SCRIPT_DIR}/backup.sh"
fi

migrate_db "$RELEASE_DIR"
activate_release "$RELEASE_DIR"

step "서비스 재시작"
install_systemd_units "$MCC_APP"
# nginx 공통 프록시 설정은 릴리스와 함께 갱신 (사이트 설정 mcc.conf 는 설치 시 값 유지)
if [[ -f /etc/nginx/conf.d/mcc-proxy.inc ]]; then
  install -m 0644 "${MCC_APP}/deploy/rocky/nginx/mcc-proxy.inc" /etc/nginx/conf.d/mcc-proxy.inc
  if nginx -t >/dev/null 2>&1 && has_systemd; then systemctl reload nginx; fi
fi
restart_services
if has_systemd && ! wait_healthy; then
  warn "새 릴리스가 정상 응답하지 않습니다. 되돌리려면: sudo mcc-cli rollback  (이전: $(basename "$old"))"
  exit 1
fi
ok "업그레이드 완료: $(basename "$old") → $(basename "$RELEASE_DIR")"
