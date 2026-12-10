import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { budgetInputSchema, budgetStatuses, createBudget } from "@/server/budgets";

export const GET = api(async (req) => {
  await authorize(req, "read");
  return json({ budgets: await budgetStatuses() });
});

export const POST = api(async (req) => {
  const user = await authorize(req, "budget:manage");
  const budget = await createBudget(await parseJson(req, budgetInputSchema));
  await audit(user, "budget.create", { type: "budget", id: budget.id }, { name: budget.name, amount: budget.amount.toString() }, requestMeta(req));
  return json({ budget }, { status: 201 });
});
