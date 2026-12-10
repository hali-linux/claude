import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { budgetInputSchema, deleteBudget, updateBudget } from "@/server/budgets";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "budget:manage");
  const { id } = await params;
  const budget = await updateBudget(id, await parseJson(req, budgetInputSchema));
  await audit(user, "budget.update", { type: "budget", id }, { name: budget.name, amount: budget.amount.toString() }, requestMeta(req));
  return json({ budget });
});

export const DELETE = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "budget:manage");
  const { id } = await params;
  await deleteBudget(id);
  await audit(user, "budget.delete", { type: "budget", id }, {}, requestMeta(req));
  return json({ ok: true });
});
