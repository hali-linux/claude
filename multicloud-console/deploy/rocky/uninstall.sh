#!/usr/bin/env bash
# 멀티클라우드 콘솔 제거
#   sudo ./deploy/rocky/uninstall.sh            # 서비스·프로그램 제거 (DB, /etc/mcc, 백업은 유지)
#   sudo ./deploy/rocky/uninstall.sh --purge    # mcc 데이터베이스·설정·백업까지 모두 삭제
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"
require_root

PURGE=0
[[ "${1:-}" == "--purge" ]] && PURGE=1
msg="서비스와 /opt/mcc 를 제거합니다."
[[ $PURGE -eq 1 ]] && msg="서비스, /opt/mcc, mcc 데이터베이스, /etc/mcc, ${MCC_BACKUP_DIR} 를 모두 삭제합니다 (되돌릴 수 없음)."
read -r -p "  ${msg} 계속할까요? [y/N] " yn
[[ "$yn" =~ ^[Yy]$ ]] || exit 0

if has_systemd; then
  systemctl disable --now mcc-web.service mcc-worker.service mcc-backup.timer >/dev/null 2>&1 || true
fi
for unit in "${MCC_SYSTEMD_UNITS[@]}"; do rm -f "/etc/systemd/system/${unit}"; done
has_systemd && systemctl daemon-reload
rm -f /usr/local/bin/mcc-cli /etc/nginx/conf.d/mcc.conf /etc/nginx/conf.d/mcc-proxy.inc
if [[ -f /etc/nginx/nginx.conf.mcc-orig ]]; then mv -f /etc/nginx/nginx.conf.mcc-orig /etc/nginx/nginx.conf; fi
if has_systemd && systemctl is-active -q nginx; then systemctl reload nginx || true; fi
rm -rf "$MCC_HOME"
ok "프로그램 제거 완료"

if [[ $PURGE -eq 1 ]]; then
  if command -v psql >/dev/null && id postgres >/dev/null 2>&1; then
    runuser -u postgres -- psql -qc "DROP DATABASE IF EXISTS mcc" || true
    runuser -u postgres -- psql -qc "DROP ROLE IF EXISTS mcc" || true
  fi
  rm -rf "$MCC_ETC" "$MCC_BACKUP_DIR" /etc/pki/tls/certs/mcc-selfsigned.crt /etc/pki/tls/private/mcc-selfsigned.key
  userdel "$MCC_USER" 2>/dev/null || true
  ok "데이터·설정·백업 삭제 완료 (PostgreSQL/nginx/Node.js 패키지는 그대로 둠)"
else
  info "남은 것: mcc 데이터베이스, ${MCC_ETC}, ${MCC_BACKUP_DIR} (완전 삭제: --purge)"
fi
