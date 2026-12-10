import { TEST_ENV } from "./test-env";

// 각 테스트 파일이 앱 모듈을 불러오기 전에 환경변수를 고정한다 (.env 값이 섞이지 않도록 덮어씀)
for (const [k, v] of Object.entries(TEST_ENV)) process.env[k] = v;
