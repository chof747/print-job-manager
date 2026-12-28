import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

type Docker = (args: string[]) => string;

const docker: Docker = (args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export async function startTestPostgres(
  options: { docker?: Docker; wait?: (ms: number) => Promise<void>; id?: string } = {},
) {
  const command = options.docker ?? docker;
  const wait = options.wait ?? delay;
  const id = options.id ?? randomUUID();
  const network = `sandcastle-test-${id}`;
  const container = `sandcastle-postgres-${id}`;
  const password = randomUUID();
  let networkCreated = false;
  let containerCreated = false;

  const cleanup = () => {
    // Both names are unique to this run; never prune unrelated Docker resources.
    if (containerCreated) {
      try {
        command(["rm", "-f", "-v", container]);
        containerCreated = false;
      } catch (error) {
        console.warn(`[sandcastle] Could not remove test PostgreSQL container ${container}: ${String(error)}`);
      }
    }
    if (networkCreated) {
      try {
        command(["network", "rm", network]);
        networkCreated = false;
      } catch (error) {
        console.warn(`[sandcastle] Could not remove test network ${network}: ${String(error)}`);
      }
    }
  };

  try {
    command(["network", "create", "--label", "sandcastle.test-postgres=true", network]);
    networkCreated = true;
    // Mark before docker run: it can fail after Docker has created the container.
    containerCreated = true;
    command([
      "run", "-d", "--name", container, "--network", network,
      "--label", "sandcastle.test-postgres=true",
      "-e", "POSTGRES_USER=sandcastle", "-e", `POSTGRES_PASSWORD=${password}`,
      "-e", "POSTGRES_DB=print_job_manager_test", "postgres:17-alpine",
    ]);
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        // The image briefly starts a socket-only server during initialization.
        // Require TCP readiness so the agent cannot race that temporary server.
        command(["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "sandcastle", "-d", "print_job_manager_test"]);
        return {
          network,
          databaseUrl: `postgresql+psycopg://sandcastle:${password}@${container}:5432/print_job_manager_test`,
          cleanup,
        };
      } catch {
        await wait(1000);
      }
    }
    throw new Error("Timed out waiting for Sandcastle's disposable PostgreSQL server.");
  } catch (error) {
    cleanup();
    throw error;
  }
}
