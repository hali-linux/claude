#!/usr/bin/env bash
# Prepare this machine to be exported as a VM image (OVA etc.) and shared.
#
# Removes what must not be copied to other machines (SSH host keys,
# machine-id, WebTerm's TLS key, command history, logs, SSH authorized_keys),
# cleans caches, fills free disk space with zeros so that the exported image
# compresses well, and powers off.  Every copy of the image creates its own
# SSH host keys, machine-id and WebTerm certificate on its first boot.
set -Eeuo pipefail
shopt -s nullglob

HTTPD_CONF=/etc/httpd/conf.d/webterm.conf
DEFAULT_CERT=/etc/pki/tls/certs/webterm.crt
DEFAULT_KEY=/etc/pki/tls/private/webterm.key
FIRSTBOOT_UNIT=/etc/systemd/system/webterm-firstboot.service
MKCERT=/opt/webterm/bin/webterm-mkcert
ZERO_NAME=.webterm-zerofill

DRY_RUN=0
ASSUME_YES=0
ZERO_FILL=1
KEEP_AUTH_KEYS=0
POWEROFF=1

usage() {
    cat <<'EOF'
사용법: sudo ./deploy/prepare-image.sh [옵션]

가상 머신을 OVA 등으로 내보내 공유하기 직전에 실행합니다. 정리가 끝나면 전원을 끕니다.

  --dry-run               아무것도 바꾸지 않고 할 일만 보여 줌
  --yes                   확인 질문 없이 진행
  --no-zero-fill          빈 공간/스왑을 0 으로 채우지 않음 (빠르지만 이미지가 커짐)
  --keep-authorized-keys  SSH authorized_keys 를 지우지 않음
  --no-poweroff           끝나도 전원을 끄지 않음
  -h, --help              도움말
EOF
}

msg()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[경고]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[오류]\033[0m %s\n' "$*" >&2; exit 1; }
trap 'die "정리 중 오류가 발생했습니다 (line $LINENO)."' ERR

ZERO_FILES=()
trap 'rm -f "${ZERO_FILES[@]}"' EXIT

while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run) DRY_RUN=1; shift ;;
        --yes) ASSUME_YES=1; shift ;;
        --no-zero-fill) ZERO_FILL=0; shift ;;
        --keep-authorized-keys) KEEP_AUTH_KEYS=1; shift ;;
        --no-poweroff) POWEROFF=0; shift ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; die "알 수 없는 옵션: $1" ;;
    esac
done

# run CMD...: execute, or only print it with --dry-run.
run() {
    if [[ $DRY_RUN -eq 1 ]]; then
        printf '    [dry-run] %s\n' "$*"
    else
        "$@"
    fi
}

[[ $EUID -eq 0 ]] || die "root 권한으로 실행하세요: sudo $0"
[[ -f $HTTPD_CONF ]] || die "WebTerm 이 설치되어 있지 않습니다 ($HTTPD_CONF 없음). 먼저 ./deploy/install.sh 를 실행하세요."
if ! grep -Eq '^[[:space:]]*ServerAlias[[:space:]]+\*' "$HTTPD_CONF" \
   || [[ ! -f $FIRSTBOOT_UNIT || ! -x $MKCERT ]]; then
    die "WebTerm 설치가 예전 버전입니다. 이대로 내보내면 받은 사람의 IP 로 접속할 때 404 가 나고
       인증서도 새로 만들어지지 않습니다. 먼저 ./deploy/install.sh 를 다시 실행하세요."
fi
cert_file=$(sed -n -E 's/^[[:space:]]*SSLCertificateFile[[:space:]]+([^[:space:]]+).*/\1/p' "$HTTPD_CONF" | head -n 1)

# ------------------------------------------------------------------ confirm
cat <<EOF

이 머신을 이미지(OVA 등)로 내보내기 위해 정리합니다.

  - 삭제 후 첫 부팅 때 새로 생성: SSH 호스트 키, machine-id, WebTerm TLS 인증서
  - 삭제: 명령 기록(.bash_history 등), 로그, dnf 캐시, /tmp·/var/tmp, DHCP 임대 정보
EOF
if [[ $KEEP_AUTH_KEYS -eq 0 ]]; then
    echo "  - 삭제: SSH authorized_keys (root, /home/*) — 남겨 두면 그 키로 모든 복사본에 접속할 수 있습니다"
fi
if [[ $ZERO_FILL -eq 1 ]]; then
    echo "  - 빈 디스크 공간과 스왑을 0 으로 채움 (내보낸 이미지 크기를 줄임, 몇 분 걸림)"
    echo "    ※ 씬(thin) 디스크는 호스트 디스크 사용량이 가상 디스크 크기까지 잠시 늘어납니다."
fi
if [[ $POWEROFF -eq 1 ]]; then
    echo "  - 끝나면 전원을 끕니다. 다시 켜지 말고 그대로 내보내세요."
fi
if [[ $cert_file != "$DEFAULT_CERT" ]]; then
    echo
    warn "직접 지정한 인증서($cert_file)는 그대로 둡니다. 그 개인 키는 모든 복사본에 들어갑니다."
fi
cat <<'EOF'

  이 셸의 명령 기록이 종료 때 다시 저장되지 않도록, 실행 전에 "unset HISTFILE" 을 입력해 두세요.

EOF
if [[ $DRY_RUN -eq 0 && $ASSUME_YES -eq 0 ]]; then
    read -r -p "계속하려면 yes 를 입력하세요: " answer || answer=""
    [[ $answer == yes ]] || die "취소했습니다."
