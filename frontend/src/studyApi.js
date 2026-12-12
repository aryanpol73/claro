/** Helpers shared by the study tools. */
import { apiFetch } from "./auth";

export async function postJson(apiBase, path, body) {
  const res = await apiFetch(`${apiBase}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Request failed. Try again.");
  return data;
}

export const docName = (d) => d.original_filename || d.name;
