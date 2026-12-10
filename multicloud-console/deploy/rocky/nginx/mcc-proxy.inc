# 멀티클라우드 콘솔 공통 프록시 설정 (mcc.conf 에서 include)
proxy_http_version 1.1;
proxy_set_header Host              $host;
proxy_set_header X-Forwarded-Host  $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
proxy_set_header X-Real-IP         $remote_addr;
proxy_set_header Connection        "";
# App Router 스트리밍(로딩 화면) 응답이 바로 전달되도록 버퍼링을 끈다
proxy_buffering    off;
proxy_read_timeout 120s;
proxy_send_timeout 120s;
