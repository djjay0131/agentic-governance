// Platform driver loader. Only GitHub is implemented; the two other platforms
// this package has encountered fail loudly rather than silently weakening the
// gate (a platform that cannot enforce a piece is a FAIL, never a passing SKIP).

export async function loadDriver(platform) {
  if (platform === 'github') return import('./github.mjs');
  if (platform === 'gitlab' || platform === 'azure-devops') {
    throw new Error('driver not implemented');
  }
  throw new Error(`driver not implemented: unknown platform "${platform}"`);
}
