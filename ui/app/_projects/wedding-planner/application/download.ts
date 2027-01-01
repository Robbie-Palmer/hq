import { originalBrowserBackup } from "./browser-repository";

export function recoverBrowserBackup() {
  const original = originalBrowserBackup();
  if (original === null) throw new Error("No browser plan");
  downloadBackup(original);
}

export function downloadBackup(serialized: string): void {
  const file = new Blob([serialized], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `wedding-planner-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
