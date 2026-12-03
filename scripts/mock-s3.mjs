// A stand-in for R2 on this machine: S3 PutObject, GetObject and
// DeleteObject, path-style (/bucket/key), kept in memory. For tests only —
// lib/r2.ts talks to it when R2_ENDPOINT is set.
//
//   node scripts/mock-s3.mjs 9555      (standalone, for a local dev server)
//
// Imported, startMockS3(port) returns { store, close }.

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

/** S3's aws-chunked body: "<hex size>;chunk-signature=...\r\n<bytes>\r\n" … "0\r\n" + trailers. */
function unchunk(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const eol = buf.indexOf("\r\n", i);
    if (eol < 0) break;
    const size = parseInt(buf.subarray(i, eol).toString().split(";")[0], 16);
    if (!size) break;
    out.push(buf.subarray(eol + 2, eol + 2 + size));
    i = eol + 2 + size + 2;
  }
  return Buffer.concat(out);
}

export function startMockS3(port) {
  const store = new Map();
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      if (req.method === "PUT") {
        let body = Buffer.concat(parts);
        if (String(req.headers["content-encoding"] ?? "").includes("aws-chunked")
          || req.headers["x-amz-decoded-content-length"]) body = unchunk(body);
        store.set(path, { body, type: req.headers["content-type"] ?? "application/octet-stream" });
        res.writeHead(200, { ETag: `"${body.length}"` }).end();
      } else if (req.method === "GET" || req.method === "HEAD") {
        const o = store.get(path);
        if (!o) return res.writeHead(404, { "Content-Type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
        res.writeHead(200, { "Content-Type": o.type, "Content-Length": o.body.length });
        res.end(req.method === "GET" ? o.body : undefined);
      } else if (req.method === "DELETE") {
        store.delete(path);
        res.writeHead(204).end();
      } else res.writeHead(405).end();
    });
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({ store, close: () => server.close() })));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 9555);
  await startMockS3(port);
  console.log(`stand-in S3 on http://127.0.0.1:${port}`);
}
