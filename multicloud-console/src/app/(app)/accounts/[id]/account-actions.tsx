"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ConfirmDialog } from "@/components/dialog";
import { useToast } from "@/components/toast";
import { IconRefresh } from "@/components/icons";

export function AccountActions({
  id,
  name,
  disabled,
  demo,
  canCollect,
  canManage,
}: {
  id: string;
  name: string;
  disabled: boolean;
  demo: boolean;
  canCollect: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"delete" | "disable" | null>(null);

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    try {
      toast(await fn(), "success");
      router.refresh();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(null);
    }
  }

  const verify = () =>
    run("verify", async () => {
      const r = await apiFetch<{ ok: boolean; message: string | null }>(`/api/accounts/${id}/verify`, { method: "POST" });
      if (!r.ok) throw new Error(`연결 테스트 실패: ${r.message ?? ""}`);
      return r.message ?? "연결 테스트 성공";
    });
  const collect = () =>
    run("collect", async () => {
      const r = await apiFetch<{ jobs: { created: boolean }[] }>(`/api/accounts/${id}/collect`, { json: { type: "ALL" } });
      return r.jobs.some((j) => j.created) ? "수집 작업을 예약했습니다. 잠시 후 결과가 반영됩니다." : "이미 대기 중인 수집 작업이 있습니다.";
    });
  const setEnabled = (enabled: boolean) =>
    run("enable", async () => {
      await apiFetch(`/api/accounts/${id}/enable`, { json: { enabled } });
      setConfirm(null);
      return enabled ? "계정을 활성화했습니다. 곧 수집이 시작됩니다." : "계정을 비활성화했습니다.";
    });

  const live = !demo && !disabled;
  return (
    <div className="flex flex-wrap gap-2">
      {canCollect && live && (
        <>
          <button type="button" className="btn-secondary" onClick={verify} disabled={busy !== null}>
            {busy === "verify" ? "테스트 중…" : "연결 테스트"}
          </button>
          <button type="button" className="btn-primary" onClick={collect} disabled={busy !== null}>
            <IconRefresh className="size-4" />
            {busy === "collect" ? "예약 중…" : "지금 수집"}
          </button>
        </>
      )}
      {canManage && (
        <>
          {!demo && (
            <Link href={`/accounts/${id}/edit`} className="btn-secondary">
              수정
            </Link>
          )}
          {!demo &&
            (disabled ? (
              <button type="button" className="btn-secondary" onClick={() => setEnabled(true)} disabled={busy !== null}>
                활성화
              </button>
            ) : (
              <button type="button" className="btn-secondary" onClick={() => setConfirm("disable")} disabled={busy !== null}>
                비활성화
              </button>
            ))}
          <button type="button" className="btn-danger" onClick={() => setConfirm("delete")} disabled={busy !== null}>
            삭제
          </button>
        </>
      )}
      <ConfirmDialog
        open={confirm === "disable"}
        title="계정을 비활성화할까요?"
        description="수집과 VM 제어가 중지됩니다. 이미 수집된 데이터는 유지됩니다."
        confirmLabel="비활성화"
        busy={busy === "enable"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => setEnabled(false)}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        title={`"${name}" 계정을 삭제할까요?`}
        description="저장된 자격증명과 이 계정에서 수집한 리소스·비용·작업 이력이 모두 삭제되며 되돌릴 수 없습니다."
        confirmLabel="삭제"
        danger
        busy={busy === "delete"}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          run("delete", async () => {
            await apiFetch(`/api/accounts/${id}`, { method: "DELETE" });
            setConfirm(null);
            router.push("/accounts");
            return "계정을 삭제했습니다.";
          })
        }
      />
    </div>
  );
}
