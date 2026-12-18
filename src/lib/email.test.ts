import { afterEach, expect, it, vi } from "vitest";
import { notifyByEmail } from "./email";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("skips transport and avoids logging recipients when credentials are absent", async () => {
  vi.stubEnv("RESEND_API_KEY", "");
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await notifyByEmail("private@example.org", "violation", "Peringatan", ["Rincian pribadi"])).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private@example\.org|Rincian pribadi/);
});

it("escapes dynamic content in HTML email", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-token");
  vi.stubEnv("EMAIL_FROM", "smi@example.org");
  const fetchMock = vi.fn(async (_url: string, options: RequestInit) => {
    expect(JSON.parse(String(options.body)).html).toContain("&lt;Acara &amp; SMI&gt;");
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  expect(await notifyByEmail("member@example.org", "registration", "Pendaftaran", ["<Acara & SMI>"])).toBe(true);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it.each(["network", 429, 503])("retries %s once with the same payload and idempotency key", async (failure) => {
  vi.stubEnv("RESEND_API_KEY", "test-token");
  vi.stubEnv("EMAIL_FROM", "smi@example.org");
  const fetchMock = vi.fn<typeof fetch>();
  if (failure === "network") fetchMock.mockRejectedValueOnce(new TypeError("Connection lost"));
  else fetchMock.mockResolvedValueOnce(new Response(null, { status: failure }));
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);

  expect(await notifyByEmail("member@example.org", "registration", "Pendaftaran", ["Acara SMI"])).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [, first] = fetchMock.mock.calls[0];
  const [, second] = fetchMock.mock.calls[1];
  const key = new Headers(first?.headers).get("Idempotency-Key");
  expect(key).toBeTruthy();
  expect(new Headers(second?.headers).get("Idempotency-Key")).toBe(key);
  expect(second?.body).toBe(first?.body);
});

it.each([[400, null, 1], [429, "60", 1], [503, null, 2]] as const)(
  "stops after a bounded number of attempts on HTTP %s",
  async (status, retryAfter, attempts) => {
    vi.stubEnv("RESEND_API_KEY", "test-token");
    vi.stubEnv("EMAIL_FROM", "smi@example.org");
    const fetchMock = vi.fn(async () => new Response(null, {
      status,
      headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await notifyByEmail("private@example.org", "violation", "Peringatan", ["Rincian pribadi"])).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(attempts);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private@example\.org|Rincian pribadi|test-token/);
  },
);
