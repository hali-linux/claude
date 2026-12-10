import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { safeNextPath } from "@/lib/safe-redirect";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "로그인" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await getCurrentUser()) redirect(safeNextPath(next));
  return (
    <div className="w-full max-w-sm">
      <div className="mb-8 flex flex-col items-center gap-3 text-center">
        <span className="flex items-end gap-1" aria-hidden="true">
          <span className="block h-5 w-2.5 rounded bg-[#f47230]" />
          <span className="block h-8 w-2.5 rounded bg-[#257de0]" />
          <span className="block h-6 w-2.5 rounded bg-[#00b894]" />
        </span>
        <div>
          <h1 className="text-xl font-semibold text-white">멀티클라우드 콘솔</h1>
          <p className="mt-1 text-sm text-slate-400">AWS · Azure · GCP 통합 관리</p>
        </div>
      </div>
      <div className="rounded-xl bg-white p-6 shadow-xl">
        <LoginForm next={safeNextPath(next)} />
      </div>
      <p className="mt-6 text-center text-xs text-slate-500">계정은 관리자가 발급합니다. 비밀번호를 잊었다면 관리자에게 문의하세요.</p>
    </div>
  );
}
