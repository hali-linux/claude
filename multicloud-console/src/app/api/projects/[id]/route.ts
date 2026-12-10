import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { deleteProject, projectInputSchema, updateProject } from "@/server/projects";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "project:manage");
  const { id } = await params;
  const project = await updateProject(id, await parseJson(req, projectInputSchema));
  await audit(user, "project.update", { type: "project", id }, { name: project.name }, requestMeta(req));
  return json({ project });
});

export const DELETE = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "project:manage");
  const { id } = await params;
  const project = await deleteProject(id);
  await audit(user, "project.delete", { type: "project", id }, { name: project.name }, requestMeta(req));
  return json({ ok: true });
});
