#!/usr/bin/env bash
# 멀티클라우드 콘솔(MCC) Rocky Linux 8/9/10 설치 스크립트
#
#   sudo ./deploy/rocky/install.sh --domain console.example.com --admin-email admin@example.com
#
# 하는 일:
#   1) Node.js 22, PostgreSQL 16, nginx 설치 (dnf)
#   2) PostgreSQL 초기화 + mcc 데이터베이스/사용자 생성 (scram-sha-256, localhost 전용)
#   3) 시스템 사용자 mcc, /opt/mcc 릴리스 디렉터리, /etc/mcc/mcc.env(비밀값 자동 생성) 준비
#   4) 의존성 설치·빌드·DB 마이그레이션
#   5) systemd 서비스(mcc-web, mcc-worker, 일일 백업 타이머) 등록
#   6) nginx TLS 리버스 프록시(자체 서명 또는 Let's Encrypt), SELinux, firewalld 설정
#   7) 초기 관리자 계정 생성 (임시 비밀번호 출력)
#
# 다시 실행해도 안전합니다(기존 /etc/mcc/mcc.env 와 데이터는 유지).
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

SRC_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
DOMAIN=""
ADMIN_EMAIL=""
LE_EMAIL=""
DATABASE_URL_ARG=""
PORT="3000"
WITH_NGINX=1
WITH_FIREWALL=1
SKIP_PACKAGES=0

usage() {
  cat <<EOF
사용법: sudo $0 [옵션]

  --domain NAME          접속 주소(도메인 또는 IP). 기본: 이 서버의 기본 IP
  --admin-email EMAIL    초기 관리자 로그인 이메일. 기본: admin@example.com
  --letsencrypt EMAIL    Let's Encrypt 인증서 발급(도메인이 이 서버를 가리키고 80 포트가 열려 있어야 함)
  --database-url URL     외부 PostgreSQL 사용(로컬 PostgreSQL 설치 생략)
  --port PORT            내부 웹 서버 포트(127.0.0.1에만 바인딩). 기본: 3000
  --no-nginx             nginx/TLS 구성 생략(다른 프록시나 로드밸런서를 쓸 때)
  --no-firewall          firewalld 설정 생략
  --skip-packages        dnf 패키지 설치 생략(Node.js 22·PostgreSQL을 직접 설치한 경우)
  --source DIR           소스 경로. 기본: ${SRC_DIR}
  -h, --help             도움말
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:?}"; shift 2 ;;
    --admin-email) ADMIN_EMAIL="${2:?}"; shift 2 ;;
    --letsencrypt) LE_EMAIL="${2:?}"; shift 2 ;;
    --database-url) DATABASE_URL_ARG="${2:?}"; shift 2 ;;
    --port) PORT="${2:?}"; shift 2 ;;
    --no-nginx) WITH_NGINX=0; shift ;;
    --no-firewall) WITH_FIREWALL=0; shift ;;
    --skip-packages) SKIP_PACKAGES=1; shift ;;
    --source) SRC_DIR="$(cd "${2:?}" && pwd)"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) usage; die "알 수 없는 옵션: $1" ;;
  esac
done

trap 'die "설치 중 오류가 발생했습니다 (줄 ${LINENO}). 위 메시지를 확인한 뒤 다시 실행하세요."' ERR

require_root
detect_os
[[ "$PORT" =~ ^[0-9]+$ ]] && ((PORT > 0 && PORT < 65536)) || die "--port 값이 올바르지 않습니다."
if [[ -n "$LE_EMAIL" && $WITH_NGINX -eq 0 ]]; then die "--letsencrypt 는 --no-nginx 와 함께 쓸 수 없습니다."; fi

if [[ -z "$DOMAIN" ]]; then
  DOMAIN="$(ip -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)"
  DOMAIN="${DOMAIN:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
  DOMAIN="${DOMAIN:-localhost}"
