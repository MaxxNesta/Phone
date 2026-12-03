"use client";

/**
 * When even the frame fails: the root layout could not load, most often
 * because the database or the hosting is down. Self-contained on purpose —
 * no app CSS, fonts or data, since any of those may be what is down. Points
 * to a status page hosted elsewhere when NEXT_PUBLIC_STATUS_URL is set.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const status = process.env.NEXT_PUBLIC_STATUS_URL;
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", padding: 16,
        fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif", background: "#F5F5F7", color: "#1D1D1F" }}>
        <main role="alert" style={{ maxWidth: 440, width: "100%", background: "#fff", borderRadius: 16, padding: 28,
          boxShadow: "0 1px 3px rgb(0 0 0 / 0.1)" }}>
          <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>The system is not reachable right now</h1>
          <p style={{ margin: "0 0 16px", lineHeight: 1.5, color: "#3a3a3c" }}>
            Nothing you were doing was saved half-way: an action either finished or did not happen.
            Wait a minute and try again.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={() => reset()} style={{ height: 40, padding: "0 18px", borderRadius: 10,
              border: 0, background: "#1D1D1F", color: "#fff", font: "inherit", fontWeight: 600, cursor: "pointer" }}>Try again</button>
            {status && <a href={status} target="_blank" rel="noopener noreferrer" style={{ height: 40, padding: "0 18px",
              borderRadius: 10, border: "1px solid #D2D2D7", color: "#0058B8", display: "inline-flex", alignItems: "center",
              textDecoration: "none", fontWeight: 500 }}>Check the status page</a>}
          </div>
          {error.digest && <p style={{ margin: "16px 0 0", fontSize: 12, color: "#6e6e73" }}>Reference: {error.digest}</p>}
        </main>
      </body>
    </html>
  );
}
