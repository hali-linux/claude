"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ConfirmDialog } from "@/components/dialog";
import { useToast } from "@/components/toast";

const LABEL = { start: "시작", stop: "중지", reboot: "재시작" } as const;
type Action = keyof typeof LABEL;

/** VM 시작/중지/재시작 버튼 (확인창 → 공급자 API 호출 → 감사 로그) */
export function ResourceActions({ id, name, provider, state }: { id: string; name: string; provider: string; state: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    if (!pending) return;
    setBusy(true);
    try {
      await apiFetch(`/api/resources/${id}/action`, { json: { action: pending } });
      toast(`${name} ${LABEL[pending]} 요청을 보냈습니다. 상태는 다음 수집 때 갱신됩니다.`, "success");
      setPending(null);
      router.refresh();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  }

  const running = state === "running";
  const stopped = ["stopped", "deallocated", "suspended"].includes(state ?? "");
  return (
    <>
      <button type="button" className="btn-secondary" disabled={running} onClick={() => setPending("start")}>
        시작
      </button>
      <button type="button" className="btn-secondary" disabled={stopped} onClick={() => setPending("reboot")}>
        재시작
      </button>
      <button type="button" className="btn-danger" disabled={stopped} onClick={() => setPending("stop")}>
        중지
      </button>
      <ConfirmDialog
        open={pending !== null}
        title={pending ? `VM을 ${LABEL[pending]}할까요?` : ""}
        description={
          <>
            <strong className="text-ink">{name}</strong>
            {pending === "stop" && provider === "AZURE" && <p className="mt-2">Azure VM은 비용이 계속 청구되지 않도록 &lsquo;할당 해제(deallocate)&rsquo;로 중지합니다.</p>}
            {pending === "stop" && <p className="mt-2">실행 중인 서비스가 중단될 수 있습니다.</p>}
          </>
        }
        confirmLabel={pending ? LABEL[pending] : "확인"}
        danger={pending === "stop"}
        busy={busy}
        onConfirm={run}
        onCancel={() => setPending(null)}
      />
    </>
  );
}
