import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { createProject, listProjects, projectInputSchema } from "@/server/projects";

export const GET = api(async (req) => {
  await authorize(req, "read");
  return json({ projects: await listProjects() });
});

export const POST = api(async (req) => {
  const user = await authorize(req, "project:manage");
  const input = await parseJson(req, projectInputSchema);
  const project = await createProject(input);
  await audit(user, "project.create", { type: "project", id: project.id }, { name: project.name }, requestMeta(req));
  return json({ project }, { status: 201 });
});
