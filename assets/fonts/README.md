# Bundled PDF Fonts (E12 / E16 Inventory)

These TrueType font files are bundled locally inside the repository for deterministic PDF generation via `pdf-lib` and `@pdf-lib/fontkit` with **zero runtime network or CDN fetches** (`E12`).

## Inventory

| File | Family & Weight | Upstream Release | License | SHA-256 |
|---|---|---|---|---|
| `NotoSans-Regular.ttf` | Noto Sans Regular | `notofonts/latin-greek-cyrillic` `NotoSans-v2.015` (`hinted/ttf`) | `OFL-1.1` (`SIL Open Font License 1.1`) | `478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823` |
| `NotoSans-Bold.ttf` | Noto Sans Bold | `notofonts/latin-greek-cyrillic` `NotoSans-v2.015` (`hinted/ttf`) | `OFL-1.1` (`SIL Open Font License 1.1`) | `1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913` |
| `LICENSE` | SIL Open Font License 1.1 | `notofonts/latin-greek-cyrillic` `NotoSans-v2.015` (`OFL.txt`) | `OFL-1.1` | `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a` |

## Upstream Source

- Official release archive: `https://github.com/notofonts/latin-greek-cyrillic/releases/tag/NotoSans-v2.015` (`NotoSans-v2.015.zip`)
- Copyright: `Copyright 2022 The Noto Project Authors (https://github.com/notofonts/latin-greek-cyrillic)`

## Romanian Diacritics Coverage (`E12`)

Both `NotoSans-Regular.ttf` and `NotoSans-Bold.ttf` contain native Unicode glyph mappings for all required Romanian diacritics:

- Lowercase: `ă` (`U+0103`), `â` (`U+00E2`), `î` (`U+00EE`), `ș` (`U+0219`), `ț` (`U+021B`)
- Uppercase: `Ă` (`U+0102`), `Â` (`U+00C2`), `Î` (`U+00CE`), `Ș` (`U+0218`), `Ț` (`U+021A`)

## Compatibility Note (`E16`)

`OFL-1.1` permits bundling and embedding the Font Software inside MIT-licensed software and generated PDF documents without altering the MIT license of the application code, provided the font copyright notice and `LICENSE` text are preserved and the font files themselves are not sold by themselves.
