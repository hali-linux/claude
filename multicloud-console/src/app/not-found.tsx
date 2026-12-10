import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="card max-w-md p-8 text-center">
        <h1 className="text-lg font-semibold text-ink">페이지를 찾을 수 없습니다</h1>
        <p className="mt-2 text-sm text-ink-2">주소가 올바르지 않거나 접근 권한이 없습니다.</p>
        <Link href="/" className="btn-primary mt-6">
          대시보드로
        </Link>
      </div>
    </div>
  );
}
