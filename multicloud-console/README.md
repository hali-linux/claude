# 멀티클라우드 콘솔 (MCC)

AWS, Azure, GCP를 **한 화면에서** 관리하는 웹 콘솔입니다. Rocky Linux 서버 한 대에 설치해 사내에서 운영하는 것을 목표로 합니다.

- **인벤토리**: 세 클라우드의 VM, 디스크, 스토리지, 네트워크, DB, 서버리스, 쿠버네티스를 주기적으로 수집해 한 곳에서 검색·필터·CSV로 내보내기
- **비용 분석**: 일별·월별 비용을 공급자, 계정, 프로젝트, 서비스, 리전별로 집계하고 기준 통화로 환산
- **예산과 알림**: 월 예산 임계치(예: 80%, 100%) 초과, 수집 실패, 자격증명 오류를 알림으로 만들고 Slack/Webhook으로 전송
- **VM 제어**: EC2, Azure VM, Compute Engine 시작·중지·재시작 (확인창 + 감사 로그)
- **운영 기능**: 역할 기반 권한(관리자/운영자/조회자), 감사 로그, 수집 작업 이력, 자동 백업

![대시보드](docs/images/dashboard.png)

> 설계는 오픈소스 [Cloudforet](https://github.com/cloudforet-io/cloudforet)의 구조(서비스 계정 → 수집기 플러그인 → 인벤토리/비용 → 예산·알림)를 참고했습니다. 코드와 화면은 새로 작성했으며, Cloudforet의 여러 마이크로서비스를 **서버 한 대에서 돌아가는 웹 + worker 두 개의 프로세스**로 단순화했습니다.

---

## 목차

1. [구성](#구성)
2. [Rocky Linux 설치](#rocky-linux-설치)
3. [클라우드 계정 연결 (필요 권한)](#클라우드-계정-연결-필요-권한)
4. [운영](#운영)
5. [컨테이너(Docker/Podman)로 실행](#컨테이너dockerpodman로-실행)
6. [환경 설정](#환경-설정)
7. [보안](#보안)
8. [개발](#개발)
9. [제한 사항](#제한-사항)

---

## 구성

```
            브라우저 (HTTPS)
                 │
          ┌──────▼──────┐
          │    nginx    │  TLS 종료, 요청 제한, 보안 헤더
          └──────┬──────┘
                 │ 127.0.0.1:3000
          ┌──────▼──────┐        ┌───────────────┐
          │   mcc-web   │◀──────▶│ PostgreSQL 16 │
          │  (Next.js)  │        │ (127.0.0.1)   │
          └─────────────┘        └───────▲───────┘
                                         │ 작업 큐 (SKIP LOCKED)
          ┌─────────────┐                │
          │ mcc-worker  │────────────────┘
          │ 수집·예약·   │──▶ AWS SDK / Azure ARM REST / Google Cloud REST
          │ 예산 평가    │
          └─────────────┘
```

| 이 콘솔 | Cloudforet 대응 | 설명 |
|---|---|---|
| 클라우드 계정 | identity · Service Account | AWS 계정 / Azure 구독 / GCP 프로젝트 단위로 등록 |
| 자격증명 암호화 저장 | secret | AES-256-GCM, 계정 ID를 AAD로 묶어 저장 |
| 커넥터(`src/cloud/*`) | inventory collector 플러그인 | 공급자별 리소스 수집 → 공통 형식으로 정규화 |
| 비용 수집 | cost-analysis data source | AWS Cost Explorer, Azure Cost Management, GCP BigQuery 결제 내보내기 |
| 예산 | cost-analysis Budget | 전체 / 프로젝트 / 계정 범위, 임계치 알림 |
| 알림 | alert-manager, notification | 중복 방지(dedupe), 자동 해결, Slack/JSON Webhook |
| 프로젝트 | identity · Project | 계정을 서비스·조직 단위로 묶음 |
| worker 작업 큐 | inventory scheduler / supervisor | PostgreSQL 기반 큐, 예약 수집, 재시도·정리 |

### 수집 대상

| 분류 | AWS | Azure | GCP |
|---|---|---|---|
| 컴퓨팅 | EC2 (시작/중지/재시작) | 가상 머신 (시작/중지(할당 해제)/재시작) | Compute Engine (시작/중지/재설정) |
| 스토리지 | EBS, S3 | 관리 디스크, 스토리지 계정 | Persistent Disk, Cloud Storage |
| 네트워크 | VPC, 보안 그룹 | VNet, NSG, 공용 IP | VPC 네트워크, 방화벽 규칙 |
| 데이터베이스 | RDS | SQL 서버, PostgreSQL/MySQL 유연한 서버 | Cloud SQL |
| 서버리스 | Lambda | App Service, Function App | Cloud Functions |
| 컨테이너 | EKS | AKS | GKE |
| 비용 | Cost Explorer (일별, 서비스×리전) | Cost Management Query (일별, 서비스×위치) | BigQuery 결제 내보내기 (일별, 크레딧 반영) |

수집 중 일부 리전이나 리소스 유형만 실패하면 작업은 **부분 성공**이 되고, 실패한 범위의 리소스는 삭제로 판단하지 않습니다. 성공한 범위에서 사라진 리소스만 "삭제됨"으로 표시하고, 보관 기간(기본 30일)이 지나면 정리합니다.

---

## Rocky Linux 설치

### 요구 사항

- Rocky Linux 8.10 / 9 / 10 (RHEL·AlmaLinux 같은 계열도 동작), x86_64 또는 aarch64
- 2 vCPU, 4 GB 메모리, 10 GB 디스크 이상 권장 (빌드에 메모리를 많이 씁니다)
- 설치 중 인터넷 접속: Rocky 저장소(dnf), `registry.npmjs.org`, `binaries.prisma.sh`
- 운영 중 접속: 사용하는 클라우드의 API 주소 (`*.amazonaws.com`, `login.microsoftonline.com`, `management.azure.com`, `oauth2.googleapis.com`, `*.googleapis.com`)

### 빠른 설치

```bash
sudo dnf -y install git
git clone <이 저장소 주소> mcc && cd mcc/multicloud-console
sudo ./deploy/rocky/install.sh --domain console.example.com --admin-email admin@example.com
```

설치가 끝나면 접속 주소와 **관리자 임시 비밀번호**가 출력됩니다. 첫 로그인 때 비밀번호를 바꾸게 됩니다.

공인 인증서를 쓰려면(도메인이 이 서버를 가리키고 80 포트가 열려 있어야 함):

```bash
sudo ./deploy/rocky/install.sh --domain console.example.com --letsencrypt ops@example.com
```

화면을 먼저 둘러보고 싶다면 데모 데이터를 넣을 수 있습니다(실제 클라우드는 호출하지 않음).

```bash
sudo mcc-cli demo-seed     # 삭제: sudo mcc-cli demo-clear
```

### 설치 스크립트가 하는 일

| 단계 | 내용 |
|---|---|
| 패키지 | Rocky 8/9: AppStream 모듈 `nodejs:22`, `postgresql:16` 활성화 후 설치 · Rocky 10: 기본 저장소의 Node.js 22, PostgreSQL 16 · nginx, openssl |
| PostgreSQL | `postgresql-setup --initdb`, `mcc` 사용자·DB 생성, `pg_hba.conf`에 localhost 전용 `scram-sha-256` 규칙 추가, 무작위 비밀번호 |
| 사용자·디렉터리 | 시스템 사용자 `mcc`(로그인 불가), `/opt/mcc/releases/<시각>`에 릴리스, `/opt/mcc/app` → 현재 릴리스 링크 |
| 설정 | `/etc/mcc/mcc.env` (root:mcc, 0640). `AUTH_SECRET`, `ENCRYPTION_KEY`, DB 비밀번호 자동 생성. 다시 실행해도 덮어쓰지 않음 |
| 빌드 | `npm ci` → `next build` → `prisma migrate deploy` |
| 서비스 | systemd `mcc-web`, `mcc-worker`, `mcc-backup.timer`(매일 03:17) — 보안 옵션(ProtectSystem=strict 등) 적용 |
| nginx | HTTP→HTTPS 리다이렉트, TLS 1.2/1.3, API 요청 제한, 스트리밍을 위한 버퍼링 해제. 기본 server 블록이 있는 `nginx.conf`는 `nginx.conf.mcc-orig`로 보관 후 교체 |
| 인증서 | 기본은 자체 서명(825일, `/etc/pki/tls/certs/mcc-selfsigned.crt`), `--letsencrypt` 지정 시 certbot(EPEL) 발급 + 자동 갱신 |
| SELinux | Enforcing 그대로 사용. `httpd_can_network_connect=on`(nginx → 127.0.0.1:3000 프록시 허용) |
| 방화벽 | firewalld가 켜져 있으면 http/https 허용 |
| 관리자 | 사용자가 한 명도 없을 때만 초기 관리자 생성 |

### 설치 옵션

```
--domain NAME          접속 주소(도메인 또는 IP). 기본: 서버의 기본 IP
--admin-email EMAIL    초기 관리자 로그인 이메일. 기본: admin@example.com
--letsencrypt EMAIL    Let's Encrypt 인증서 발급
--database-url URL     외부 PostgreSQL 사용(로컬 PostgreSQL 설치 생략)
--port PORT            내부 웹 서버 포트(127.0.0.1에만 바인딩). 기본: 3000
--no-nginx             nginx/TLS 구성 생략(L4/L7 로드밸런서나 기존 프록시 사용 시)
--no-firewall          firewalld 설정 생략
--skip-packages        dnf 설치 생략(Node.js 22.12+와 PostgreSQL을 직접 준비한 경우)
```

### 설치 위치

| 경로 | 내용 |
|---|---|
| `/opt/mcc/app` | 현재 릴리스(심볼릭 링크). 최근 3개 릴리스를 `/opt/mcc/releases`에 보관 |
| `/etc/mcc/mcc.env` | 환경 설정과 비밀값 |
| `/etc/systemd/system/mcc-*.service` | 서비스 유닛 |
| `/etc/nginx/conf.d/mcc.conf` | nginx 사이트 설정 |
| `/var/backups/mcc` | DB 백업(`.dump`)과 환경파일 사본(`.env`) |
| `/usr/local/bin/mcc-cli` | 운영 명령 |
| 로그 | journald (`journalctl -u mcc-web -u mcc-worker`) |

### 폐쇄망(사내 프록시) 환경

- 설치 시: `sudo -E env HTTPS_PROXY=http://proxy:3128 ./deploy/rocky/install.sh ...` 처럼 프록시를 넘기고, dnf는 `/etc/dnf/dnf.conf`의 `proxy=` 설정을 사용합니다.
- SSL 검사 프록시라면 사내 CA를 `/etc/pki/ca-trust/source/anchors/`에 넣고 `update-ca-trust` 후 `NODE_EXTRA_CA_CERTS=/etc/pki/tls/certs/ca-bundle.crt`를 함께 넘기세요.
- 운영 중 클라우드 API를 프록시로 보내려면 `/etc/mcc/mcc.env`에서 `NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY=...`의 주석을 풀고 재시작합니다(Node.js 22.21 이상).
- Prisma 엔진 다운로드(`binaries.prisma.sh`)를 막아 둔 환경이라면 미러를 `PRISMA_ENGINES_MIRROR`로 지정합니다.

---

## 클라우드 계정 연결 (필요 권한)

**클라우드 계정 → 계정 등록**에서 공급자를 고르고 자격증명을 넣으면, 저장 즉시 연결 테스트를 하고 첫 수집을 예약합니다. 입력한 계정 ID와 실제 자격증명의 계정이 다르면 오류로 표시합니다. 인벤토리는 읽기 전용 권한만 있으면 되고, VM 제어 권한은 선택입니다.

### AWS

장기 Access Key 대신 **IAM Role**을 권장합니다. 콘솔 서버가 EC2라면 Access Key를 비워두고 Instance Profile을 쓰거나, 여러 계정은 Role ARN(AssumeRole)으로 연결하세요.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "MccInventory",
      "Effect": "Allow",
      "Action": [
        "sts:GetCallerIdentity",
        "ec2:DescribeRegions", "ec2:DescribeInstances", "ec2:DescribeVolumes",
        "ec2:DescribeVpcs", "ec2:DescribeSecurityGroups",
        "s3:ListAllMyBuckets", "rds:DescribeDBInstances", "lambda:ListFunctions",
        "eks:ListClusters", "eks:DescribeCluster"
      ],
      "Resource": "*"
    },
    { "Sid": "MccCost", "Effect": "Allow", "Action": "ce:GetCostAndUsage", "Resource": "*" },
    {
      "Sid": "MccVmControlOptional",
      "Effect": "Allow",
      "Action": ["ec2:StartInstances", "ec2:StopInstances", "ec2:RebootInstances"],
      "Resource": "*"
    }
  ]
}
```

- Cost Explorer는 관리(Payer) 계정에서 켜져 있어야 하고, 연결 계정(Linked Account) 기준으로 걸러서 가져옵니다. 요청마다 0.01 USD가 과금되므로 비용 수집 주기 기본값은 12시간입니다.
- 수집 리전을 고르지 않으면 계정에서 사용 설정된 모든 리전을 조회합니다.

### Azure

Microsoft Entra ID에서 앱을 등록하고 클라이언트 시크릿을 만든 뒤, 구독 범위에 역할을 할당합니다.

```bash
az ad sp create-for-rbac --name mcc-reader --role Reader --scopes /subscriptions/<구독ID>
az role assignment create --assignee <appId> --role "Cost Management Reader" --scope /subscriptions/<구독ID>
# VM 제어(선택)
az role assignment create --assignee <appId> --role "Virtual Machine Contributor" --scope /subscriptions/<구독ID>
```

등록 화면에 **테넌트 ID, 클라이언트(앱) ID, 클라이언트 시크릿 값, 구독 ID**를 넣습니다. 중지는 과금이 멈추는 **할당 해제(deallocate)**로 동작합니다.

### GCP

```bash
PROJECT=my-project-id
gcloud iam service-accounts create mcc-reader --project $PROJECT
SA=mcc-reader@$PROJECT.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$SA --role roles/viewer
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$SA --role roles/bigquery.jobUser
# VM 제어(선택)
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$SA --role roles/compute.instanceAdmin.v1
gcloud services enable compute.googleapis.com storage.googleapis.com sqladmin.googleapis.com \
  cloudfunctions.googleapis.com container.googleapis.com bigquery.googleapis.com --project $PROJECT
gcloud iam service-accounts keys create mcc-key.json --iam-account $SA
```

GCP에는 비용 조회 API가 없으므로 **Cloud Billing → BigQuery 내보내기(표준 사용량 비용)**를 켜고, 내보내기 데이터셋에 서비스 계정의 `roles/bigquery.dataViewer`를 부여한 뒤 등록 화면의 "결제 내보내기 테이블"에 `프로젝트.데이터셋.gcp_billing_export_v1_XXXXXX`를 입력합니다. 비워두면 인벤토리만 수집합니다.

---

## 운영

```bash
sudo mcc-cli status                    # 서비스·worker·계정·리소스 현황
sudo mcc-cli logs [web|worker]         # 실시간 로그
sudo mcc-cli restart                   # 웹·worker 재시작
sudo mcc-cli collect --account 운영-AWS # 지금 수집
sudo mcc-cli create-user --email ops@example.com --role OPERATOR
sudo mcc-cli reset-password --email admin@example.com   # 임시 비밀번호 발급, 다음 로그인 때 변경 강제
sudo mcc-cli help
```

### 역할

| 기능 | 관리자 | 운영자 | 조회자 |
|---|:-:|:-:|:-:|
| 대시보드·인벤토리·비용·예산·알림 조회 | ✅ | ✅ | ✅ |
| 지금 수집, 연결 테스트 | ✅ | ✅ | |
| VM 시작·중지·재시작 | ✅ | ✅ | |
| 알림 확인·해결 | ✅ | ✅ | |
| 클라우드 계정·자격증명, 프로젝트, 예산 관리 | ✅ | | |
| 사용자 관리, 감사 로그 | ✅ | | |

마지막 관리자는 강등·비활성화·삭제할 수 없습니다.

### 업그레이드와 되돌리기

```bash
cd mcc && git pull
sudo ./multicloud-console/deploy/rocky/upgrade.sh
```

새 릴리스를 옆 디렉터리에서 빌드하는 동안 기존 서비스는 계속 동작합니다. 빌드가 끝나면 DB를 백업하고 마이그레이션한 뒤 링크를 바꿔 재시작합니다. 새 버전이 응답하지 않으면 `sudo mcc-cli rollback`으로 직전 릴리스로 돌아갑니다(DB 마이그레이션은 되돌리지 않으므로 필요하면 백업을 복원하세요).

### 백업과 복원

- 매일 03:17에 `pg_dump`로 `/var/backups/mcc/mcc-<시각>.dump`를 만들고 14일 보관합니다(`MCC_BACKUP_KEEP_DAYS`).
- 같은 이름의 `.env` 사본도 남깁니다. **`ENCRYPTION_KEY` 없이는 DB 백업 안의 클라우드 자격증명을 복호화할 수 없으니** 백업을 외부로 옮길 때 env 사본도 암호화해서 함께 보관하세요.

```bash
sudo mcc-cli backup
sudo mcc-cli restore /var/backups/mcc/mcc-20261210-031700.dump
```

### 암호화 키 교체

1. `/etc/mcc/mcc.env`에서 기존 `ENCRYPTION_KEY` 값을 `ENCRYPTION_KEY_PREVIOUS`로 옮기고, 새 키(`openssl rand -base64 32`)를 `ENCRYPTION_KEY`에 넣습니다.
2. `sudo mcc-cli restart && sudo mcc-cli rotate-key`
3. 완료 메시지를 확인한 뒤 `ENCRYPTION_KEY_PREVIOUS`를 비우고 다시 재시작합니다.

### 제거

```bash
sudo ./deploy/rocky/uninstall.sh          # 프로그램 제거 (DB·설정·백업 유지)
sudo ./deploy/rocky/uninstall.sh --purge  # 모두 삭제
```

---

## 컨테이너(Docker/Podman)로 실행

Docker Compose나 Rocky Linux의 Podman으로도 실행할 수 있습니다. 한 이미지로 웹과 worker를 띄우고, 웹 컨테이너가 시작할 때 DB 마이그레이션을 적용합니다. 아래 명령의 `docker compose`는 `podman compose`로 바꿔 써도 됩니다.

```bash
cd multicloud-console/deploy/container
./init-env.sh                       # .env 생성 (비밀값 자동 생성, 권한 600)
docker compose up -d --build
docker compose exec web mcc-entrypoint cli create-admin --email admin@example.com   # 임시 비밀번호 출력
docker compose exec web mcc-entrypoint demo-seed   # 선택
```

- 웹은 `127.0.0.1:3000`에만 열립니다. 외부 접속은 호스트의 nginx 등에서 TLS로 받아 프록시하고, `.env`의 `APP_URL`을 실제 주소로, `TRUST_PROXY=true`로 바꾸세요.
- DB 데이터는 `pgdata` 볼륨에 저장됩니다. `docker compose down`은 데이터를 남기지만 **`down -v`는 볼륨까지 지웁니다.**
- 컨테이너는 root가 아닌 `node` 사용자로 실행되고, 비정상 종료 시 자동으로 다시 시작합니다. worker는 종료 신호를 받으면 진행 중인 수집을 마치고 끝납니다(최대 10분).
- 웹 시작 로그의 `prisma:warn Prisma failed to detect the libssl/openssl version` 경고는 마이그레이션 도구가 내는 것으로, 마이그레이션은 정상 적용됩니다.

### 운영 명령

```bash
docker compose ps                         # web 이 (healthy) 면 정상
docker compose logs -f web worker         # 로그
docker compose exec web mcc-entrypoint cli reset-password --email admin@example.com
docker compose exec web mcc-entrypoint cli collect --account 운영-AWS
```

### 업그레이드

```bash
git pull
docker compose up -d --build      # 새 이미지로 교체, 웹 시작 시 마이그레이션 자동 적용
```

업그레이드 전에 아래 방법으로 백업해 두세요.

### 백업과 복원

```bash
# 백업
docker compose exec -T db pg_dump -U mcc -Fc mcc > mcc-$(date +%Y%m%d-%H%M).dump

# 복원 (현재 데이터를 백업 시점으로 되돌림)
docker compose stop web worker
docker compose exec -T db pg_restore -U mcc -d mcc --clean --if-exists --single-transaction --no-owner < mcc-20261211-0300.dump
docker compose start web worker
```

클라우드 자격증명은 `.env`의 `ENCRYPTION_KEY`로 암호화되어 있으니 `.env`도 함께 안전하게 보관하세요.

### 프록시 뒤에서 빌드·실행

- 이미지 빌드 중 `registry.npmjs.org`와 `binaries.prisma.sh`에 접속합니다. Podman은 호스트의 `HTTP_PROXY`/`HTTPS_PROXY` 환경변수를 빌드에 자동으로 넘기고, Docker는 `~/.docker/config.json`의 `proxies` 설정을 사용합니다.
- HTTPS를 검사하는 사내 프록시라면 그 루트 CA를 `deploy/container/ca-certs/`에 `*.crt`로 넣고 다시 빌드하세요. 빌드와 실행(클라우드 API 호출) 모두에서 신뢰합니다.
- 운영 중 클라우드 API 호출을 프록시로 보내려면 `.env`에 `HTTPS_PROXY=http://proxy:3128`, `NODE_USE_ENV_PROXY=1`을 추가하고 `docker compose up -d`로 다시 만드세요.

---

## 환경 설정

`/etc/mcc/mcc.env`(컨테이너는 `deploy/container/.env`)를 수정하고 재시작하면 반영됩니다. 전체 목록과 설명은 [`.env.example`](.env.example)에 있습니다.

| 변수 | 기본값 | 설명 |
|---|---|---|
| `APP_URL` | 설치 시 `https://<도메인>` | 사용자가 접속하는 주소. https면 보안 쿠키(`__Host-`)와 HSTS 사용 |
| `TRUST_PROXY` | `true`(nginx 사용 시) | `X-Forwarded-*` 헤더 신뢰 여부 |
| `SESSION_MAX_AGE_HOURS` | `12` | 로그인 유지 시간 |
| `COST_BASE_CURRENCY` | `USD` | 합계·예산 기준 통화 |
| `FX_RATES` | `KRW=0.00069,EUR=1.08,JPY=0.0066` | 1 단위가 기준 통화로 얼마인지. 없는 통화는 합계에서 0으로 처리되고 작업 결과에 표시 |
| `COST_LOOKBACK_DAYS` / `COST_REFRESH_DAYS` | `90` / `7` | 최초 비용 적재 기간 / 매 수집 때 다시 가져오는 최근 일수(이번 달은 항상 포함) |
| `COST_COLLECT_INTERVAL_HOURS` | `12` | 비용 수집 주기 |
| `WORKER_CONCURRENCY` | `2` | 동시에 처리할 수집 작업 수 |
| `CLOUD_HTTP_TIMEOUT_SEC` | `30` | 클라우드 API 호출 제한 시간 |
| `RESOURCE_RETENTION_DAYS` / `JOB_RETENTION_DAYS` / `AUDIT_RETENTION_DAYS` | `30` / `90` / `365` | 삭제된 리소스·작업 이력·감사 로그 보관 기간 |
| `ALERT_WEBHOOK_URL` / `ALERT_WEBHOOK_FORMAT` | (없음) / `slack` | 알림 Webhook 주소와 형식(`slack` 또는 `json`) |

인벤토리 수집 주기는 계정마다 화면에서 정합니다(15분~24시간, 기본 1시간).

---

## 보안

- **자격증명**: AES-256-GCM으로 암호화해 저장하고 API 응답·화면·로그에 내보내지 않습니다. 계정 ID를 AAD로 묶어 암호문을 다른 행으로 옮기면 복호화되지 않습니다. 화면에는 `AKIA****MNOP` 같은 힌트만 표시합니다.
- **수집 데이터 정리**: 원본 응답 중 비밀번호, UserData, 환경변수, 연결 문자열, GCP 메타데이터 값 같은 필드는 저장 전에 지웁니다(태그·라벨은 유지).
- **인증**: bcrypt 비밀번호, DB 세션(토큰은 해시로만 저장), 로그인 시도 제한, 첫 로그인·초기화 후 비밀번호 변경 강제, 비밀번호 변경·역할 변경·비활성화 시 다른 세션 모두 종료.
- **요청 보호**: 상태 변경 요청의 Origin 검사(CSRF), 요청마다 nonce를 쓰는 CSP, `X-Frame-Options: DENY`, 경로별 요청 제한, 로그인 후 이동 경로 검증.
- **SSRF 방지**: GCP 키의 `token_uri`는 Google 주소만 허용, Azure 다음 페이지 링크는 같은 호스트만 따라가며, 클라우드 호출은 리다이렉트를 따르지 않습니다. BigQuery 테이블 이름은 형식을 엄격히 검사합니다.
- **CSV 내보내기**: `=`, `+`, `-`, `@`로 시작하는 값은 엑셀 수식으로 실행되지 않게 처리합니다.
- **서버**: 서비스는 전용 사용자로 실행하고 웹은 127.0.0.1에만 바인딩하며, systemd 보안 옵션과 SELinux Enforcing을 그대로 사용합니다. PostgreSQL은 localhost에서만 비밀번호(scram-sha-256)로 접속합니다.
- **감사 로그**: 로그인(실패 포함), 계정·자격증명 변경, 수동 수집, VM 제어, 사용자·예산·알림 처리를 IP와 함께 기록합니다.

---

## 개발

```bash
cd multicloud-console
cp .env.example .env               # DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY 채우기
npm install
npx prisma migrate dev
npm run cli -- create-admin --email admin@example.com --password 'Admin12345!'
npm run demo:seed                  # 선택
npm run dev                        # 웹 (http://localhost:3000)
npm run worker                     # 다른 터미널에서 수집 worker
```

| 명령 | 내용 |
|---|---|
| `npm test` | 단위 + 통합 테스트 (PostgreSQL `mcc_test` DB 필요, `TEST_DATABASE_URL`로 변경 가능) |
| `npm run test:unit` | DB 없이 단위 테스트만 |
| `npm run typecheck` / `npm run lint` / `npm run build` | 타입 검사 / 린트 / 운영 빌드 |
| `npm run check` | 위 전부 |

통합 테스트는 실제 클라우드 대신 가짜 커넥터를 끼워 수집 파이프라인(작업 큐, 부분 실패 시 삭제 판단, 알림 자동 해결), 비용 환산·집계, 예산 알림, 권한·사용자 규칙을 검증합니다.

### 디렉터리

```
src/
  app/(app)/        화면 (대시보드, 인벤토리, 비용, 예산, 알림, 계정, 프로젝트, 작업, 사용자, 감사 로그, 설정)
  app/api/          REST API (모든 상태 변경은 권한 검사 + 감사 로그)
  cloud/            공급자 커넥터와 정규화 (aws.ts, azure.ts, gcp.ts)
  server/           도메인 로직 (계정, 인벤토리, 비용, 예산, 알림, 작업 큐)
  worker/main.ts    수집 worker (예약, 큐 처리, 정리, heartbeat)
  proxy.ts          CSP nonce, 로그인 리다이렉트 (Next.js 16의 middleware)
prisma/             스키마와 마이그레이션
scripts/            운영 CLI, 데모 데이터
deploy/rocky/       설치·업그레이드·백업 스크립트, systemd, nginx
deploy/container/   Containerfile, compose
tests/              단위·통합 테스트
```

---

## 제한 사항

- 서버 한 대 구성을 기준으로 합니다. 웹 서버를 여러 대로 늘리면 로그인 시도 제한(메모리 기반)이 서버별로 따로 동작합니다. worker는 여러 대 실행해도 작업이 중복 처리되지 않습니다.
- 비용은 각 클라우드 청구 데이터가 늦게 확정되는 특성상 최근 하루 이틀 값이 바뀔 수 있습니다. 매 수집 때 최근 기간을 다시 가져와 반영합니다.
- 환율은 고정값(`FX_RATES`)입니다. 정확한 원화 정산이 필요하면 각 클라우드의 청구 통화를 기준 통화로 쓰는 것을 권장합니다.
- 리소스 생성·삭제 같은 변경 작업은 하지 않습니다. VM 시작·중지·재시작만 지원합니다.
- 이 저장소의 CI 환경에서는 Rocky Linux 미러에 접속할 수 없어 `dnf` 설치 단계는 실제 서버에서 확인이 필요합니다. 그 외 단계(빌드, 마이그레이션, 서비스 실행, 관리자 생성, 업그레이드)는 Rocky Linux 9 컨테이너에서 검증했습니다.
