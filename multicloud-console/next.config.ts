import type { NextConfig } from "next";

/**
 * 보안 헤더 (모든 응답에 적용).
 * CSP(요청마다 nonce 필요)와 HSTS(APP_URL이 https일 때만)는 src/proxy.ts에서 런타임에 설정한다.
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // 클라우드 SDK와 DB 드라이버는 번들하지 않고 node_modules에서 직접 불러온다.
  serverExternalPackages: ["@prisma/client", "pg", "@aws-sdk/client-ec2", "@aws-sdk/client-cost-explorer"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
