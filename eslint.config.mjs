import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

// ESLint for the app (2026-12-07): Next's own rules (React, hooks, a11y
// basics, Core Web Vitals) and its TypeScript rules. Run: npm run lint.
const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  { ignores: [".next/**", "node_modules/**", "public/**", "scratch-tmp/**", "loadtest/**", "next-env.d.ts"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // Database rows come back untyped (postgres.js); `any` there is deliberate.
      "@typescript-eslint/no-explicit-any": "off",
      // Leftovers are worth seeing, not worth failing a build over. "_x" means unused on purpose.
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
    },
  },
];
export default config;
