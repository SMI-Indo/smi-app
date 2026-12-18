import type { EmailJob } from "@prisma/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deliverEmail, enqueueEmail, notifyByEmail, processEmailQueue } from "./email";

const table = vi.hoisted(() => ({
  create: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(),
}));
vi.mock("./prisma", () => ({ prisma: { emailJob: table } }));

let job: EmailJob;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("RESEND_API_KEY", "test-token");
  vi.stubEnv("EMAIL_FROM", "smi@example.org");
  job = {
    id: "job-id", kind: "violation", recipient: "member@example.org", subject: "Pembaruan",
    lines: ["<Acara & SMI>"], status: "PENDING", attempts: 0, nextAttemptAt: new Date(),
    createdAt: new Date(), finishedAt: null, firstSendAt: null, leaseToken: null,
    lastError: null, payload: null,
  };
  table.create.mockImplementation(async ({ data }) => {
    job = { ...job, ...data };
    return { ...job };
  });
  table.findMany.mockImplementation(async ({ where }) =>
    job.status === "PENDING" && job.nextAttemptAt <= where.nextAttemptAt.lte ? [{ ...job }] : [],
  );
  table.updateMany.mockImplementation(async ({ where, data }) => {
    if (where.id !== job.id ||
        (where.attempts !== undefined && where.attempts !== job.attempts) ||
        (where.nextAttemptAt && job.nextAttemptAt > where.nextAttemptAt.lte) ||
        (where.leaseToken && where.leaseToken !== job.leaseToken)) return { count: 0 };
    const { attempts, ...fields } = data;
    job = { ...job, ...fields, attempts: job.attempts + (attempts?.increment ?? 0) };
    return { count: 1 };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("queues while the sender is unconfigured and sends using the later worker", async () => {
  vi.stubEnv("RESEND_API_KEY", "");
  const transport = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", transport);
  expect(await notifyByEmail("member@example.org", "violation", "Pembaruan", ["<Acara & SMI>"])).toBe(false);
  expect(transport).not.toHaveBeenCalled();
  vi.stubEnv("RESEND_API_KEY", "test-token");
  expect(await processEmailQueue()).toEqual({ checked: 1, sent: 1 });
  expect(job).toMatchObject({ status: "SENT", recipient: null, payload: null });
});

it("retries a persisted failure later with the same provider key and payload", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const transport = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", transport);
  expect(await notifyByEmail("member@example.org", "violation", "Pembaruan", ["<Acara & SMI>"])).toBe(false);
  expect(job).toMatchObject({ status: "PENDING", attempts: 1, lastError: "NETWORK" });
  expect(await processEmailQueue()).toEqual({ checked: 0, sent: 0 });
  vi.setSystemTime(job.nextAttemptAt);
  vi.stubEnv("EMAIL_FROM", "new-sender@example.org");
  expect(await processEmailQueue()).toEqual({ checked: 1, sent: 1 });
  const [, first] = transport.mock.calls[0];
  const [, second] = transport.mock.calls[1];
  expect(new Headers(first?.headers).get("Idempotency-Key")).toBe("job-id");
  expect(second?.headers).toEqual(first?.headers);
  expect(second?.body).toBe(first?.body);
  expect(JSON.parse(String(first?.body)).html).toContain("&lt;Acara &amp; SMI&gt;");
});

it("allows only one concurrent claim and recovers a lease after a stalled worker", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  job = { ...job, attempts: 1, firstSendAt: new Date(), leaseToken: "stalled",
    nextAttemptAt: new Date(Date.now() + 120_000), payload: '{"subject":"frozen"}' };
  const transport = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", transport);
  expect(await processEmailQueue()).toEqual({ checked: 0, sent: 0 });
  vi.setSystemTime(job.nextAttemptAt);
  const current = { ...job };
  expect(await Promise.all([deliverEmail(current), deliverEmail(current)])).toEqual([true, false]);
  expect(transport).toHaveBeenCalledOnce();
  expect(job).toMatchObject({ status: "SENT", attempts: 2, leaseToken: null });
});

it.each([[400, null, "FAILED"], [429, "3600", "PENDING"], [503, null, "PENDING"]] as const)(
  "handles HTTP %s and wipes request data when no further attempt is due",
  async (status, retryAfter, expected) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {
      status, headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
    })));
    expect(await deliverEmail({ ...job })).toBe(false);
    expect(job).toMatchObject({ status: expected, lastError: "HTTP_" + status, recipient: null });
    if (status === 429) expect(job.nextAttemptAt.getTime() - Date.now()).toBe(3600000);
    if (expected === "FAILED") expect(job.payload).toBeNull();
  },
);

it("keeps the caller successful on a queue write failure without logging email contents", async () => {
  table.create.mockRejectedValue(new Error("Database offline"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await enqueueEmail("private@example.org", "violation", "Peringatan", ["Rincian pribadi"])).toBeNull();
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/private@example\.org|Rincian pribadi/);
});

it("stops retries before Resend idempotency expires", async () => {
  job.firstSendAt = new Date(Date.now() - 23 * 3600000);
  const transport = vi.fn();
  vi.stubGlobal("fetch", transport);
  expect(await deliverEmail({ ...job })).toBe(false);
  expect(transport).not.toHaveBeenCalled();
  expect(job).toMatchObject({ status: "FAILED", lastError: "RETRY_LIMIT", recipient: null, payload: null });
});
