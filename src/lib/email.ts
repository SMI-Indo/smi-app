import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const retryDelayMs = 250;
const maxRetryDelayMs = 1000;

function readRetryDelay(response: Response) {
  const header = response.headers.get("Retry-After")?.trim();
  if (!header) return retryDelayMs;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isNaN(delay) ? retryDelayMs : Math.max(retryDelayMs, delay);
}

export async function notifyByEmail(to: string, kind: "registration" | "violation" | "order" | "participant", subject: string, lines: string[]) {
  const token = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!token || !from) {
    console.warn("[email] Configuration missing", { kind });
    return false;
  }
  const escape = (value: string) => value.replace(/[&<>"']/g, (character) => entities[character]);
  const html = '<main style="font-family:sans-serif;max-width:600px;margin:auto;padding:24px"><p>Sahabat Misdinar Indonesia</p><h1>' +
    escape(subject) + "</h1>" + lines.map((line) => "<p>" + escape(line) + "</p>").join("") + "</main>";
  const headers = {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
    "Idempotency-Key": randomUUID(),
  };
  const body = JSON.stringify({ from, to: [to], subject, html, text: lines.join("\n") });

  for (const attempt of [1, 2]) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", headers, body, signal: AbortSignal.timeout(5000),
    }).catch(() => null);

    if (response?.ok) return true;
    const status = response?.status;
    const retryable = status === undefined || status === 429 || status >= 500;
    const delay = response ? readRetryDelay(response) : retryDelayMs;
    if (attempt === 2 || !retryable || delay > maxRetryDelayMs) {
      console.warn("[email] Notification failed", { kind, status, attempts: attempt });
      return false;
    }
    await wait(delay);
  }
  return false;
}
