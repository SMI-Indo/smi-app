import { afterEach, expect, it, vi } from "vitest";
import { processEmailQueue } from "@/lib/email";
import { POST } from "./route";

vi.mock("@/lib/email", () => ({ processEmailQueue: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function run(authorization: string) {
  return POST(new Request("http://localhost/api/jobs/email-queue", { method: "POST", headers: { authorization } }));
}

it("requires a configured secret and a matching bearer token", async () => {
  vi.stubEnv("CRON_SECRET", "");
  expect((await run("Bearer undefined")).status).toBe(401);
  vi.stubEnv("CRON_SECRET", "secret-a");
  expect((await run("Bearer secret-b")).status).toBe(401);
  expect(processEmailQueue).not.toHaveBeenCalled();

  vi.mocked(processEmailQueue).mockResolvedValue({ checked: 2, sent: 1 });
  const response = await run("Bearer secret-a");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ checked: 2, sent: 1 });
});
