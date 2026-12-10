/** Triggers a browser download of `blob` under `filename`. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Defer revocation so the browser has started reading the object URL before it disappears.
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
