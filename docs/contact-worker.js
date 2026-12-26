/**
 * Optional zero-dependency Cloudflare Worker for https://api.rlalphalabs.com/api/contact
 *
 * Deployment note (grey-cloud apex safety): `rlalphalabs.com` apex A/AAAA records and `www`
 * CNAME stay DNS-only (grey-cloud) so GitHub Pages manages TLS directly; Worker routes and
 * WAF rules do NOT run on grey-cloud records (causing HTTP 404 on `rlalphalabs.com/api/contact`).
 * Attach this Worker to a proxied Worker Custom Domain `api.rlalphalabs.com` instead.
 *
 * Mandatory deployment prerequisites (owner-only, before merging live `data-endpoint` to `main`):
 *   1. Create a Cloudflare WAF Rate Limiting rule matching
 *      `http.host eq "api.rlalphalabs.com" and http.request.method eq "POST" and http.request.uri.path eq "/api/contact"`
 *      (e.g. max 5 POST requests / 10 s per IP) to prevent spoofed-Origin webhook flooding.
 *   2. Leave `TURNSTILE_SECRET` UNSET unless you also embed the Cloudflare Turnstile widget
 *      (`<div class="cf-turnstile" ...>`) inside `#contactForm` / `#joinForm` and allow
 *      `https://challenges.cloudflare.com` in the page CSP (`script-src`/`frame-src`). When the widget is
 *      present, `js/main.js` automatically forwards `[name="cf-turnstile-response"]` as `turnstileToken`.
 *      Setting `TURNSTILE_SECRET` without the frontend widget will reject every form submission with HTTP 403.
 *   3. Set secrets via `wrangler secret put WEBHOOK_URL` (private Slack or Discord incoming webhook; capped <= 1,950 chars)
 *      and `wrangler secret put ALLOWED_ORIGIN` (default: https://rlalphalabs.com).
 *   4. Add proxied Worker Custom Domain `api.rlalphalabs.com` in Cloudflare Workers (accepting `/api/contact`) and
 *      set `data-endpoint="https://api.rlalphalabs.com/api/contact"` on `#contactForm` (`index.html`) and
 *      `#joinForm` (`join/index.html`) with CSP `connect-src 'self' https://api.rlalphalabs.com;`.
 *
 * Security invariants:
 *   - Exact pathname guard: rejects any request whose URL pathname is not strictly `/api/contact` with HTTP 404
 *     before method/origin/body processing (prevents bypassing the path-scoped WAF rate-limiting rule).
 *   - Strict Origin check (browser CORS guard; paired with mandatory WAF rate limiting / optional Turnstile above).
 *   - Streaming 8 KiB UTF-8 byte cap enforced BEFORE full body buffering (blocks multi-byte & chunked abuse).
 *   - Strict JSON object & string-type validation (rejects `null`, arrays, and nested objects).
 *   - Single-line header sanitization (strips CR/LF from name/contact/type/topic), Unicode code-point-safe truncation,
 *     and Discord `allowed_mentions: { parse: [] }` suppression.
 *   - Bounded upstream fetches (`AbortSignal.timeout(5000)`) with response bodies cancelled and CORS headers preserved.
 *   - Zero persistent PII storage in KV/D1/R2; forwards directly to the private webhook.
 */
const MAX_BODY_BYTES = 8192;
const MAX_MESSAGE_LEN = 1400;
const MAX_WEBHOOK_TEXT_LEN = 1950;
const UPSTREAM_TIMEOUT_MS = 5000;

function jsonResp(status, payload, origin, extraHeaders) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  if (extraHeaders) {
    Object.assign(headers, extraHeaders);
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function safeCodePointSlice(str, limit) {
  const chars = Array.from(str);
  return chars.length > limit ? chars.slice(0, limit).join("") : str;
}

async function readBoundedUtf8(request, maxBytes) {
  const clHeader = request.headers.get("Content-Length");
  if (clHeader !== null) {
    if (!/^\d+$/.test(clHeader.trim())) {
      return { errorStatus: 400, errorMsg: "Invalid Content-Length" };
    }
    if (Number(clHeader.trim()) > maxBytes) {
      return { errorStatus: 413, errorMsg: "Payload too large" };
    }
  }
  if (!request.body) {
    return { errorStatus: 400, errorMsg: "Empty body" };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try { await reader.cancel(); } catch (_) {}
          return { errorStatus: 413, errorMsg: "Payload too large" };
        }
        chunks.push(value);
      }
    }
  } catch (_) {
    return { errorStatus: 400, errorMsg: "Unreadable body" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(combined) };
}

