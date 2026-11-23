export function readBlobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(Error("media_blob_read_failed"));
    reader.onerror = reader.onabort = () => reject(Error("media_blob_read_failed"));
    reader.readAsDataURL(blob);
  });
}
