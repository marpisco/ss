const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;

export function formatSize(n: number): string {
  if (n < KIB) return `${n} B`;
  if (n < MIB) return `${(n / KIB).toFixed(1)} KiB`;
  return n < GIB ? `${(n / MIB).toFixed(1)} MiB` : `${(n / GIB).toFixed(1)} GiB`;
}
