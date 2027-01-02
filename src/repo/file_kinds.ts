export const DELIMITED_EXTENSIONS: readonly string[] = ["csv", "tsv"];
export const WORKBOOK_EXTENSIONS: readonly string[] = ["xlsx", "xlsm"];
export const PARQUET_EXTENSIONS: readonly string[] = ["parquet"];
export const SQLITE_EXTENSIONS: readonly string[] = ["sqlite", "sqlite3", "db"];
export const NOTEBOOK_EXTENSIONS: readonly string[] = ["ipynb"];
export const UNREADABLE_DATA_EXTENSIONS: readonly string[] = ["xls", "feather"];

export const TABLE_EXTENSIONS: readonly string[] = [
  ...DELIMITED_EXTENSIONS,
  ...WORKBOOK_EXTENSIONS,
  ...PARQUET_EXTENSIONS,
  ...SQLITE_EXTENSIONS,
];

export function endingIn(extensions: readonly string[]): RegExp {
  return new RegExp(`\\.(${extensions.join("|")})$`, "i");
}
