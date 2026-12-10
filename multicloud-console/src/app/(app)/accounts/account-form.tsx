"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useToast } from "@/components/toast";
import { AWS_REGIONS, PROVIDER_COLOR, PROVIDER_LABEL } from "@/cloud/catalog";
import type { ProviderKey } from "@/cloud/types";

export interface AccountFormValue {
  id?: string;
  provider: ProviderKey;
  name: string;
  externalId: string;
  projectId: string | null;
  regions: string[];
  collectInventory: boolean;
  collectCost: boolean;
  inventoryIntervalMin: number;
  /** 공급자별 비밀이 아닌 설정값 */
  config: Record<string, string | undefined>;
  /** 수정 화면에서 현재 자격증명 표시용 (값 자체는 서버가 절대 내려주지 않음) */
  secretHint?: string | null;
}

const INTERVALS = [
  [15, "15분"],
  [30, "30분"],
  [60, "1시간"],
  [180, "3시간"],
  [360, "6시간"],
  [720, "12시간"],
  [1440, "24시간"],
] as const;

const PERMISSIONS: Record<ProviderKey, React.ReactNode> = {
  AWS: (
    <ul className="list-disc space-y-1 pl-5">
      <li>
        인벤토리: AWS 관리형 정책 <code>ReadOnlyAccess</code> 또는 <code>ViewOnlyAccess</code> (EC2, S3, RDS, Lambda, EKS 조회)
      </li>
      <li>
        비용: <code>ce:GetCostAndUsage</code> — Cost Explorer는 관리(Payer) 계정에서 활성화되어 있어야 합니다
      </li>
      <li>
        VM 제어(선택): <code>ec2:StartInstances</code>, <code>ec2:StopInstances</code>, <code>ec2:RebootInstances</code>
      </li>
      <li>장기 Access Key 대신 Role ARN(AssumeRole)이나, 서버가 EC2라면 Instance Profile 사용을 권장합니다.</li>
    </ul>
  ),
  AZURE: (
    <ul className="list-disc space-y-1 pl-5">
      <li>Microsoft Entra ID에 앱 등록 → 클라이언트 시크릿 발급</li>
      <li>
        구독 범위 역할 할당: <code>Reader</code>(인벤토리), <code>Cost Management Reader</code>(비용)
      </li>
      <li>
        VM 제어(선택): <code>Virtual Machine Contributor</code>
      </li>
    </ul>
  ),
  GCP: (
    <ul className="list-disc space-y-1 pl-5">
      <li>
        서비스 계정 역할: <code>roles/viewer</code>(인벤토리)
      </li>
      <li>
        비용: Cloud Billing → BigQuery 내보내기를 켜고, <code>roles/bigquery.jobUser</code> + 데이터셋의 <code>roles/bigquery.dataViewer</code>
      </li>
      <li>
        VM 제어(선택): <code>roles/compute.instanceAdmin.v1</code>
      </li>
      <li>Compute Engine, Cloud Storage, Cloud SQL Admin, Cloud Functions, Kubernetes Engine, BigQuery API를 사용 설정해야 합니다.</li>
    </ul>
  ),
};

