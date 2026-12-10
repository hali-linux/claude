"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useToast } from "@/components/toast";

export function AlertActions({ id, status }: { id: string; status: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function update(next: "ACKNOWLEDGED" | "RESOLVED") {
    setBusy(true);
    try {
      await apiFetch(`/api/alerts/${id}`, { method: "PATCH", json: { status: next } });
      toast(next === "RESOLVED" ? "알림을 해결 처리했습니다." : "알림을 확인했습니다.", "success");
      router.refresh();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex shrink-0 gap-2">
      {status === "OPEN" && (
        <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => update("ACKNOWLEDGED")}>
          확인
        </button>
      )}
      <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => update("RESOLVED")}>
        해결
      </button>
    </div>
  );
}
