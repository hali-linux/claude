"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ConfirmDialog, Modal } from "@/components/dialog";
import { useToast } from "@/components/toast";
import { IconPlus } from "@/components/icons";

type Role = "ADMIN" | "OPERATOR" | "VIEWER";
const ROLES: [Role, string, string][] = [
  ["VIEWER", "조회자", "대시보드·인벤토리·비용 조회"],
  ["OPERATOR", "운영자", "조회 + 수동 수집, VM 시작/중지, 알림 처리"],
  ["ADMIN", "관리자", "모든 기능 (계정·자격증명·사용자 관리 포함)"],
];

/** 임시 비밀번호는 이 화면에서 한 번만 보여준다 */
function TempPassword({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">
        <strong className="text-ink">{email}</strong> 사용자의 임시 비밀번호입니다. 이 창을 닫으면 다시 볼 수 없으니 안전한 방법으로 전달하세요. 첫 로그인 때 비밀번호를 바꾸게 됩니다.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded-lg bg-slate-100 px-3 py-2 font-mono text-base text-ink select-all">{password}</code>
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(password);
              setCopied(true);
            } catch {
              /* http 환경 등 클립보드 API를 쓸 수 없으면 직접 선택해 복사 */
            }
          }}
        >
          {copied ? "복사됨" : "복사"}
        </button>
      </div>
      <div className="flex justify-end">
        <button type="button" className="btn-primary" onClick={onClose}>
          확인
        </button>
      </div>
    </div>
  );
}

export function UserCreate() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);

  function close() {
    setOpen(false);
    setTemp(null);
    setError(null);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ user: { email: string }; temporaryPassword: string | null }>("/api/users", {
        json: { name: f.get("name"), email: f.get("email"), role: f.get("role") },
      });
      router.refresh();
      if (res.temporaryPassword) setTemp({ email: res.user.email, password: res.temporaryPassword });
      else close();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="btn-primary" onClick={() => setOpen(true)}>
        <IconPlus className="size-4" />
        사용자 추가
      </button>
      <Modal open={open} title={temp ? "사용자를 만들었습니다" : "사용자 추가"} onClose={close}>
        {temp ? (
          <TempPassword email={temp.email} password={temp.password} onClose={close} />
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="u-name">
                  이름
                </label>
                <input id="u-name" name="name" required maxLength={50} className="input" />
              </div>
              <div>
                <label className="label" htmlFor="u-email">
                  이메일 (로그인 ID)
                </label>
                <input id="u-email" name="email" type="email" required className="input" autoComplete="off" />
              </div>
            </div>
            <fieldset>
              <legend className="label">역할</legend>
              <div className="space-y-2">
                {ROLES.map(([v, l, d], i) => (
                  <label key={v} className="flex items-start gap-2 text-sm">
                    <input type="radio" name="role" value={v} defaultChecked={i === 0} className="mt-1" />
                    <span>
                      <span className="font-medium text-ink">{l}</span>
                      <span className="block text-xs text-ink-2">{d}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="hint">임시 비밀번호가 자동으로 만들어집니다.</p>
            {error && (
              <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={close}>
                취소
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "만드는 중…" : "만들기"}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

export function UserRowActions({ user }: { user: { id: string; name: string; email: string; role: Role; isActive: boolean } }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"reset" | "delete" | null>(null);
  const [temp, setTemp] = useState<string | null>(null);
  const [role, setRole] = useState<Role>(user.role);

  async function patch(body: Record<string, unknown>, msg: string) {
    setBusy(true);
    try {
      await apiFetch(`/api/users/${user.id}`, { method: "PATCH", json: body });
      toast(msg, "success");
      router.refresh();
    } catch (err) {
      toast(errorMessage(err), "error");
      setRole(user.role);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <select
        aria-label={`${user.name} 역할`}
        className="input w-auto py-1 text-xs"
        value={role}
        disabled={busy}
        onChange={(e) => {
          setRole(e.target.value as Role);
          void patch({ role: e.target.value }, "역할을 변경했습니다.");
        }}
      >
        {ROLES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn-ghost btn-sm"
        disabled={busy}
        onClick={() => patch({ isActive: !user.isActive }, user.isActive ? "비활성화했습니다. 로그인할 수 없습니다." : "활성화했습니다.")}
      >
        {user.isActive ? "비활성화" : "활성화"}
      </button>
      <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setConfirm("reset")}>
        비밀번호 초기화
      </button>
      <button type="button" className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => setConfirm("delete")}>
        삭제
      </button>
      <ConfirmDialog
        open={confirm === "reset"}
        title="비밀번호를 초기화할까요?"
        description={`${user.email} 사용자의 모든 세션이 로그아웃되고, 새 임시 비밀번호가 발급됩니다.`}
        confirmLabel="초기화"
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setBusy(true);
          try {
            const r = await apiFetch<{ temporaryPassword: string }>(`/api/users/${user.id}/reset-password`, { method: "POST" });
            setConfirm(null);
            setTemp(r.temporaryPassword);
            router.refresh();
          } catch (err) {
            toast(errorMessage(err), "error");
          } finally {
            setBusy(false);
          }
        }}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        title="사용자를 삭제할까요?"
        description={`${user.email} — 감사 로그의 기록은 남습니다. 일시적으로 막으려면 '비활성화'를 쓰세요.`}
        confirmLabel="삭제"
        danger
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setBusy(true);
          try {
            await apiFetch(`/api/users/${user.id}`, { method: "DELETE" });
            toast("사용자를 삭제했습니다.", "success");
            setConfirm(null);
            router.refresh();
          } catch (err) {
            toast(errorMessage(err), "error");
          } finally {
            setBusy(false);
          }
        }}
      />
      <Modal open={temp !== null} title="임시 비밀번호" onClose={() => setTemp(null)}>
        {temp && <TempPassword email={user.email} password={temp} onClose={() => setTemp(null)} />}
      </Modal>
    </div>
  );
}
