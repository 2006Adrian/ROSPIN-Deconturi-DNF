# Dependency & Asset License Inventory (`E12` / `E16`)

This repository is licensed under the **MIT License** ([LICENSE](../LICENSE)).

All direct dependencies, transitive locked dependencies, and bundled assets were inspected programmatically via `npm run check:licenses` (`scripts/check-licenses.mjs`, scanning `package-lock.json`, `assets/fonts/LICENSE`, and `src/modules/ocr/assets/tessdata/LICENSE`) against the documented E16 allowlist.

## 1. Direct Runtime Dependencies (`package.json`)

| Package | Locked Version | License | Purpose |
|---|---:|---|---|
| `next` | `15.5.29` | `MIT` | App Router full-stack web framework |
| `react` | `19.1.0` | `MIT` | UI rendering library |
| `react-dom` | `19.1.0` | `MIT` | React DOM runtime |
| `next-intl` | `4.1.0` | `MIT` | RO/EN localization provider |
| `@prisma/client` | `6.9.0` | `Apache-2.0` | PostgreSQL ORM client |
| `zod` | `3.25.56` | `MIT` | Server-side schema validation |
| `pdf-lib` | `1.17.1` | `MIT` | Deterministic in-memory PDF generation & watermarking |
| `@pdf-lib/fontkit` | `1.1.1` | `MIT` | TrueType font embedding and Romanian diacritics subsetting |
| `tesseract.js` | `7.0.0` | `Apache-2.0` | Local offline WASM OCR (`tesseract.js-core` Apache-2.0 / Leptonica BSD-2-Clause) |
| `@hyzyla/pdfium` | `3.0.1` | `MIT` | Local WASM PDF text extraction & page rasterization (PDFium BSD-3-Clause / Apache-2.0) |
| `jpeg-js` | `0.4.4` | `BSD-3-Clause` | Bounded local JPEG decoding for OCR & duplicate image hashing |
| `pngjs` | `7.0.0` | `MIT` | Bounded local PNG decoding for OCR & duplicate image hashing |
| `xlsx` | `0.20.3` | `Apache-2.0` | Formula-safe multi-sheet XLSX accounting export (official SheetJS 0.20.3 tarball) |

## 2. Direct Development & Tooling Dependencies (`package.json`)

| Package | Locked Version | License | Purpose |
|---|---:|---|---|
| `typescript` | `5.8.3` | `Apache-2.0` | Static type checking |
| `prisma` | `6.9.0` | `Apache-2.0` | Versioned SQL migrations (`prisma migrate deploy`) and codegen |
| `vitest` | `3.2.2` | `MIT` | Unit, integration, acceptance, and security test runner |
| `tsx` | `4.19.4` | `MIT` | TypeScript execution for `prisma/seed.ts` |
| `eslint` | `9.39.5` | `MIT` | Linting |
| `eslint-config-next` | `15.5.29` | `MIT` | Next.js ESLint preset |
| `@eslint/eslintrc` | `3.3.1` | `MIT` | ESLint config compatibility |
| `prettier` | `3.5.3` | `MIT` | Code formatting verification |
| `tailwindcss` | `4.1.8` | `MIT` | CSS utility tooling |
| `@tailwindcss/postcss` | `4.1.8` | `MIT` | PostCSS Tailwind plugin |
| `@types/node` | `22.15.30` | `MIT` | Node.js TypeScript definitions |
| `@types/react` | `19.1.6` | `MIT` | React TypeScript definitions |
| `@types/react-dom` | `19.1.5` | `MIT` | React DOM TypeScript definitions |

## 3. Transitive Locked Packages Summary (`package-lock.json`)

Actual output from `npm run check:licenses` (`567` locked packages inspected, zero unreviewed or unknown licenses):

