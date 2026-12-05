/**
 * Resolution of the files that are shipped in `public/`.
 *
 * The build uses a relative base (`base: './'`), so the application can be
 * hosted in a sub directory without rewriting any URLs.  A plain relative
 * path is not enough though: `fetch('models/cars/x.glb')` is resolved
 * against the *document* URL, which loses the last path segment when the
 * document is served from a directory without a trailing slash.
 *
 * `assetUrl()` therefore resolves the path against the Vite base URL first
 * and only then against the document, so the result is always correct.
 */

/** The base URL the build was configured with (`./` for a relative deploy). */
const base = (import.meta.env?.BASE_URL as string | undefined) ?? './';

/**
 * Builds an absolute URL for a file in `public/`.
 *
 * @param path path relative to the public root, e.g. `audio/engine.ogg`
 */
export function assetUrl(path: string): string {
  const clean = path.replace(/^\/+/, '');
  try {
    const root = new URL(base, document.baseURI);
    // make sure the base is treated as a directory
    if (!root.pathname.endsWith('/')) root.pathname += '/';
    return new URL(clean, root).href;
  } catch {
    return clean;
  }
}
