export const stableVersion = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/;

export function newer(version, prior) {
  for (const value of [version, prior]) {
    if (typeof value !== 'string' || !stableVersion.test(value)) throw new Error('Invalid stable version');
  }
  const want = version.split('.').map(BigInt), have = prior.split('.').map(BigInt);
  const i = want.findIndex((n, index) => n !== have[index]);
  return i >= 0 && want[i] > have[i];
}