fi

# ------------------------------------------------------------ machine identity
if [[ $cert_file == "$DEFAULT_CERT" ]]; then
    msg "WebTerm TLS 인증서 삭제 → 첫 부팅 때 webterm-firstboot.service 가 새로 만듦"
    run systemctl enable webterm-firstboot.service
    run rm -f "$DEFAULT_CERT" "$DEFAULT_KEY"
fi

msg "SSH 호스트 키 삭제 → 첫 부팅 때 sshd-keygen 이 새로 만듦"
run rm -f /etc/ssh/ssh_host_*

msg "machine-id 비우기 → 첫 부팅 때 새로 만듦 (같은 네트워크에서 DHCP 주소가 겹치지 않도록)"
run truncate -s 0 /etc/machine-id
if [[ -f /var/lib/dbus/machine-id && ! -L /var/lib/dbus/machine-id ]]; then
    run rm -f /var/lib/dbus/machine-id
fi
run rm -f /var/lib/systemd/random-seed

msg "DHCP 임대 정보 삭제"
run rm -f /var/lib/NetworkManager/*.lease /var/lib/dhclient/*.lease*

# ---------------------------------------------------------- personal traces
msg "명령 기록 삭제"
for home in /root /home/*; do
    for name in .bash_history .lesshst .viminfo .python_history .wget-hsts .git-credentials .ssh/known_hosts; do
        if [[ -e $home/$name ]]; then run rm -f "$home/$name"; fi
    done
done

if [[ $KEEP_AUTH_KEYS -eq 0 ]]; then
    msg "SSH authorized_keys 삭제"
    for file in /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys; do
        run rm -f "$file"
    done
fi

msg "로그 정리"
run journalctl --rotate
run journalctl --vacuum-time=1s
mapfile -d '' rotated < <(find /var/log -type f \( -name '*.gz' -o -name '*.xz' -o -name '*.old' \
    -o -name '*.[0-9]' -o -name '*-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' \) -print0)
if [[ ${#rotated[@]} -gt 0 ]]; then run rm -f "${rotated[@]}"; fi
mapfile -d '' logs < <(find /var/log -type f ! -path '/var/log/journal/*' ! -size 0 -print0)
if [[ ${#logs[@]} -gt 0 ]]; then run truncate -s 0 "${logs[@]}"; fi

msg "dnf 캐시 삭제"
run dnf -q clean all
run rm -rf /var/cache/dnf/*

msg "/tmp, /var/tmp 비우기"
mapfile -d '' tmp_items < <(find /tmp /var/tmp -mindepth 1 -maxdepth 1 ! -name 'systemd-private-*' \
    ! -name '.*-unix' -print0)
if [[ ${#tmp_items[@]} -gt 0 ]]; then run rm -rf "${tmp_items[@]}"; fi

# ------------------------------------------------------------------ zero fill
if [[ $ZERO_FILL -eq 1 ]]; then
    declare -A seen=()
    while read -r source target; do
        [[ -z ${seen[$source]:-} ]] || continue
        seen[$source]=1
        file="${target%/}/$ZERO_NAME"
        msg "빈 공간을 0 으로 채우는 중: $target"
        if [[ $DRY_RUN -eq 1 ]]; then
            printf '    [dry-run] dd if=/dev/zero of=%s bs=1M (디스크가 찰 때까지) 후 삭제\n' "$file"
            continue
        fi
        ZERO_FILES+=("$file")
        # dd stops with "No space left on device": that is the point.
        dd if=/dev/zero of="$file" bs=1M status=progress || true
        sync
        rm -f "$file"
        sync
    done < <(findmnt -rn -t xfs,ext4,ext3,ext2 -o SOURCE,TARGET)

    while read -r dev type; do
        if [[ $type != partition ]]; then
            warn "스왑 파일 $dev 는 건너뜁니다."
            continue
        fi
        msg "스왑을 0 으로 채우는 중: $dev"
        uuid=$(blkid -s UUID -o value "$dev" || true)
        label=$(blkid -s LABEL -o value "$dev" || true)
        if [[ $DRY_RUN -eq 1 ]]; then
            printf '    [dry-run] swapoff %s; dd if=/dev/zero of=%s; mkswap -U %s; swapon %s\n' "$dev" "$dev" "$uuid" "$dev"
            continue
        fi
        if ! swapoff "$dev"; then
            warn "swapoff $dev 실패 (메모리 부족?) — 이 스왑은 건너뜁니다."
            continue
        fi
        dd if=/dev/zero of="$dev" bs=1M status=progress || true
        mkswap ${uuid:+-U "$uuid"} ${label:+-L "$label"} "$dev" >/dev/null
        swapon "$dev"
    done < <(swapon --show=NAME,TYPE --noheadings --raw)
fi

sync
msg "정리가 끝났습니다."
if [[ $POWEROFF -eq 1 ]]; then
    if [[ $DRY_RUN -eq 1 ]]; then
        printf '    [dry-run] systemctl poweroff\n'
    else
        echo "10초 뒤 전원을 끕니다 (취소: Ctrl+C). 전원이 꺼지면 다시 켜지 말고 이미지로 내보내세요."
        sleep 10
        systemctl poweroff
    fi
else
    echo "전원을 끄지 않았습니다. 다시 부팅하면 machine-id 등이 이 머신용으로 만들어지므로, 내보내기 전에 다시 켜지 마세요."
fi
