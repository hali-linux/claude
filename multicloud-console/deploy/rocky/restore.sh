#!/usr/bin/env bash
# 멀티클라우드 콘솔 DB 복원
#   sudo mcc-cli restore /var/backups/mcc/mcc-20261210-031700.dump
#
# 현재 DB 내용을 백업 시점으로 덮어씁니다. 복원 전에 현재 상태를 자동으로 한 번 더 백업합니다.
# 자격증명을 쓰려면 백업 당시와 같은 ENCRYPTION_KEY 가 /etc/mcc/mcc.env 에 있어야 합니다
# (같은 이름의 .env 사본이 백업 폴더에 있습니다).
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"
require_root

file="${1:-}"
[[ -n "$file" && -f "$file" ]] || die "사용법: sudo mcc-cli restore <백업파일.dump>  (목록: ls ${MCC_BACKUP_DIR})"

load_env "$MCC_ENV"
envcopy="${file%.dump}.env"
if [[ -f "$envcopy" ]]; then
  cur_key="$(env_value ENCRYPTION_KEY)"
  old_key="$(env_value ENCRYPTION_KEY "$envcopy")"
  if [[ "$cur_key" != "$old_key" ]]; then
    warn "백업 당시의 ENCRYPTION_KEY 가 현재 값과 다릅니다. 복원 후 자격증명을 읽으려면 ${envcopy} 의 키를"
    warn "ENCRYPTION_KEY(또는 ENCRYPTION_KEY_PREVIOUS 후 'mcc-cli rotate-key')로 설정해야 합니다."
  fi
fi

read -r -p "  현재 데이터를 $(basename "$file") 시점으로 덮어씁니다. 계속할까요? [y/N] " yn
[[ "$yn" =~ ^[Yy]$ ]] || exit 0

step "현재 상태 백업"
"${SCRIPT_DIR}/backup.sh"

step "서비스 중지 → 복원"
if has_systemd; then systemctl stop mcc-worker mcc-web; fi
export_pg_env "$DATABASE_URL"
if pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --dbname="$PGDATABASE" "$file"; then
  ok "복원 완료"
else
  warn "복원 중 오류가 발생했습니다. 위 메시지를 확인하세요 (트랜잭션으로 실행되어 기존 데이터는 유지됨)."
fi
# 복원한 백업이 현재 코드보다 오래된 스키마일 수 있으므로 마이그레이션을 다시 적용
migrate_db "$MCC_APP"
restart_services
wait_healthy || true
