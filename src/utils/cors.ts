/**
 * Browser origins allowed to call the API (REST and the chat socket).
 *
 * Set CORS_ORIGINS to a comma-separated list, e.g.
 *   CORS_ORIGINS=https://admin.example.com,http://localhost:5173
 * Unset or "*" keeps the previous behaviour: any origin. The mobile app sends no Origin header,
 * so it is unaffected either way.
 */
export function corsOrigin(): string[] | "*" {
  const raw = process.env.CORS_ORIGINS?.trim();
  if (!raw || raw === "*") return "*";
  const list = raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return list.length ? list : "*";
}
