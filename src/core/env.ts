declare const process: { env: { NODE_ENV?: string } };

/** True unless a bundler has inlined NODE_ENV as "production". Read through
 * try/catch (not `typeof process`) so the check survives bundlers that replace
 * the expression but ship no `process` global. Unbundled browsers: false.
 */
export const isDev: boolean = (() => {
  try {
    return process.env.NODE_ENV !== "production";
  } catch {
    return false;
  }
})();
