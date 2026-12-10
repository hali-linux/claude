"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ConfirmDialog, Modal } from "@/components/dialog";
import { useToast } from "@/components/toast";
import { IconPlus } from "@/components/icons";

interface Option {
  id: string;
  name: string;
}
interface BudgetValue {
  id?: string;
  name: string;
  scope: "ALL" | "PROJECT" | "ACCOUNT";
  projectId: string | null;
  accountId: string | null;
  amount: number;
  thresholds: number[];
}

function BudgetForm({ initial, projects, accounts, currency, onDone }: { initial: BudgetValue; projects: Option[]; accounts: Option[]; currency: string; onDone: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const [scope, setScope] = useState(initial.scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      name: f.get("name"),
      scope,
      projectId: scope === "PROJECT" ? f.get("projectId") : null,
      accountId: scope === "ACCOUNT" ? f.get("accountId") : null,
      amount: Number(f.get("amount")),
      thresholds: String(f.get("thresholds") ?? "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    };
    setBusy(true);
    setError(null);
    try {
      await apiFetch(initial.id ? `/api/budgets/${initial.id}` : "/api/budgets", { method: initial.id ? "PUT" : "POST", json: body });
      toast("예산을 저장했습니다.", "success");
      onDone();
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="b-name">
          이름
        </label>
        <input id="b-name" name="name" required defaultValue={initial.name} className="input" maxLength={80} />
      </div>
      <fieldset>
        <legend className="label">범위</legend>
        <div className="flex gap-4 text-sm">
          {(
            [
              ["ALL", "전체"],
              ["PROJECT", "프로젝트"],
              ["ACCOUNT", "클라우드 계정"],
            ] as const
          ).map(([v, l]) => (
            <label key={v} className="flex items-center gap-1.5">
              <input type="radio" name="scope" value={v} checked={scope === v} onChange={() => setScope(v)} />
              {l}
            </label>
          ))}
        </div>
      </fieldset>
      {scope === "PROJECT" && (
        <select name="projectId" defaultValue={initial.projectId ?? ""} required className="input" aria-label="프로젝트">
          <option value="">프로젝트 선택</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {scope === "ACCOUNT" && (
        <select name="accountId" defaultValue={initial.accountId ?? ""} required className="input" aria-label="클라우드 계정">
          <option value="">계정 선택</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="b-amount">
            월 예산 ({currency})
          </label>
          <input id="b-amount" name="amount" type="number" min="1" step="0.01" required defaultValue={initial.amount || ""} className="input" />
        </div>
        <div>
          <label className="label" htmlFor="b-th">
            알림 임계치 (%)
          </label>
          <input id="b-th" name="thresholds" defaultValue={initial.thresholds.join(", ")} className="input" placeholder="80, 100" />
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onDone}>
          취소
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "저장 중…" : "저장"}
        </button>
      </div>
    </form>
  );
}

export function BudgetEditor({ projects, accounts, currency }: { projects: Option[]; accounts: Option[]; currency: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn-primary" onClick={() => setOpen(true)}>
        <IconPlus className="size-4" />
        예산 추가
      </button>
      <Modal open={open} title="예산 추가" onClose={() => setOpen(false)}>
        <BudgetForm
          initial={{ name: "", scope: "ALL", projectId: null, accountId: null, amount: 0, thresholds: [80, 100] }}
          projects={projects}
          accounts={accounts}
          currency={currency}
          onDone={() => setOpen(false)}
        />
      </Modal>
    </>
  );
}

export function BudgetRowActions({ budget, projects, accounts, currency }: { budget: BudgetValue; projects: Option[]; accounts: Option[]; currency: string }) {
  const router = useRouter();
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex shrink-0 gap-1">
      <button type="button" className="btn-ghost btn-sm" onClick={() => setEdit(true)}>
        수정
      </button>
      <button type="button" className="btn-ghost btn-sm text-red-700" onClick={() => setDel(true)}>
        삭제
      </button>
      <Modal open={edit} title="예산 수정" onClose={() => setEdit(false)}>
        <BudgetForm initial={budget} projects={projects} accounts={accounts} currency={currency} onDone={() => setEdit(false)} />
      </Modal>
      <ConfirmDialog
        open={del}
        title="예산을 삭제할까요?"
        description={budget.name}
        confirmLabel="삭제"
        danger
        busy={busy}
        onCancel={() => setDel(false)}
        onConfirm={async () => {
          setBusy(true);
          try {
            await apiFetch(`/api/budgets/${budget.id}`, { method: "DELETE" });
            toast("예산을 삭제했습니다.", "success");
            setDel(false);
            router.refresh();
          } catch (err) {
            toast(errorMessage(err), "error");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
