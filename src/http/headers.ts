import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import type { WidgetData } from "../shared/model.js";

export function applyResponseHeaders(response: Response, allowFraming = false): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "font-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      `frame-ancestors ${allowFraming ? "*" : "'none'"}`,
    ].join("; "),
  );
  if (allowFraming) {
    response.removeHeader("X-Frame-Options");
  } else {
    response.setHeader("X-Frame-Options", "DENY");
  }
  applyNoStore(response);
}

export function applyNoStore(response: Response): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Vercel-CDN-Cache-Control", "no-store");
  response.removeHeader("ETag");
}

export function applyImageCaching(
  response: Response,
  data: WidgetData,
  cacheable: boolean,
  now: number,
  body: string | Uint8Array,
): string | null {
  const seconds = Math.floor((Date.parse(data.freshUntil) - now) / 1000);
  if (!cacheable || data.state === "stale" || seconds < 1) {
    applyNoStore(response);
    return null;
  }
  const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
  response.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  response.setHeader("Vercel-CDN-Cache-Control", `public, s-maxage=${seconds}`);
  response.setHeader("ETag", etag);
  return etag;
}

export function matchesEtag(value: string | string[] | undefined, etag: string): boolean {
  const tags = typeof value === "string" ? value.split(",") : (value ?? []);
  return tags.some((tag) => {
    const candidate = tag.trim();
    return candidate === "*" || candidate === etag || candidate === `W/${etag}`;
  });
}

export function sendBody(
  request: Request,
  response: Response,
  status: number,
  body: string | Uint8Array,
  contentType: string,
): void {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  response.statusCode = status;
  response.setHeader("Content-Type", contentType);
  response.setHeader("Content-Length", bytes.byteLength);
  // Express.send() can turn a no-store response into an implicit 304.
  response.end(request.method === "HEAD" ? undefined : bytes);
}
