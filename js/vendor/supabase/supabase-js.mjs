/* PhysiX Academy — ESM entry for the vendored Supabase browser build.
 *
 * The upstream package's ESM entry (dist/index.mjs) imports five sibling
 * packages by bare specifier, which a no-build static site cannot resolve.
 * The official single-file browser build is UMD (dist/umd/supabase.js,
 * vendored byte-identical beside this file; version + SHA-256 recorded in
 * docs/phase4b-vendor.md). A UMD file's top-level `var` only reaches the
 * global scope as a CLASSIC script, so this wrapper injects it once, as a
 * same-origin script tag (CSP script-src 'self' covers it), and re-exports
 * the global as ESM.
 *
 * DARK BUILD: nothing imports this file while CLOUD_CONFIG.enabled is
 * false; the ~218 KB bundle is fetched lazily at that point and never
 * before. It is not part of the initial payload (blueprint 19.6).
 */

let cached = null;
let loading = null;

function inject() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./supabase.js', import.meta.url).href;
    script.onload = resolve;
    script.onerror = () => reject(new Error('vendored supabase build failed to load'));
    document.head.appendChild(script);
  });
}

/* Resolves to the vendored supabase global. Loads it at most once;
   concurrent callers share one load; a failed load may be retried. */
export function getSupabase() {
  if (cached) return Promise.resolve(cached);
  if (!loading) {
    loading = inject()
      .then(() => {
        const g = globalThis.supabase;
        if (!g || typeof g.createClient !== 'function') {
          throw new Error('vendored supabase build did not initialise');
        }
        cached = g;
        return g;
      })
      .catch((err) => {
        loading = null;
        throw err;
      });
  }
  return loading;
}

export default getSupabase;
