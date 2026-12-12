# OCR assets and licences (E13 / E16)

Everything the OCR engine loads is in this repository or in `node_modules`. Nothing is downloaded at
runtime. The worker refuses to start if a model does not match the hash in `tessdata/manifest.json`.

## Models

| File                       | Source                                                                     | Licence                         | SHA-256                                                            |
| -------------------------- | -------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| `tessdata/ron.traineddata` | `tesseract-ocr/tessdata_fast` @ `87416418657359cb625c412a48b6e1d6d41c29bd` | Apache-2.0 (`tessdata/LICENSE`) | `9adfde6b51ba4b97efd10ea37c3070fd3fc2bad7815e81f5c3c198cd96216cc9` |
| `tessdata/eng.traineddata` | `tesseract-ocr/tessdata_fast` @ `87416418657359cb625c412a48b6e1d6d41c29bd` | Apache-2.0 (`tessdata/LICENSE`) | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |

`tessdata_fast` is 6.2 MB for both languages; the same files in `tessdata_best` are 24 MB.

## Packages

| Package                                         | Used for                                                  | Licence                                                                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tesseract.js` 7.0.0, `tesseract.js-core` 7.0.0 | OCR; the core is Tesseract and Leptonica compiled to WASM | Apache-2.0; Leptonica is BSD-2-Clause                                                                                                                                       |
| `@hyzyla/pdfium` 3.0.1                          | PDF text and page rendering, as WASM                      | MIT; PDFium is BSD-3-Clause and Apache-2.0. Its bundled parts (FreeType under FTL, libjpeg-turbo, OpenJPEG and others) are listed in the package's `THIRD_PARTY_NOTICES.md` |
| `jpeg-js` 0.4.4                                 | JPEG decoding                                             | BSD-3-Clause                                                                                                                                                                |
| `pngjs` 7.0.0                                   | PNG decoding                                              | MIT                                                                                                                                                                         |
| `pdf-lib` 1.17.1, `@pdf-lib/fontkit` 1.1.1      | Generating the benchmark (development only)               | MIT                                                                                                                                                                         |

`mupdf` was rejected because it is AGPL-3.0. No native binaries are needed.
