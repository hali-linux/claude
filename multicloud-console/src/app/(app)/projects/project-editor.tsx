"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ConfirmDialog, Modal } from "@/components/dialog";
import { useToast } from "@/components/toast";
import { IconPlus } from "@/components/icons";

interface ProjectValue {
  id?: string;
  name: string;
  description: string | null;
}

function ProjectForm({ initial, onDone }: { initial: ProjectValue; onDone: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await apiFetch(initial.id ? `/api/projects/${initial.id}` : "/api/projects", {
        method: initial.id ? "PUT" : "POST",
        json: { name: f.get("name"), description: f.get("description") },
      });
      toast("프로젝트를 저장했습니다.", "success");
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
        <label className="label" htmlFor="p-name">
          이름
        </label>
        <input id="p-name" name="name" required maxLength={80} defaultValue={initial.name} className="input" />
      </div>
      <div>
        <label className="label" htmlFor="p-desc">
          설명
        </label>
        <textarea id="p-desc" name="description" rows={3} maxLength={500} defaultValue={initial.description ?? ""} className="input" />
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

export function ProjectEditor() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn-primary" onClick={() => setOpen(true)}>
        <IconPlus className="size-4" />
        프로젝트 추가
      </button>
      <Modal open={open} title="프로젝트 추가" onClose={() => setOpen(false)}>
        <ProjectForm initial={{ name: "", description: null }} onDone={() => setOpen(false)} />
      </Modal>
    </>
  );
}

export function ProjectRowActions({ project }: { project: ProjectValue }) {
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
      <Modal open={edit} title="프로젝트 수정" onClose={() => setEdit(false)}>
        <ProjectForm initial={project} onDone={() => setEdit(false)} />
      </Modal>
      <ConfirmDialog
        open={del}
        title={`"${project.name}" 프로젝트를 삭제할까요?`}
        description="소속 클라우드 계정은 유지되고 '프로젝트 없음'으로 바뀝니다. 이 프로젝트의 예산은 함께 삭제됩니다."
        confirmLabel="삭제"
        danger
        busy={busy}
        onCancel={() => setDel(false)}
        onConfirm={async () => {
          setBusy(true);
          try {
            await apiFetch(`/api/projects/${project.id}`, { method: "DELETE" });
            toast("프로젝트를 삭제했습니다.", "success");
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
