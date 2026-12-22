import { defineConfig, globalIgnores } from "eslint/config"
import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"
import prettier from "eslint-config-prettier/flat"

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    settings: {
      next: {
        rootDir: "apps/web",
      },
    },
  },
  // Mechanical monorepo boundary rules (see docs/architecture/overview.md).
  {
    files: ["packages/db/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@lesslonely/notion*",
                "@lesslonely/web*",
                "next*",
                "react*",
                "**/apps/**",
              ],
              message:
                "packages/db is the lowest layer and must not import @lesslonely/notion, apps/web, Next.js, or React.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/notion/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@lesslonely/web*", "next*", "react*", "**/apps/**"],
              message:
                "packages/notion must stay runtime-agnostic and must not import apps/web, Next.js, or React.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/packages/db/**", "**/packages/notion/**"],
              message:
                "Import shared packages via workspace specifiers (@lesslonely/db, @lesslonely/notion) instead of relative paths.",
            },
          ],
        },
      ],
    },
  },
  // Courage is a Bun server: no React, and untyped third-party payloads.
  {
    files: [
      "packages/agent-*/**/*.ts",
      "packages/courage/**/*.ts",
      "apps/courage/**/*.ts",
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "react-hooks/rules-of-hooks": "off",
    },
  },
  {
    files: ["packages/agent-*/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@lesslonely/*", "**/apps/**"],
              message:
                "packages/agent-* is the generic engine and must not import Less Lonely code.",
            },
          ],
        },
      ],
    },
  },
  prettier,
  globalIgnores([
    "**/generated/**",
    "**/.next/**",
    ".vercel/**",
    ".husky/_/**",
    "node_modules/**",
  ]),
])

export default eslintConfig
