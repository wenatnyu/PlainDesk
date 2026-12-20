# Changelog

## 0.2.1 · Early Preview

- Fixed spreadsheet results for empty cells, zero, text, booleans and errors. Direct references and ranges now agree for the supported aggregate functions. Added tests for recalculation and saved values.
- Added local protection before overwriting an existing file. **File → Revert to Original…** restores the backup, and a second revert can recover the last saved file.
- Limited older Office files and documents with detected compatibility issues to recovery drafts in the background. The first manual overwrite now asks for confirmation.
- Removed the machine-specific converter lookup. LibreOffice remains optional for DOC, XLS and PPT.
- Added local Apple silicon, Intel and universal builds, archive verification, regression tests, contribution guidance and the MIT license.

## 0.2.0

- Added recovery drafts, optional background saves, independent windows, recent files and system, light and dark appearances.
- Improved Word lists and table layout, spreadsheet styles and dates, and presentation text and theme handling.

## 0.1.2

- Added in-place saving with ⌘S, Save As with ⇧⌘S and checks for external edits.