fi
[[ "$DOMAIN" =~ ^[A-Za-z0-9.:-]+$ ]] || die "--domain 값이 올바르지 않습니다: $DOMAIN"
IS_IP=0
[[ "$DOMAIN" =~ ^[0-9.]+$ || "$DOMAIN" == *:* ]] && IS_IP=1
if [[ -n "$LE_EMAIL" && $IS_IP -eq 1 ]]; then die "Let's Encrypt 는 IP가 아닌 도메인이 필요합니다 (--domain)."; fi
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@example.com}"

echo "${C_BOLD}멀티클라우드 콘솔 설치${C_RESET} — ${PRETTY_NAME:-$OS_ID}"
info "접속 주소: ${DOMAIN}  /  소스: ${SRC_DIR}"

# ---------------------------------------------------------------------------
# 1) 패키지
# ---------------------------------------------------------------------------
install_packages() {
  step "패키지 설치 (dnf)"
  local pkgs=(nodejs npm openssl tar curl iproute policycoreutils-python-utils)
  [[ -z "$DATABASE_URL_ARG" ]] && pkgs+=(postgresql-server postgresql)
  [[ -n "$DATABASE_URL_ARG" ]] && pkgs+=(postgresql) # pg_dump(백업)용 클라이언트
  [[ $WITH_NGINX -eq 1 ]] && pkgs+=(nginx)

  if [[ "$OS_MAJOR" == "8" || "$OS_MAJOR" == "9" ]]; then
    # AppStream 모듈 스트림으로 Node.js 22 / PostgreSQL 16 선택
    dnf -y -q module reset nodejs postgresql >/dev/null 2>&1 || true
    dnf -y -q module enable nodejs:22 postgresql:16 || die "nodejs:22 / postgresql:16 모듈을 활성화하지 못했습니다. 'dnf update' 후 다시 시도하세요."
  fi
  # Rocky 10 은 기본 저장소에 Node.js 22, PostgreSQL 16 이 들어 있다
  dnf -y -q install "${pkgs[@]}"
  ok "설치: ${pkgs[*]}"
}

if [[ $SKIP_PACKAGES -eq 0 ]]; then install_packages; fi
check_node

# ---------------------------------------------------------------------------
# 2) 시스템 사용자 / 디렉터리
# ---------------------------------------------------------------------------
step "시스템 사용자와 디렉터리"
if ! id "$MCC_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$MCC_HOME" --no-create-home --shell /sbin/nologin --comment "Multicloud Console" "$MCC_USER"
  ok "사용자 생성: ${MCC_USER}"
fi
install -d -o root -g root -m 0755 "$MCC_HOME"
install -d -o "$MCC_USER" -g "$MCC_USER" -m 0755 "$MCC_RELEASES"
install -d -o "$MCC_USER" -g "$MCC_USER" -m 0700 "${MCC_HOME}/.npm"
install -d -o root -g "$MCC_USER" -m 0750 "$MCC_ETC"
install -d -o root -g root -m 0700 "$MCC_BACKUP_DIR"
ok "/opt/mcc, /etc/mcc, ${MCC_BACKUP_DIR}"

# ---------------------------------------------------------------------------
# 3) PostgreSQL
# ---------------------------------------------------------------------------
PGDATA="/var/lib/pgsql/data"
DB_PASSWORD=""
if [[ -f "$MCC_ENV" ]]; then
  # 재설치: 기존 비밀번호를 그대로 사용
  DB_PASSWORD="$(env_value DATABASE_URL | sed -nE 's#^postgres(ql)?://[^:/]+:([^@]+)@(127\.0\.0\.1|localhost)(:5432)?/mcc(\?.*)?$#\2#p')"
fi

