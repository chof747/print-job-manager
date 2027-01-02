import { afterEach, expect, it, vi } from "vitest";

import { FetchHttpRequest } from "../src/generated/scheduling/core/FetchHttpRequest";
import { markJobRunNext } from "../src/job-import-api-client";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("uses generated API operations to apply and clear a run-next directive", async () => {
  const request = vi.spyOn(FetchHttpRequest.prototype, "request");
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ id: "job/1" }), {
    status: 200, headers: { "Content-Type": "application/json" },
  })));

  await markJobRunNext("http://localhost:8000/api/v1", "job/1");
  await markJobRunNext("http://localhost:8000/api/v1", "job/1", true);

  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    method: "PUT", url: "/jobs/{job_id}/run-next", path: { job_id: "job/1" },
  }));
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    method: "DELETE", url: "/jobs/{job_id}/run-next", path: { job_id: "job/1" },
  }));
});
