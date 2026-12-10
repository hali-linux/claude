"use client";

import { useState } from "react";
import { apiFetch, errorMessage, hardNavigate } from "@/lib/client-api";
import { useToast } from "@/components/toast";

export function PasswordForm({ forced }: { forced?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const next = String(f.get("newPassword") ?? "");
    if (next !== f.get("confirm")) {
      setError("새 비밀번호가 서로 다릅니다.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/auth/password", { method: "PUT", json: { currentPassword: f.get("currentPassword"), newPassword: next } });
      if (forced) {
        // 세션 상태(비밀번호 변경 필요 여부)가 바뀌었으므로 전체를 새로 불러온다
        hardNavigate("/");
        return;
      }
      form.reset();
      toast("비밀번호를 변경했습니다. 다른 기기의 로그인은 모두 해제되었습니다.", "success");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="pw-current">
          {forced ? "현재(임시) 비밀번호" : "현재 비밀번호"}
        </label>
        <input id="pw-current" name="currentPassword" type="password" required autoComplete="current-password" className="input" />
      </div>
      <div>
        <label className="label" htmlFor="pw-new">
          새 비밀번호
        </label>
        <input id="pw-new" name="newPassword" type="password" required minLength={10} maxLength={72} autoComplete="new-password" className="input" />
        <p className="hint">10자 이상, 영문과 숫자를 모두 포함</p>
      </div>
      <div>
        <label className="label" htmlFor="pw-confirm">
          새 비밀번호 확인
        </label>
        <input id="pw-confirm" name="confirm" type="password" required autoComplete="new-password" className="input" />
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <button type="submit" className={forced ? "btn-primary w-full" : "btn-primary"} disabled={busy}>
        {busy ? "변경 중…" : "비밀번호 변경"}
      </button>
    </form>
  );
}
