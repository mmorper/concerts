/** Vite's `?raw` import, as vitest serves it: the file's text. Tests use it to read wrangler.toml. */
declare module "*?raw" {
  const text: string;
  export default text;
}
