import { api, authorize, json, parseQuery } from "@/lib/http";
import { listResources, resourceQuerySchema } from "@/server/resources";

/** 인벤토리 검색 (q, provider, category, type, accountId, projectId, region, state, tag, deleted, sort, page, size) */
export const GET = api(async (req) => {
  await authorize(req, "read");
  return json(await listResources(parseQuery(req, resourceQuerySchema)));
});
