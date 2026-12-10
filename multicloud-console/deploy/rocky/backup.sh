#!/usr/bin/env bash
# 멀티클라우드 콘솔 DB 백업 (pg_dump custom 형식) — mcc-backup.timer 가 매일 실행
#   sudo /opt/mcc/app/deploy/rocky/backup.sh [--quiet]
#
# 주의: 백업에는 암호화된 클라우드 자격증명이 들어 있습니다. 복원하려면 같은 ENCRYPTION_KEY 가 필요하므로
#       /etc/mcc/mcc.env 도 함께(별도의 안전한 장소에) 보관하세요. 이 스크립트는 env 파일 사본도 같이 남깁니다.
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"
require_root

QUIET=0
[[ "${1:-}" == "--quiet" ]] && QUIET=1

load_env "$MCC_ENV"
KEEP_DAYS="${MCC_BACKUP_KEEP_DAYS:-14}"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || KEEP_DAYS=14
install -d -o root -g root -m 0700 "$MCC_BACKUP_DIR"

stamp="$(date +%Y%m%d-%H%M%S)"
out="${MCC_BACKUP_DIR}/mcc-${stamp}.dump"
umask 077
# 비밀번호가 프로세스 목록(ps)에 보이지 않도록 접속 정보는 PG* 환경변수로 전달
export_pg_env "$DATABASE_URL"
PGCONNECT_TIMEOUT=10 pg_dump --format=custom --no-owner --no-privileges --file="${out}.partial" || { rm -f "${out}.partial"; die "pg_dump 실패"; }
mv "${out}.partial" "$out"
cp -p "$MCC_ENV" "${MCC_BACKUP_DIR}/mcc-${stamp}.env"

# 보관 기간이 지난 백업 삭제
find "$MCC_BACKUP_DIR" -maxdepth 1 -type f \( -name 'mcc-*.dump' -o -name 'mcc-*.env' \) -mtime +"$KEEP_DAYS" -delete

size="$(du -h "$out" | cut -f1)"
if [[ $QUIET -eq 1 ]]; then
  echo "backup ok: ${out} (${size})"
else
  ok "백업 완료: ${out} (${size})"
  info "환경파일 사본: ${MCC_BACKUP_DIR}/mcc-${stamp}.env  — ENCRYPTION_KEY 가 들어 있으니 외부 보관 시 암호화하세요."
  info "보관: 최근 ${KEEP_DAYS}일 (MCC_BACKUP_KEEP_DAYS)"
fi
