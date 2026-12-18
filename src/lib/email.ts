import { randomUUID } from "node:crypto";
import type { EmailJob } from "@prisma/client";
import { prisma } from "./prisma";

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const minute = 60_000;
const hour = 60 * minute;
const maxAttempts = 5;
const retryWindow = 23 * hour;
const retention = 7 * 24 * hour;

type EmailKind = "registration" | "violation" | "order" | "participant";

function renderPayload(from: string, recipient: string, subject: string, lines: string[]) {
  const escape = (value: string) => value.replace(/[&<>"']/g, (character) => entities[character]);
  const html = '<main style="font-family:sans-serif;max-width:600px;margin:auto;padding:24px"><p>Sahabat Misdinar Indonesia</p><h1>' +
    escape(subject) + "</h1>" + lines.map((line) => "<p>" + escape(line) + "</p>").join("") + "</main>";
  return JSON.stringify({ from, to: [recipient], subject, html, text: lines.join("\n") });
}

function providerDelay(response: Response | null, now: number) {
  const header = response?.headers.get("Retry-After")?.trim();
  if (!header) return 0;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isNaN(delay) ? 0 : Math.max(0, delay);
}

export async function enqueueEmail(recipient: string, kind: EmailKind, subject: string, lines: string[]) {
  try {
    return await prisma.emailJob.create({ data: { recipient, kind, subject, lines } });
  } catch {
    console.error("[email] Could not persist notification", { kind });
    return null;
  }
}

export async function deliverEmail(job: EmailJob) {
  const token = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!token || (!from && !job.payload)) return false;

  const now = Date.now();
  const firstSendAt = job.firstSendAt ?? new Date(now);
  const leaseToken = randomUUID();
  const ownsJob = { id: job.id, leaseToken };
  const claim = {
    id: job.id, status: "PENDING", attempts: job.attempts,
    nextAttemptAt: { lte: new Date(now) },
  };
  const finished = { recipient: null, subject: null, lines: [], payload: null, leaseToken: null };

  const payload = job.payload ?? (from && job.recipient && job.subject
    ? renderPayload(from, job.recipient, job.subject, job.lines)
    : null);
  if (job.attempts >= maxAttempts || firstSendAt.getTime() + retryWindow <= now || !payload) {
    await prisma.emailJob.updateMany({
      where: claim,
      data: { ...finished, status: "FAILED", finishedAt: new Date(now), lastError: "RETRY_LIMIT" },
    });
    return false;
  }

  const claimed = await prisma.emailJob.updateMany({
    where: claim,
    data: {
      recipient: null, subject: null, lines: [], payload, firstSendAt, leaseToken,
      attempts: { increment: 1 },
      nextAttemptAt: new Date(now + 2 * minute),
    },
  });
  if (!claimed.count) return false;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "Idempotency-Key": job.id,
    },
    body: payload,
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  const completedAt = Date.now();
  const status = response?.status;
  const lastError = status === undefined ? "NETWORK" : "HTTP_" + status;
  const retryable = status === undefined || status === 429 || status >= 500;
  const attempts = job.attempts + 1;
  const retryAt = completedAt + Math.max(15 * minute * 2 ** (attempts - 1), providerDelay(response, completedAt));

  if (response?.ok || !retryable || attempts >= maxAttempts || retryAt >= firstSendAt.getTime() + retryWindow) {
    await prisma.emailJob.updateMany({
      where: ownsJob,
      data: {
        ...finished, status: response?.ok ? "SENT" : "FAILED",
        finishedAt: new Date(completedAt), lastError: response?.ok ? null : lastError,
      },
    });
  } else {
    await prisma.emailJob.updateMany({
      where: ownsJob,
      data: { leaseToken: null, nextAttemptAt: new Date(retryAt), lastError },
    });
  }
  return response?.ok ?? false;
}

export async function notifyByEmail(to: string, kind: EmailKind, subject: string, lines: string[]) {
  const job = await enqueueEmail(to, kind, subject, lines);
  if (!job) return false;
  try {
    return await deliverEmail(job);
  } catch {
    console.warn("[email] Delivery interrupted; queue will retry", { kind });
    return false;
  }
}

export async function processEmailQueue() {
  const now = new Date();
  const cutoff = new Date(now.getTime() - retention);
  await prisma.emailJob.deleteMany({ where: { finishedAt: { lt: cutoff } } });
  await prisma.emailJob.updateMany({
    where: { status: "PENDING", createdAt: { lt: cutoff }, nextAttemptAt: { lte: now } },
    data: {
      status: "FAILED", finishedAt: now, lastError: "EXPIRED",
      recipient: null, subject: null, lines: [], payload: null, leaseToken: null,
    },
  });

  const jobs = await prisma.emailJob.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: now } },
    orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    take: 5,
  });
  let sent = 0;
  for (const job of jobs) {
    if (await deliverEmail(job)) sent++;
  }
  return { checked: jobs.length, sent };
}
