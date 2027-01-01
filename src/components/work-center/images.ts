// Normal pictures scale to 2048px. Keep enough columns to read a scrolling screenshot.
export function dimensions(width: number, height: number) {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const target =
    long / short > 2.5 ? Math.max(2048 / long, 1080 / short) : 2048 / long;
  const scale = Math.min(
    1,
    target,
    8192 / long,
    Math.sqrt(12000000 / (width * height)),
  );
  return [Math.floor(width * scale), Math.floor(height * scale)] as const;
}
export async function prepareImage(file: File) {
  if (
    !file.type.startsWith("image/") ||
    file.type === "image/svg+xml" ||
    file.size > 20 * 1024 * 1024
  )
    throw new Error("เลือกรูปจากกล้องหรือภาพหน้าจอขนาดไม่เกิน 20 MB");
  const img = new Image();
  const url = URL.createObjectURL(file);
  try {
    img.src = url;
    await img.decode().catch(() => {
      throw new Error("เปิดรูปนี้ไม่ได้ ลองเปลี่ยนเป็นภาพหน้าจอหรือไฟล์ JPG");
    });
    const [w, h] = dimensions(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx || !w || !h) throw new Error("ย่อรูปไม่ได้ ลองเลือกรูปที่เล็กลง");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    for (const quality of [0.85, 0.76, 0.68]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", quality),
      );
      if (blob && blob.size <= 2 * 1024 * 1024) return blob;
    }
    throw new Error("รูปยังใหญ่เกินไป ลองครอบเฉพาะส่วนที่ต้องการแจ้ง");
  } finally {
    URL.revokeObjectURL(url);
  }
}
