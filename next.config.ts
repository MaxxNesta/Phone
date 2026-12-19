import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// The interface language, read per request in i18n/request.ts. No URL prefix.
const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  serverExternalPackages: ["postgres", "@node-rs/argon2"],
  experimental: {
    /**
     * A scanned A4 bill is two to five megabytes and the default here is one,
     * which would refuse most of the attachments this exists to accept.
     *
     * Twelve rather than something larger: the file travels through a
     * serverless function on its way to the bucket, so the ceiling is also
     * the most memory one upload can cost. If genuinely large files ever
     * need storing, the answer is a presigned URL that lets the browser PUT
     * straight to R2 and skips this path entirely — that needs CORS on the
     * bucket, which is why it is not the thing built first.
     */
    serverActions: { bodySizeLimit: "12mb" },
  },
  // Says nothing about the framework to whoever is looking.
  poweredByHeader: false,
  /**
   * The headers a scan of the app found missing. Framing is refused so the
   * ERP cannot be loaded invisibly inside another site and clicked through;
   * types are not sniffed; a link out does not carry the page's address;
   * the camera only for this site's own pages (IMEI barcode scanning,
   * components/camera-scan.tsx); no microphone; location for itself only.
   *
   * The Content-Security-Policy is set in middleware.ts, because its nonce
   * changes per request. Strict-Transport-Security is set by Vercel on every
   * deployment.
   */
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        // Location for this site only: clocking in (/hr/me, /staff) and pinning a branch.
        { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self)" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      ],
    }, {
      // The camera's text reader runs in a worker from these files: WebAssembly
      // inside that worker only (the page's own policy is untouched), loading
      // nothing but this site. A week's cache: the model is 3 MB.
      source: "/ocr/:file",
      headers: [
        { key: "Content-Security-Policy", value: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'" },
        { key: "Cache-Control", value: "public, max-age=604800" },
      ],
    }, {
      // The staff web app (built from D:/phone/staff-app, npm run export:erp): plain
      // static files, so it gets its own policy instead of middleware's nonce one.
      source: "/staff/:path*",
      headers: [{ key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" }],
    }];
  },
  async rewrites() {
    // Anything under /staff that is not one of its files gets the app's own
    // static page, never an ERP page (which would draw the signed-in shell).
    return {
      beforeFiles: [],
      afterFiles: [{ source: "/staff", destination: "/staff/index.html" }],
      fallback: [{ source: "/staff/:path+", destination: "/staff/index.html" }],
    };
  },
};

export default withNextIntl(nextConfig);
