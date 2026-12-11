# 사내 CA 인증서 (선택)

회사 네트워크가 HTTPS를 검사하는 프록시(SSL 가시성 장비)를 거친다면, 그 프록시의 루트 CA 인증서(PEM 형식)를
이 폴더에 `*.crt` 이름으로 넣고 이미지를 다시 빌드하세요.

```bash
cp /etc/pki/ca-trust/source/anchors/corp-root.crt deploy/container/ca-certs/
podman compose up -d --build
```

- 빌드 중 `npm ci`(registry.npmjs.org)와 Prisma 엔진 다운로드(binaries.prisma.sh), 실행 중 AWS·Azure·GCP API 호출에서 이 CA를 신뢰합니다.
- 인증서가 없으면 아무 영향이 없습니다.
- 이 폴더의 `*.crt` 파일은 Git에 올라가지 않습니다(.gitignore).
