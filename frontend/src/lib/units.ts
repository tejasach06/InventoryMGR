export function formatMemory(memoryMb: number): string {
  const gb = memoryMb / 1024;
  const rounded = Math.round(gb * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} GB`;
}

export function formatDiskSize(gb: number): string {
  if (gb >= 1024 && gb % 1024 === 0) return `${gb / 1024} TB`;
  return `${gb} GB`;
}

export function formatDisks(diskGb: number[]): string {
  if (!diskGb.length) return '—';
  return diskGb.map(formatDiskSize).join(', ');
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const val = bytes / Math.pow(k, i);
  const formatted = val % 1 === 0 ? String(val) : val.toFixed(1);
  return `${formatted} ${sizes[i]}`;
}
