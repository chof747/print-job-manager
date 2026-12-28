import assert from "node:assert/strict";
import { test } from "node:test";
import { startTestPostgres } from "./postgres.mts";

test("creates an isolated database and cleans up only its own resources", async () => {
  const calls: string[][] = [];
  let probes = 0;
  const instance = await startTestPostgres({
    id: "test-run",
    wait: async () => {},
    docker: (args) => {
      calls.push(args);
      if (args[0] === "exec" && probes++ === 0) throw new Error("not ready");
      return "";
    },
  });
  assert.equal(instance.network, "sandcastle-test-test-run");
  assert.match(instance.databaseUrl, /@sandcastle-postgres-test-run:5432\/print_job_manager_test$/);
  assert.equal(probes, 2);
  assert.ok(calls.some((args) => args.includes("postgres:17-alpine")));
  instance.cleanup();
  instance.cleanup();
  assert.deepEqual(calls.slice(-2), [
    ["rm", "-f", "-v", "sandcastle-postgres-test-run"],
    ["network", "rm", "sandcastle-test-test-run"],
  ]);
});

test("cleans up partial provisioning when the container fails to start", async () => {
  const calls: string[][] = [];
  await assert.rejects(startTestPostgres({
    id: "failed-run",
    docker: (args) => {
      calls.push(args);
      if (args[0] === "run") throw new Error("start failed");
      return "";
    },
  }), /start failed/);
  assert.deepEqual(calls.slice(-2), [
    ["rm", "-f", "-v", "sandcastle-postgres-failed-run"],
    ["network", "rm", "sandcastle-test-failed-run"],
  ]);
});

test("cleans up when readiness times out", async () => {
  const calls: string[][] = [];
  await assert.rejects(startTestPostgres({
    id: "timeout-run",
    wait: async () => {},
    docker: (args) => {
      calls.push(args);
      if (args[0] === "exec") throw new Error("not ready");
      return "";
    },
  }), /Timed out/);
  assert.equal(calls.filter((args) => args[0] === "exec").length, 60);
  assert.equal(calls.at(-1)?.[0], "network");
});