| License Expression | Locked Package Count | Allowlist Status |
|---|---:|---|
| `MIT` | 456 | Allowlisted |
| `Apache-2.0` | 45 | Allowlisted |
| `ISC` | 15 | Allowlisted |
| `MPL-2.0` | 12 | Allowlisted |
| `LGPL-3.0-or-later` | 10 | Reviewed optional exception (`@img/sharp-*`, see below) |
| `BSD-2-Clause` | 8 | Allowlisted |
| `BlueOak-1.0.0` | 7 | Allowlisted |
| `BSD-3-Clause` | 4 | Allowlisted |
| `Apache-2.0 AND LGPL-3.0-or-later` | 3 | Reviewed optional exception (`@img/sharp-*`, see below) |
| `0BSD` | 2 | Allowlisted |
| `Apache-2.0 AND LGPL-3.0-or-later AND MIT` | 1 | Reviewed optional exception (`@img/sharp-*`, see below) |
| `Python-2.0` | 1 | Allowlisted |
| `CC-BY-4.0` | 1 | Allowlisted |
| `CC0-1.0` | 1 | Allowlisted |
| `(MIT AND Zlib)` | 1 | Allowlisted |

### Reviewed Optional Transitive Exception (`@img/sharp-*`)

`next` declares optional platform-specific `@img/sharp-*` binaries (`optional: true`, 14 lockfile entries) carrying `LGPL-3.0-or-later` components (`libvips`). They are dynamically linked optional binaries (not statically bundled into application source), compatible with an MIT repository when documented (`E16`). All other copyleft or unknown licenses fail `npm run check:licenses`.

## 4. Bundled Non-npm Assets (`assets/fonts/`)

The PDF generator bundles local TrueType fonts so generated „Decont de cheltuieli” PDFs render Romanian diacritics (`ă â î ș ț Ă Â Î Ș Ț`) with **zero runtime CDN or network fetches** (`E12`):

| File | Family & Release | License | Committed Git Blob SHA-256 |
|---|---|---|---|
| `assets/fonts/NotoSans-Regular.ttf` | Noto Sans Regular (`notofonts/latin-greek-cyrillic` `NotoSans-v2.015`) | `OFL-1.1` (SIL Open Font License 1.1) | `478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823` |
| `assets/fonts/NotoSans-Bold.ttf` | Noto Sans Bold (`notofonts/latin-greek-cyrillic` `NotoSans-v2.015`) | `OFL-1.1` (SIL Open Font License 1.1) | `1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913` |
| `assets/fonts/LICENSE` | SIL Open Font License 1.1 full text (`OFL.txt`, CRLF in Git) | `OFL-1.1` | `bf51547e7634b219e85d0391a5836850696497e0cef079857978f286b5d9377f` |

> **Line-ending note:** `assets/fonts/LICENSE` is stored in Git with CRLF line endings (4,489 bytes, SHA-256 `bf51547e7634b219e85d0391a5836850696497e0cef079857978f286b5d9377f`); the LF-normalized upstream `OFL.txt` text (4,396 bytes) hashes to `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a`.

`OFL-1.1` permits bundling and embedding fonts inside MIT-licensed software and generated PDFs provided the font copyright and `LICENSE` file are preserved and the font files are not sold standalone. `scripts/check-licenses.mjs` verifies that `assets/fonts/LICENSE` is present on every CI run.

### 4.2 Bundled Local OCR Models (`src/modules/ocr/assets/tessdata/`, `E13` / `E16`)

Local OCR bundles pinned `tesseract-ocr/tessdata_fast` (`87416418657359cb625c412a48b6e1d6d41c29bd`) models verified at worker startup against `manifest.json` with **zero runtime CDN or network fetches**:

| File | Source | License | SHA-256 |
|---|---|---|---|
| `src/modules/ocr/assets/tessdata/ron.traineddata` | `tesseract-ocr/tessdata_fast` (`87416418`) | `Apache-2.0` | `9adfde6b51ba4b97efd10ea37c3070fd3fc2bad7815e81f5c3c198cd96216cc9` |
| `src/modules/ocr/assets/tessdata/eng.traineddata` | `tesseract-ocr/tessdata_fast` (`87416418`) | `Apache-2.0` | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |
| `src/modules/ocr/assets/tessdata/LICENSE` | Apache License 2.0 full text | `Apache-2.0` | Verified present by `scripts/check-licenses.mjs` |

Additional package notes (including rejected AGPL-3.0 `mupdf`) are recorded in [src/modules/ocr/assets/README.md](../src/modules/ocr/assets/README.md).

## 5. Container Base Images (Runtime Only)

- `node:22-bookworm-slim` (Docker runtime image; not redistributed as application source)
- `postgres:16-alpine` (PostgreSQL License — permissive, MIT-compatible)

## 6. Verification Command

```bash
npm run check:licenses
```
