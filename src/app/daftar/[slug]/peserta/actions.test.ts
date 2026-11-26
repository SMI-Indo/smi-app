import { beforeEach, expect, it, vi } from "vitest";
import { viewParticipants } from "./actions";

const db = vi.hoisted(() => ({ event: { findUnique: vi.fn() }, eventRegistration: { count: vi.fn(), findMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/participantView", () => ({ participantViewCode: () => "kode", matchesParticipantViewCode: (code: string) => code === "kode" }));

beforeEach(() => {
  vi.resetAllMocks();
  db.event.findUnique.mockResolvedValue({ id: "event" });
  db.eventRegistration.count.mockResolvedValue(1);
  db.eventRegistration.findMany.mockResolvedValue([{ id: "entry", name: "Maria Clara", email: "maria@example.test", phone: "08123456789", category: "Lomba", community: "Paroki Santo Yosef", notes: "Catatan", customAnswers: [{ id: "link", label: "Tautan", type: "url", value: "https://example.test" }] }]);
});

it("shows complete registration fields after validating the access code", async () => {
  const result = await viewParticipants("acara", "kode", 1);
  expect(result.participants?.[0]).toMatchObject({ name: "Maria Clara", email: "maria@example.test", phone: "08123456789", community: "Paroki Santo Yosef", notes: "Catatan", customAnswers: [{ label: "Tautan", value: "https://example.test" }] });
});

it("does not return participant details for an invalid code", async () => {
  const result = await viewParticipants("acara", "salah", 1);
  expect(result.error).toBeTruthy();
  expect(db.eventRegistration.findMany).not.toHaveBeenCalled();
});