setup_local_postgres() {
  step "PostgreSQL 설정"
  if [[ ! -f "${PGDATA}/PG_VERSION" ]]; then
    if command -v postgresql-setup >/dev/null; then
      postgresql-setup --initdb >/dev/null
    else
      runuser -u postgres -- initdb -D "$PGDATA" --auth-local=peer --auth-host=scram-sha-256 >/dev/null
    fi
    ok "데이터베이스 클러스터 초기화: ${PGDATA}"
  fi
  local hba="${PGDATA}/pg_hba.conf"
  if ! grep -q "mcc-managed" "$hba"; then
    # pg_hba 는 위에서부터 처음 일치하는 줄이 적용되므로 맨 앞에 추가한다 (localhost 전용, scram-sha-256)
    {
      echo "# mcc-managed: 멀티클라우드 콘솔 (설치 스크립트가 추가)"
      echo "host    mcc    mcc    127.0.0.1/32    scram-sha-256"
      echo "host    mcc    mcc    ::1/128         scram-sha-256"
      cat "$hba"
    } >"${hba}.mcc-tmp"
    cat "${hba}.mcc-tmp" >"$hba" # 소유자/권한/SELinux 레이블 유지
    rm -f "${hba}.mcc-tmp"
    ok "pg_hba.conf: mcc 사용자 localhost scram-sha-256 접속 허용"
  fi
  if has_systemd; then
    systemctl enable --now postgresql.service >/dev/null 2>&1
    systemctl reload postgresql.service
  else
    if ! runuser -u postgres -- pg_ctl -D "$PGDATA" status >/dev/null 2>&1; then
      runuser -u postgres -- pg_ctl -D "$PGDATA" -l /var/lib/pgsql/mcc-pg.log -w start >/dev/null
    else
      runuser -u postgres -- pg_ctl -D "$PGDATA" reload >/dev/null
    fi
  fi
  for _ in $(seq 1 30); do
    runuser -u postgres -- psql -qtAc "SELECT 1" >/dev/null 2>&1 && break
    sleep 1
  done

  [[ -n "$DB_PASSWORD" ]] || DB_PASSWORD="$(random_hex 24)"
  local psql=(runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qtA)
  if [[ "$("${psql[@]}" -c "SELECT 1 FROM pg_roles WHERE rolname='mcc'")" != "1" ]]; then
    "${psql[@]}" -c "CREATE ROLE mcc LOGIN"
  fi
  # 비밀번호는 16진수만 쓰므로 SQL 인용 문제가 없다. 명령행 노출을 피하려고 표준입력으로 전달.
  "${psql[@]}" <<<"SET password_encryption = 'scram-sha-256'; ALTER ROLE mcc WITH LOGIN PASSWORD '${DB_PASSWORD}';"
  if [[ "$("${psql[@]}" -c "SELECT 1 FROM pg_database WHERE datname='mcc'")" != "1" ]]; then
    runuser -u postgres -- createdb -O mcc -E UTF8 -T template0 mcc
    ok "데이터베이스 생성: mcc"
  fi
  ok "PostgreSQL 준비 완료 ($(runuser -u postgres -- psql -qtAc 'SHOW server_version'))"
}

if [[ -z "$DATABASE_URL_ARG" ]]; then
  setup_local_postgres
  DATABASE_URL_VALUE="postgresql://mcc:${DB_PASSWORD}@127.0.0.1:5432/mcc"
else
  DATABASE_URL_VALUE="$DATABASE_URL_ARG"
fi

