# shellcheck shell=bash disable=SC2034
# 멀티클라우드 콘솔(MCC) Rocky Linux 배포 스크립트 공용 함수.
# install.sh / upgrade.sh / backup.sh / mcc-cli 가 source 해서 사용한다.

MCC_USER="mcc"
MCC_HOME="/opt/mcc"
MCC_RELEASES="${MCC_HOME}/releases"
MCC_APP="${MCC_HOME}/app"            # 현재 릴리스를 가리키는 심볼릭 링크
MCC_ETC="/etc/mcc"
MCC_ENV="${MCC_ETC}/mcc.env"
MCC_BACKUP_DIR="/var/backups/mcc"
MCC_KEEP_RELEASES="${MCC_KEEP_RELEASES:-3}"
MCC_SYSTEMD_UNITS=(mcc-web.service mcc-worker.service mcc-backup.service mcc-backup.timer)

if [[ -t 1 ]]; then
  C_RESET=$'\e[0m' C_BOLD=$'\e[1m' C_GREEN=$'\e[32m' C_YELLOW=$'\e[33m' C_RED=$'\e[31m' C_BLUE=$'\e[34m'
else
  C_RESET="" C_BOLD="" C_GREEN="" C_YELLOW="" C_RED="" C_BLUE=""
fi

step() { echo "${C_BLUE}${C_BOLD}==>${C_RESET}${C_BOLD} $*${C_RESET}"; }
info() { echo "    $*"; }
ok()   { echo "${C_GREEN}  ✔${C_RESET} $*"; }
warn() { echo "${C_YELLOW}  !${C_RESET} $*" >&2; }
die()  { echo "${C_RED}  ✘ $*${C_RESET}" >&2; exit 1; }

require_root() {
  [[ ${EUID} -eq 0 ]] || die "root 권한이 필요합니다. sudo 로 실행해주세요."
}

# /etc/os-release 를 읽어 OS_ID, OS_MAJOR 를 설정한다. Rocky/RHEL/Alma/Oracle 8·9·10 지원.
detect_os() {
  [[ -r /etc/os-release ]] || die "/etc/os-release 를 찾을 수 없습니다."
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID="${ID:-unknown}"
  OS_MAJOR="${VERSION_ID%%.*}"
  case " ${ID:-} ${ID_LIKE:-} " in
    *" rhel "* | *" rocky "* | *" centos "* | *" fedora "*) ;;
    *) die "지원하지 않는 OS입니다: ${PRETTY_NAME:-$OS_ID} (Rocky Linux 8/9/10 필요)" ;;
  esac
  case "${OS_MAJOR}" in
    8 | 9 | 10) ;;
    *) die "지원하지 않는 버전입니다: ${PRETTY_NAME:-} (Rocky Linux 8/9/10 필요)" ;;
  esac
}

