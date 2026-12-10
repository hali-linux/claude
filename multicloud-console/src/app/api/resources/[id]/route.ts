import { api, authorize, json } from "@/lib/http";
import { getResource } from "@/server/resources";

type Ctx = { params: Promise<{ id: string }> };

export const GET = api<Ctx>(async (req, { params }) => {
  await authorize(req, "read");
  const { id } = await params;
  return json({ resource: await getResource(id) });
});