# ---------------------------------------------------------------------------
# 4) 환경파일 (/etc/mcc/mcc.env)
# ---------------------------------------------------------------------------
step "환경 설정: ${MCC_ENV}"
if [[ "$WITH_NGINX" -eq 1 ]]; then
  APP_URL="https://${DOMAIN}"
  [[ "$DOMAIN" == *:* && ! "$DOMAIN" =~ ^\[ ]] && APP_URL="https://[${DOMAIN}]"
else
  APP_URL="http://${DOMAIN}:${PORT}"
fi

if [[ ! -f "$MCC_ENV" ]]; then
  umask 027
  cat >"$MCC_ENV" <<EOF
# 멀티클라우드 콘솔 환경 설정 — $(date '+%Y-%m-%d %H:%M') 설치 스크립트가 생성
# 값을 바꾼 뒤: sudo systemctl restart mcc-web mcc-worker
# 주의: ENCRYPTION_KEY 를 잃어버리면 저장된 클라우드 자격증명을 복호화할 수 없습니다. 안전한 곳에 따로 보관하세요.

DATABASE_URL="${DATABASE_URL_VALUE}"
AUTH_SECRET="$(random_b64 48)"
ENCRYPTION_KEY="$(random_b64 32)"
# 키 교체 시: 기존 키를 ENCRYPTION_KEY_PREVIOUS 로 옮기고 새 키를 넣은 뒤 'sudo mcc-cli rotate-key'
ENCRYPTION_KEY_PREVIOUS=""

# 사용자가 브라우저에서 접속하는 주소 (https 이면 보안 쿠키·HSTS 사용)
APP_URL="${APP_URL}"
# nginx 뒤에서 X-Forwarded-* 헤더를 신뢰
TRUST_PROXY="$([[ $WITH_NGINX -eq 1 ]] && echo true || echo false)"
SESSION_MAX_AGE_HOURS="12"
TZ="Asia/Seoul"

# 웹 서버 바인딩 (nginx 가 프록시)
MCC_BIND="127.0.0.1"
MCC_PORT="${PORT}"

# 비용: 기준 통화와 환율(1 단위 → 기준 통화)
COST_BASE_CURRENCY="USD"
FX_RATES="KRW=0.00069,EUR=1.08,JPY=0.0066"
COST_LOOKBACK_DAYS="90"
COST_REFRESH_DAYS="7"
COST_COLLECT_INTERVAL_HOURS="12"

# 수집 worker
WORKER_CONCURRENCY="2"
WORKER_POLL_INTERVAL_SEC="5"
CLOUD_HTTP_TIMEOUT_SEC="30"

# 보관 기간(일)
RESOURCE_RETENTION_DAYS="30"
JOB_RETENTION_DAYS="90"
AUDIT_RETENTION_DAYS="365"

# 알림 웹훅 (Slack Incoming Webhook 또는 임의 JSON 수신 URL)
ALERT_WEBHOOK_URL=""
ALERT_WEBHOOK_FORMAT="slack"

# 클라우드 API 를 사내 프록시로 나가야 하는 경우 (Node.js 22.21+ 에서 fetch/https 모두 적용)
#NODE_USE_ENV_PROXY="1"
#HTTPS_PROXY="http://proxy.example.com:3128"
#NO_PROXY="127.0.0.1,localhost"

# 백업 보관 일수 (mcc-backup.timer)
MCC_BACKUP_KEEP_DAYS="14"
EOF
  chown root:"$MCC_USER" "$MCC_ENV"
  chmod 0640 "$MCC_ENV"
  ok "비밀값(AUTH_SECRET, ENCRYPTION_KEY, DB 비밀번호)을 생성했습니다"
else
  chown root:"$MCC_USER" "$MCC_ENV"
  chmod 0640 "$MCC_ENV"
  ok "기존 환경파일 유지"
  if [[ -n "$DATABASE_URL_ARG" ]]; then warn "--database-url 은 무시되었습니다. 바꾸려면 ${MCC_ENV} 의 DATABASE_URL 을 직접 수정하세요."; fi
  PORT="$(env_value MCC_PORT)"
  PORT="${PORT:-3000}"
fi

# ---------------------------------------------------------------------------
# 5) 빌드 / 마이그레이션 / 서비스
# ---------------------------------------------------------------------------
build_release "$SRC_DIR"
migrate_db "$RELEASE_DIR"
activate_release "$RELEASE_DIR"

step "systemd 서비스 등록"
install_systemd_units "$MCC_APP"
restart_services
if has_systemd; then
  ok "mcc-web, mcc-worker 시작 / mcc-backup.timer 활성화"
  wait_healthy "$PORT" || true
fi

# ---------------------------------------------------------------------------
# 6) nginx + TLS + SELinux + firewalld
# ---------------------------------------------------------------------------
setup_nginx() {
  step "nginx 리버스 프록시 (HTTPS)"
  local cert key
  install -d -m 0755 /var/www/mcc-acme
  if [[ -f /etc/nginx/nginx.conf && ! -f /etc/nginx/nginx.conf.mcc-orig ]] && grep -q "default_server" /etc/nginx/nginx.conf; then
    cp -p /etc/nginx/nginx.conf /etc/nginx/nginx.conf.mcc-orig
    install -m 0644 "${MCC_APP}/deploy/rocky/nginx/nginx.conf" /etc/nginx/nginx.conf
    info "기본 server 블록을 제거한 nginx.conf 로 교체 (원본: nginx.conf.mcc-orig)"
  fi

  # 자체 서명 인증서 (Let's Encrypt 를 쓰지 않거나 발급 전 임시용)
  cert="/etc/pki/tls/certs/mcc-selfsigned.crt"
  key="/etc/pki/tls/private/mcc-selfsigned.key"
  if [[ ! -f "$cert" ]]; then
    local san="DNS:localhost,IP:127.0.0.1"
    if [[ $IS_IP -eq 1 ]]; then san="IP:${DOMAIN},${san}"; else san="DNS:${DOMAIN},${san}"; fi
    openssl req -x509 -nodes -newkey rsa:2048 -days 825 -subj "/CN=${DOMAIN}/O=Multicloud Console" \
      -addext "subjectAltName=${san}" -keyout "$key" -out "$cert" >/dev/null 2>&1
    chmod 0600 "$key"
    ok "자체 서명 인증서 생성 (825일): ${cert}"
  fi

  write_site() {
    local c="$1" k="$2" listen nginx_ver
    nginx_ver="$(nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9.]*\).*#\1#p')"
    if version_ge "${nginx_ver:-0}" "1.25.1"; then
      listen=$'    listen 443 ssl;\n    listen [::]:443 ssl;\n    http2 on;'
    else
      listen=$'    listen 443 ssl http2;\n    listen [::]:443 ssl http2;'
    fi
    local tpl
    tpl="$(<"${MCC_APP}/deploy/rocky/nginx/mcc.conf.template")"
    tpl="${tpl//__SERVER_NAME__/$([[ $IS_IP -eq 1 ]] && echo _ || echo "$DOMAIN")}"
    tpl="${tpl//__PORT__/$PORT}"
    tpl="${tpl//__CERT__/$c}"
    tpl="${tpl//__KEY__/$k}"
    tpl="${tpl//__LISTEN_SSL__/$listen}"
    printf '%s\n' "$tpl" >/etc/nginx/conf.d/mcc.conf
    install -m 0644 "${MCC_APP}/deploy/rocky/nginx/mcc-proxy.inc" /etc/nginx/conf.d/mcc-proxy.inc
  }

  # 이미 Let's Encrypt 인증서가 있으면 계속 사용
  if [[ $IS_IP -eq 0 && -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]]; then
    write_site "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" "/etc/letsencrypt/live/${DOMAIN}/privkey.pem"
  else
    write_site "$cert" "$key"
  fi

  # SELinux: nginx(httpd_t)가 127.0.0.1:PORT 로 프록시할 수 있게 허용
  if command -v getenforce >/dev/null && [[ "$(getenforce)" != "Disabled" ]]; then
    setsebool -P httpd_can_network_connect 1
    restorecon -R /var/www/mcc-acme /etc/pki/tls/certs/mcc-selfsigned.crt /etc/pki/tls/private/mcc-selfsigned.key /etc/nginx >/dev/null 2>&1 || true
    ok "SELinux: httpd_can_network_connect=on"
  fi

  nginx -t >/dev/null 2>&1 || { nginx -t; die "nginx 설정 검사 실패"; }
  if has_systemd; then
    systemctl enable nginx.service >/dev/null 2>&1
    systemctl restart nginx.service
  fi
  ok "nginx 설정: /etc/nginx/conf.d/mcc.conf"

  if [[ -n "$LE_EMAIL" ]]; then
    step "Let's Encrypt 인증서 발급"
    if ! command -v certbot >/dev/null; then
      dnf -y -q install epel-release && dnf -y -q install certbot || die "certbot 설치 실패 (EPEL 저장소 필요)"
    fi
    if certbot certonly --webroot -w /var/www/mcc-acme -d "$DOMAIN" --email "$LE_EMAIL" --agree-tos --non-interactive --keep-until-expiring \
      --deploy-hook "systemctl reload nginx"; then
      write_site "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" "/etc/letsencrypt/live/${DOMAIN}/privkey.pem"
      nginx -t >/dev/null 2>&1 && systemctl reload nginx
      systemctl enable --now certbot-renew.timer >/dev/null 2>&1 || true
      ok "Let's Encrypt 인증서 적용 (자동 갱신: certbot-renew.timer)"
    else
      warn "Let's Encrypt 발급에 실패해 자체 서명 인증서를 계속 사용합니다. DNS 와 80 포트를 확인한 뒤 install.sh 를 다시 실행하세요."
    fi
  fi
}

if [[ $WITH_NGINX -eq 1 ]]; then setup_nginx; fi

if [[ $WITH_FIREWALL -eq 1 ]] && command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
  step "방화벽 (firewalld)"
  if [[ $WITH_NGINX -eq 1 ]]; then
    firewall-cmd --permanent --add-service=http --add-service=https >/dev/null
  else
    warn "--no-nginx: 웹 서버는 127.0.0.1:${PORT} 에만 바인딩되어 있으므로 포트를 열지 않습니다."
  fi
  firewall-cmd --reload >/dev/null
  ok "http/https 허용"
fi

# ---------------------------------------------------------------------------
# 7) 초기 관리자
# ---------------------------------------------------------------------------
step "초기 관리자 계정"
ADMIN_OUT="$(/usr/local/bin/mcc-cli create-admin --email "$ADMIN_EMAIL" --if-no-users)" || die "관리자 생성 실패"
echo "$ADMIN_OUT" | sed 's/^/    /'
if ! grep -q "임시 비밀번호" <<<"$ADMIN_OUT"; then
  ADMIN_OUT=""
  info "비밀번호를 잊었다면: sudo mcc-cli reset-password --email <이메일>"
fi

trap - ERR
echo
echo "${C_GREEN}${C_BOLD}설치가 끝났습니다.${C_RESET}"
if [[ $WITH_NGINX -eq 1 ]]; then
  echo "  접속:        ${C_BOLD}${APP_URL}${C_RESET}"
  [[ -z "$LE_EMAIL" ]] && echo "               (자체 서명 인증서라 브라우저 경고가 표시됩니다. 공인 인증서: --letsencrypt <이메일>)"
else
  echo "  웹 서버:     127.0.0.1:${PORT} (앞단 프록시에서 이 주소로 연결하고, ${MCC_ENV} 의 APP_URL 을 실제 접속 주소로 바꾸세요)"
fi
if [[ -n "$ADMIN_OUT" ]]; then echo "  관리자:      ${ADMIN_EMAIL} (위 임시 비밀번호로 로그인 후 변경)"; fi
cat <<EOF
  설정 파일:   ${MCC_ENV}
  상태 확인:   sudo mcc-cli status   |   sudo systemctl status mcc-web mcc-worker
  로그:        sudo journalctl -u mcc-web -u mcc-worker -f
  데모 데이터: sudo mcc-cli demo-seed   (삭제: sudo mcc-cli demo-clear)
  업그레이드:  새 소스에서 sudo ./deploy/rocky/upgrade.sh
  백업:        매일 03:17 자동 (${MCC_BACKUP_DIR}), 수동: sudo mcc-cli backup
EOF
