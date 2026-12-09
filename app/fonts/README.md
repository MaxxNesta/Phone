# Fonts, served from this app

Copied from Fontsource 5.3.1 (the same Google Fonts files, packaged for self-hosting),
all under the SIL Open Font License 1.1 (OFL-1.1):

- Geist (variable, latin) — `@fontsource-variable/geist` — the interface face (app/layout.tsx)
- Noto Sans Myanmar 300/400/500/600 (myanmar) — `@fontsource/noto-sans-myanmar` — Burmese text (app/layout.tsx)
- Outfit (variable, latin) — `@fontsource-variable/outfit` — the CRM space (app/crm/layout.tsx)
- Plus Jakarta Sans (variable, latin) — `@fontsource-variable/plus-jakarta-sans` — HR self-service (components/me3-view.tsx)

Why here and not `next/font/google`: that downloads from Google on every build, and the build
failed twice on 2026-12-09 (and once on 2026-12-01) when Google's reply could not be read
("An error occurred in next/font … reading '1'"). Local files cannot fail that way.
