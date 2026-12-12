import type { NextConfig } from 'next';

// File tracing follows the imports of the OCR workers, but not the models and WASM they open (E13).
const DECODER_RUNTIME_FILES = [
  './src/modules/ocr/worker/**',
  './node_modules/@hyzyla/pdfium/dist/pdfium.wasm',
];
const OCR_RUNTIME_FILES = [
  ...DECODER_RUNTIME_FILES,
  './src/modules/ocr/assets/**',
  './node_modules/tesseract.js-core/*.wasm',
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingIncludes: {
    '/api/attachments/*/extract': OCR_RUNTIME_FILES,
    '/api/expenses/*/duplicate-reviews': DECODER_RUNTIME_FILES,
  },
};

export default nextConfig;
