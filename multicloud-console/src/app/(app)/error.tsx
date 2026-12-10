"use client";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="card mx-auto mt-10 max-w-md p-8 text-center">
      <h1 className="text-lg font-semibold text-ink">화면을 불러오지 못했습니다</h1>
      <p className="mt-2 text-sm text-ink-2">일시적인 오류일 수 있습니다. 문제가 계속되면 서버 로그(journalctl -u mcc-web)를 확인해주세요.</p>
      <button type="button" className="btn-primary mt-6" onClick={reset}>
        다시 시도
      </button>
    </div>
  );
}