function Field({ id, label, hint, children }: { id: string; label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function AccountForm({ initial, projects }: { initial: AccountFormValue; projects: { id: string; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const editing = Boolean(initial.id);
  const [provider, setProvider] = useState<ProviderKey>(initial.provider);
  const [regions, setRegions] = useState<string[]>(initial.regions);
  const [externalId, setExternalId] = useState(initial.externalId);
  const [gcpKey, setGcpKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keep = editing ? "비워두면 기존 값을 유지합니다." : undefined;

  function onGcpKey(text: string) {
    setGcpKey(text);
    if (!externalId) {
      try {
        const pid = JSON.parse(text)?.project_id;
        if (typeof pid === "string") setExternalId(pid);
      } catch {
        /* 붙여넣는 중에는 JSON이 불완전할 수 있다 */
      }
    }
  }

  async function onKeyFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 20_000) {
      setError("키 파일이 너무 큽니다. 서비스 계정 JSON 키 파일을 선택해주세요.");
      return;
    }
    onGcpKey(await file.text());
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim();
    const common = {
      provider,
      name: s("name"),
      externalId: externalId.trim(),
      projectId: s("projectId") || null,
      collectInventory: f.get("collectInventory") === "on",
      collectCost: f.get("collectCost") === "on",
      inventoryIntervalMin: Number(s("inventoryIntervalMin")),
    };
    const body =
      provider === "AWS"
        ? {
            ...common,
            regions,
            credentials: { accessKeyId: s("accessKeyId"), secretAccessKey: s("secretAccessKey") },
            config: { roleArn: s("roleArn"), roleExternalId: s("roleExternalId"), homeRegion: s("homeRegion") },
          }
        : provider === "AZURE"
          ? { ...common, credentials: { clientSecret: s("clientSecret") }, config: { tenantId: s("tenantId"), clientId: s("clientId") } }
          : {
              ...common,
              credentials: { serviceAccountKey: gcpKey.trim() },
              config: { billingTable: s("billingTable"), billingQueryProjectId: s("billingQueryProjectId") },
            };

    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ account: { id: string }; verify?: { ok: boolean; message?: string } }>(
        editing ? `/api/accounts/${initial.id}` : "/api/accounts",
        { method: editing ? "PUT" : "POST", json: body },
      );
      if (res.verify && !res.verify.ok) {
        toast(`저장했지만 연결 테스트에 실패했습니다: ${res.verify.message ?? ""}`, "error");
      } else if (res.verify?.ok) {
        toast(editing ? "저장했습니다. 연결 테스트 성공." : "계정을 등록했습니다. 곧 첫 수집이 시작됩니다.", "success");
      } else {
        toast("저장했습니다.", "success");
      }
      router.push(`/accounts/${res.account.id}`);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      {!editing && (
        <fieldset className="card p-5">
          <legend className="sr-only">공급자</legend>
          <div className="mb-3 text-sm font-semibold text-ink">공급자</div>
          <div className="grid gap-3 sm:grid-cols-3">
            {(["AWS", "AZURE", "GCP"] as const).map((p) => (
              <label
                key={p}
                className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition ${
                  provider === p ? "border-brand-500 bg-brand-50 ring-2 ring-brand-100" : "border-slate-200 hover:border-slate-300"
                }`}
              >
                <input type="radio" name="provider" value={p} checked={provider === p} onChange={() => setProvider(p)} className="sr-only" />
                <span className="size-3 rounded-full" style={{ backgroundColor: PROVIDER_COLOR[p] }} aria-hidden />
                <span className="font-medium text-ink">{PROVIDER_LABEL[p]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <section className="card space-y-4 p-5">
        <h2 className="text-sm font-semibold text-ink">기본 정보</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="name" label="표시 이름">
            <input id="name" name="name" required maxLength={80} defaultValue={initial.name} className="input" placeholder="예: 운영-AWS" />
          </Field>
          <Field
            id="externalId"
            label={provider === "AWS" ? "AWS 계정 ID" : provider === "AZURE" ? "구독 ID" : "GCP 프로젝트 ID"}
            hint={editing ? "계정 ID는 바꿀 수 없습니다." : provider === "GCP" ? "키 JSON을 넣으면 자동으로 채워집니다." : undefined}
          >
            <input
              id="externalId"
              required
              value={externalId}
              onChange={(e) => setExternalId(e.target.value)}
              readOnly={editing}
              className="input font-mono"
              inputMode={provider === "AWS" ? "numeric" : undefined}
              placeholder={provider === "AWS" ? "123456789012" : provider === "AZURE" ? "00000000-0000-0000-0000-000000000000" : "my-project-id"}
            />
          </Field>
          <Field id="projectId" label="프로젝트">
            <select id="projectId" name="projectId" defaultValue={initial.projectId ?? ""} className="input">
              <option value="">(지정 안 함)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </section>

      <section className="card space-y-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-ink">자격증명</h2>
          {initial.secretHint && <span className="text-xs text-ink-2">현재: {initial.secretHint}</span>}
        </div>
        {provider === "AWS" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="accessKeyId" label="Access Key ID" hint={keep ?? "비워두면 서버의 IAM Role(Instance Profile)을 사용합니다."}>
              <input id="accessKeyId" name="accessKeyId" autoComplete="off" className="input font-mono" placeholder="AKIA…" />
            </Field>
            <Field id="secretAccessKey" label="Secret Access Key" hint={keep}>
              <input id="secretAccessKey" name="secretAccessKey" type="password" autoComplete="new-password" className="input font-mono" />
            </Field>
            <Field id="roleArn" label="Role ARN (선택)" hint="지정하면 위 자격증명으로 이 역할을 AssumeRole 합니다.">
              <input id="roleArn" name="roleArn" defaultValue={initial.config.roleArn ?? ""} className="input font-mono" placeholder="arn:aws:iam::123456789012:role/MccReadOnly" />
            </Field>
            <Field id="roleExternalId" label="External ID (선택)">
              <input id="roleExternalId" name="roleExternalId" defaultValue={initial.config.roleExternalId ?? ""} className="input font-mono" />
            </Field>
            <Field id="homeRegion" label="기본 리전" hint="인증·리전 목록 조회에 사용합니다. 기본값 us-east-1">
              <input id="homeRegion" name="homeRegion" defaultValue={initial.config.homeRegion ?? ""} className="input font-mono" placeholder="us-east-1" />
            </Field>
          </div>
        )}
        {provider === "AZURE" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="tenantId" label="테넌트(디렉터리) ID">
              <input id="tenantId" name="tenantId" required defaultValue={initial.config.tenantId ?? ""} className="input font-mono" />
            </Field>
            <Field id="clientId" label="클라이언트(애플리케이션) ID">
              <input id="clientId" name="clientId" required defaultValue={initial.config.clientId ?? ""} className="input font-mono" />
            </Field>
            <Field id="clientSecret" label="클라이언트 시크릿 값" hint={keep}>
              <input id="clientSecret" name="clientSecret" type="password" autoComplete="new-password" required={!editing} className="input font-mono" />
            </Field>
          </div>
        )}
        {provider === "GCP" && (
          <div className="space-y-4">
            <Field id="gcpKey" label="서비스 계정 키 (JSON)" hint={keep ?? "키 파일 내용은 암호화되어 저장되며 다시 표시되지 않습니다."}>
              <textarea
                id="gcpKey"
                value={gcpKey}
                onChange={(e) => onGcpKey(e.target.value)}
                rows={5}
                required={!editing}
                spellCheck={false}
                autoComplete="off"
                className="input font-mono text-xs"
                placeholder='{"type": "service_account", "project_id": "…", …}'
              />
            </Field>
            <div>
              <label className="btn-secondary btn-sm cursor-pointer">
                JSON 키 파일 선택
                <input type="file" accept="application/json,.json" className="sr-only" onChange={onKeyFile} />
              </label>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="billingTable" label="결제 내보내기 테이블 (비용)" hint="project.dataset.gcp_billing_export_v1_XXXXXX 형식. 비우면 비용을 수집하지 않습니다.">
                <input id="billingTable" name="billingTable" defaultValue={initial.config.billingTable ?? ""} className="input font-mono" />
              </Field>
              <Field id="billingQueryProjectId" label="쿼리 실행 프로젝트 (선택)" hint="BigQuery 작업을 실행할 프로젝트. 기본값은 이 프로젝트입니다.">
                <input id="billingQueryProjectId" name="billingQueryProjectId" defaultValue={initial.config.billingQueryProjectId ?? ""} className="input font-mono" />
              </Field>
            </div>
          </div>
        )}
        <details className="rounded-lg bg-slate-50 p-3 text-sm text-ink-2">
          <summary className="cursor-pointer font-medium text-ink">필요한 권한 보기</summary>
          <div className="mt-2">{PERMISSIONS[provider]}</div>
        </details>
      </section>

      <section className="card space-y-4 p-5">
        <h2 className="text-sm font-semibold text-ink">수집 설정</h2>
        <div className="flex flex-wrap gap-6 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="collectInventory" defaultChecked={initial.collectInventory} />
            인벤토리 수집
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="collectCost" defaultChecked={initial.collectCost} />
            비용 수집
          </label>
        </div>
        <div className="max-w-xs">
          <Field id="inventoryIntervalMin" label="인벤토리 수집 주기">
            <select id="inventoryIntervalMin" name="inventoryIntervalMin" defaultValue={String(initial.inventoryIntervalMin)} className="input">
              {INTERVALS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {provider === "AWS" && (
          <fieldset>
            <legend className="label">수집 리전</legend>
            <p className="hint mb-2">아무것도 선택하지 않으면 계정에서 사용 설정된 모든 리전을 수집합니다.</p>
            <div className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-3">
              {AWS_REGIONS.map((r) => (
                <label key={r.code} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={regions.includes(r.code)}
                    onChange={(e) => setRegions((prev) => (e.target.checked ? [...prev, r.code] : prev.filter((x) => x !== r.code)))}
                  />
                  <span className="font-mono text-xs">{r.code}</span>
                  <span className="text-ink-2">{r.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </section>

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Link href={editing ? `/accounts/${initial.id}` : "/accounts"} className="btn-secondary">
          취소
        </Link>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "저장하고 연결 테스트 중…" : editing ? "저장" : "등록하고 연결 테스트"}
        </button>
      </div>
    </form>
  );
}