# 버전 비교: version_ge 22.12.0 22.3.1 → 참이면 0
version_ge() {
  [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

check_node() {
  command -v node >/dev/null || die "node 명령을 찾을 수 없습니다."
  local v
  v="$(node -p 'process.versions.node')"
  version_ge "$v" "22.12.0" || die "Node.js 22.12 이상이 필요합니다 (현재 ${v}). 'dnf module switch-to nodejs:22' 또는 NodeSource 저장소를 사용하세요."
  command -v npm >/dev/null || die "npm 명령을 찾을 수 없습니다 (dnf install npm)."
  ok "Node.js ${v}, npm $(npm -v)"
}

# 환경파일 로더: systemd EnvironmentFile 과 같은 규칙으로 KEY=VALUE 를 읽는다.
# 셸로 source 하지 않으므로 값 안의 $, `, 공백 등이 실행되거나 해석되지 않는다.
load_env() {
  local file="${1:-$MCC_ENV}" line key val
  [[ -r "$file" ]] || die "환경파일을 읽을 수 없습니다: $file"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      if [[ "$val" =~ ^\"(.*)\"$ ]]; then val="${BASH_REMATCH[1]}"; elif [[ "$val" =~ ^\'(.*)\'$ ]]; then val="${BASH_REMATCH[1]}"; fi
      export "$key=$val"
    fi
  done <"$file"
}

# 환경파일의 특정 값 읽기 (없으면 빈 문자열)
env_value() {
  local key="$1" file="${2:-$MCC_ENV}"
  [[ -r "$file" ]] || return 0
  (load_env "$file" >/dev/null 2>&1; printenv "$key" || true)
}

# mcc 사용자로 명령 실행 (환경파일을 읽은 상태로). 사용법: run_as_mcc <작업 디렉터리> <명령...>
# 비밀값을 명령행 인자로 넘기지 않도록(ps 노출 방지) 환경변수로 전달한다.
run_as_mcc() {
  local dir="$1"
  shift
  (
    load_env "$MCC_ENV"
    export HOME="$MCC_HOME" npm_config_cache="${MCC_HOME}/.npm" npm_config_update_notifier=false NEXT_TELEMETRY_DISABLED=1
    cd "$dir" || exit 1
    exec runuser -u "$MCC_USER" -- "$@"
  )
}

# 소스 디렉터리를 새 릴리스 디렉터리로 복사하고 의존성 설치 + 빌드한다. 결과 경로를 RELEASE_DIR 에 저장.
build_release() {
  local src="$1"
  [[ -f "${src}/package.json" && -f "${src}/prisma/schema.prisma" ]] || die "소스 경로가 올바르지 않습니다: ${src}"
  local name
  name="$(date +%Y%m%d-%H%M%S)"
  RELEASE_DIR="${MCC_RELEASES}/${name}"
  step "새 릴리스 빌드: ${RELEASE_DIR}"
  install -d -o "$MCC_USER" -g "$MCC_USER" -m 0755 "$RELEASE_DIR"
  # 소스 복사 (의존성·빌드 산출물·로컬 비밀파일 제외)
  tar -C "$src" --exclude=node_modules --exclude=.next --exclude=.git --exclude=src/generated \
    --exclude=.env --exclude=.env.local --exclude='.env.*.local' --exclude=coverage -cf - . | tar -C "$RELEASE_DIR" -xf -
  chown -R "$MCC_USER:$MCC_USER" "$RELEASE_DIR"

  info "의존성 설치 (npm ci) — 처음에는 몇 분 걸릴 수 있습니다"
  # 빌드에 devDependencies(TypeScript, Tailwind)가 필요하므로 NODE_ENV=production 이어도 함께 설치한다.
  run_as_mcc "$RELEASE_DIR" npm ci --include=dev --no-audit --no-fund --loglevel=error \
    || die "npm ci 실패. 인터넷(registry.npmjs.org, binaries.prisma.sh) 접근 또는 프록시 설정을 확인하세요."
  info "빌드 (next build)"
  run_as_mcc "$RELEASE_DIR" env NODE_ENV=production npm run build --silent || die "빌드 실패"
  ok "빌드 완료"
}

migrate_db() {
  local dir="$1"
  step "데이터베이스 마이그레이션"
  run_as_mcc "$dir" node_modules/.bin/prisma migrate deploy || die "마이그레이션 실패. DATABASE_URL 과 PostgreSQL 상태를 확인하세요."
  ok "마이그레이션 완료"
}

# app 심볼릭 링크를 새 릴리스로 원자적으로 교체하고, 오래된 릴리스를 정리한다.
activate_release() {
  local dir="$1"
  ln -sfn "$dir" "${MCC_APP}.new"
  mv -Tf "${MCC_APP}.new" "$MCC_APP"
  ok "현재 릴리스: $(readlink -f "$MCC_APP")"
  local current old
  current="$(readlink -f "$MCC_APP")"
  # 최신 MCC_KEEP_RELEASES 개만 남긴다 (현재 릴리스는 항상 유지)
  while read -r old; do
    [[ -n "$old" && "$old" != "$current" ]] || continue
    rm -rf -- "$old"
    info "오래된 릴리스 삭제: $(basename "$old")"
  done < <(find "$MCC_RELEASES" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +"$((MCC_KEEP_RELEASES + 1))")
}

install_systemd_units() {
  local dir="$1" unit
  install -d -m 0755 /etc/systemd/system /usr/local/bin
  for unit in "${MCC_SYSTEMD_UNITS[@]}"; do
    install -m 0644 "${dir}/deploy/rocky/systemd/${unit}" "/etc/systemd/system/${unit}"
  done
  install -m 0755 "${dir}/deploy/rocky/mcc-cli" /usr/local/bin/mcc-cli
  if has_systemd; then systemctl daemon-reload; fi
}

has_systemd() {
  [[ -d /run/systemd/system ]]
}

restart_services() {
  if ! has_systemd; then
    warn "systemd 가 실행 중이 아니어서 서비스를 시작하지 않았습니다 (컨테이너 환경?)."
    return 0
  fi
  systemctl enable mcc-web.service mcc-worker.service mcc-backup.timer >/dev/null 2>&1 || true
  systemctl restart mcc-web.service mcc-worker.service
  systemctl start mcc-backup.timer || true
}

# 웹 서버가 응답할 때까지 대기 (/api/health)
wait_healthy() {
  local port="${1:-$(env_value MCC_PORT)}"
  port="${port:-3000}"
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      ok "웹 서버 응답 확인 (127.0.0.1:${port})"
      return 0
    fi
    sleep 1
  done
  warn "웹 서버가 60초 안에 응답하지 않았습니다. 'journalctl -u mcc-web -n 100' 으로 로그를 확인하세요."
  return 1
}

random_hex() { openssl rand -hex "${1:-24}"; }
random_b64() { openssl rand -base64 "${1:-32}" | tr -d '\n'; }

# DATABASE_URL 을 libpq 환경변수(PGHOST 등)로 풀어서 export 한다.
# pg_dump/psql 에 URL 을 인자로 넘기면 비밀번호가 프로세스 목록(ps)에 보이므로 이 방식을 쓴다.
export_pg_env() {
  local url="${1:-$DATABASE_URL}" re='^postgres(ql)?://([^:@/]+)(:([^@]*))?@(\[[^]]+\]|[^:/?]+)(:([0-9]+))?/([^?]+)(\?(.*))?$'
  [[ "$url" =~ $re ]] || die "DATABASE_URL 형식을 해석할 수 없습니다 (postgresql://user:pass@host:port/db 형식 필요)."
  pct_decode() { local s="${1//+/ }"; printf '%b' "${s//%/\\x}"; }
  export PGUSER PGPASSWORD PGHOST PGPORT PGDATABASE
  PGUSER="$(pct_decode "${BASH_REMATCH[2]}")"
  PGPASSWORD="$(pct_decode "${BASH_REMATCH[4]}")"
  PGHOST="${BASH_REMATCH[5]#[}"
  PGHOST="${PGHOST%]}"
  PGPORT="${BASH_REMATCH[7]:-5432}"
  PGDATABASE="$(pct_decode "${BASH_REMATCH[8]}")"
  local query="${BASH_REMATCH[10]}" kv
  local -a params
  IFS='&' read -r -a params <<<"$query"
  for kv in "${params[@]}"; do
    case "$kv" in
      sslmode=*) export PGSSLMODE="${kv#sslmode=}" ;;
      sslrootcert=*) PGSSLROOTCERT="$(pct_decode "${kv#sslrootcert=}")" && export PGSSLROOTCERT ;;
    esac
  done
}