function cleanHeaderString(value, limit) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return safeCodePointSlice(cleaned, limit);
}

function cleanBodyString(value, limit) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return safeCodePointSlice(cleaned, limit);
}

async function cancelBody(resp) {
  try {
    if (resp && resp.body && typeof resp.body.cancel === "function") {
      await resp.body.cancel();
    }
  } catch (_) {}
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/api/contact") {
      return new Response("Not Found", {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const allowedOrigin = (env.ALLOWED_ORIGIN || "https://rlalphalabs.com").replace(/\/+$/, "");
    const reqOrigin = (request.headers.get("Origin") || "").replace(/\/+$/, "");
    const corsOrigin = reqOrigin === allowedOrigin ? allowedOrigin : "";

    if (request.method === "OPTIONS") {
      if (!corsOrigin) {
        return jsonResp(403, { error: "Origin not allowed" }, "");
      }
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": corsOrigin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept",
          "Access-Control-Max-Age": "600",
          "Vary": "Origin",
        },
      });
    }

    if (request.method !== "POST") {
      return jsonResp(405, { error: "Method not allowed" }, corsOrigin, { Allow: "POST, OPTIONS" });
    }
    if (!corsOrigin) {
      return jsonResp(403, { error: "Origin mismatch" }, "");
    }

    const bodyRes = await readBoundedUtf8(request, MAX_BODY_BYTES);
    if (bodyRes.errorStatus) {
      return jsonResp(bodyRes.errorStatus, { error: bodyRes.errorMsg }, corsOrigin);
    }

    let data;
    try {
      data = JSON.parse(bodyRes.text);
    } catch (_) {
      return jsonResp(400, { error: "Invalid JSON" }, corsOrigin);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return jsonResp(400, { error: "JSON object required" }, corsOrigin);
    }

    // Silent honeypot drop for automated bots filling hidden `website` trap field.
    if (typeof data.website === "string" && data.website.trim().length > 0) {
      return jsonResp(200, { status: "delivered" }, corsOrigin);
    }

    if (env.TURNSTILE_SECRET) {
      const cfToken = cleanHeaderString(data.turnstileToken, 2048);
      if (!cfToken) {
        return jsonResp(403, { error: "Verification required" }, corsOrigin);
      }
      try {
        const verifyResp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            secret: env.TURNSTILE_SECRET,
            response: cfToken,
            remoteip: request.headers.get("CF-Connecting-IP") || undefined,
          }),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        if (!verifyResp.ok) {
          await cancelBody(verifyResp);
          return jsonResp(502, { error: "Verification service unreachable" }, corsOrigin);
        }
        const verifyJson = await verifyResp.json();
        if (!verifyJson || verifyJson.success !== true) {
          return jsonResp(403, { error: "Verification failed" }, corsOrigin);
        }
      } catch (_) {
        return jsonResp(502, { error: "Verification service unreachable" }, corsOrigin);
      }
    }

    const name = cleanHeaderString(data.name, 120);
    const contact = cleanHeaderString(data.email, 160);
    const type = cleanHeaderString(data.type, 100) || "General Inquiry";
    const topic = cleanHeaderString(data.topic, 80);
    const message = cleanBodyString(data.message, MAX_MESSAGE_LEN) || "(No additional message provided)";

    if (!name || !contact) {
      return jsonResp(400, { error: "Missing required name or contact field" }, corsOrigin);
    }

    if (!env.WEBHOOK_URL) {
      return jsonResp(503, { error: "Intake relay not configured" }, corsOrigin);
    }

    const rawText = [
      `[RL Alpha Labs] ${type}`,
      `Name: ${name}`,
      `Contact: ${contact}`,
      topic ? `Topic: ${topic}` : null,
      "",
      message,
    ].filter((line) => line !== null).join("\n");
    const text = safeCodePointSlice(rawText, MAX_WEBHOOK_TEXT_LEN);

    try {
      const relayResp = await fetch(env.WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: text,
          text,
          allowed_mentions: { parse: [] },
        }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      await cancelBody(relayResp);
      if (!relayResp.ok) {
        return jsonResp(502, { error: "Upstream delivery failed" }, corsOrigin);
      }
    } catch (_) {
      return jsonResp(502, { error: "Upstream webhook unreachable or timed out" }, corsOrigin);
    }

    return jsonResp(200, { status: "delivered" }, corsOrigin);
  },
};
