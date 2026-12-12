import type { NextConfig } from 'next';

// File tracing follows the imports of the OCR worker, but not the models and WASM it opens (E13).
const OCR_RUNTIME_FILES = [
  './src/modules/ocr/worker/**',
  './src/modules/ocr/assets/**',
  './node_modules/@hyzyla/pdfium/dist/pdfium.wasm',
  './node_modules/tesseract.js-core/*.wasm',
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingIncludes: {
    '/api/attachments/*/extract': OCR_RUNTIME_FILES,
  },
};

export default nextConfig;
