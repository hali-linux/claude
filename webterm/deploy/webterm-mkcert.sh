#!/usr/bin/env bash
# Create WebTerm's self-signed TLS certificate.
#
# Used by install.sh and, on the first boot of a machine made from an image
# (see prepare-image.sh), by webterm-firstboot.service, so that every copy
# of the image gets its own private key.  Installed as
# /opt/webterm/bin/webterm-mkcert.
set -Eeuo pipefail

CERT_FILE=/etc/pki/tls/certs/webterm.crt
KEY_FILE=/etc/pki/tls/private/webterm.key
SERVER_NAME=""
FORCE=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --name) SERVER_NAME=${2:?}; shift 2 ;;
        --cert) CERT_FILE=${2:?}; shift 2 ;;
        --key) KEY_FILE=${2:?}; shift 2 ;;
        --force) FORCE=1; shift ;;
        -h|--help)
            echo "사용법: $0 [--name 도메인|IP] [--cert FILE] [--key FILE] [--force]"
            echo "  인증서와 키가 이미 있으면 아무것도 하지 않습니다 (--force: 다시 만듦)."
            exit 0 ;;
        *) echo "알 수 없는 옵션: $1" >&2; exit 1 ;;
    esac
done

if [[ $FORCE -eq 0 && -s $CERT_FILE && -s $KEY_FILE ]]; then
    exit 0
fi
if [[ -z $SERVER_NAME ]]; then
    SERVER_NAME=$(hostname -f 2>/dev/null || hostname)
fi

is_ip() { [[ $1 =~ ^[0-9]+(\.[0-9]+){3}$ || $1 == *:* ]]; }
san="DNS:localhost,IP:127.0.0.1"
if is_ip "$SERVER_NAME"; then
    [[ $SERVER_NAME == 127.0.0.1 ]] || san="IP:$SERVER_NAME,$san"
else
    [[ $SERVER_NAME == localhost ]] || san="DNS:$SERVER_NAME,$san"
fi
for ip in $(hostname -I 2>/dev/null || true); do
    [[ $ip == "$SERVER_NAME" ]] || san="$san,IP:$ip"
done

install -d -m 0755 "$(dirname "$CERT_FILE")" "$(dirname "$KEY_FILE")"
(umask 077; openssl req -x509 -newkey rsa:3072 -sha256 -days 825 -nodes \
    -keyout "$KEY_FILE" -out "$CERT_FILE" -subj "/CN=$SERVER_NAME" \
    -addext "subjectAltName=$san" \
    -addext "keyUsage=critical,digitalSignature,keyEncipherment" \
    -addext "extendedKeyUsage=serverAuth" 2>/dev/null)
chmod 0644 "$CERT_FILE"
chmod 0600 "$KEY_FILE"
if command -v restorecon >/dev/null; then restorecon -F "$CERT_FILE" "$KEY_FILE" 2>/dev/null || true; fi
echo "자체 서명 인증서를 만들었습니다: $CERT_FILE (CN=$SERVER_NAME, $san)"
