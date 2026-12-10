/** Convex storage ids are lowercase alphanumeric. Anything else is rejected before the storage syscall. */
const STORAGE_ID_RE = /^[a-z0-9]{20,64}$/;

export function isStorageId(id: string | null): id is string {
  return !!id && STORAGE_ID_RE.test(id);
}

export async function dishImageResult(
  id: string | null,
  load: (storageId: string) => Promise<Blob | null>,
): Promise<Response> {
  if (!isStorageId(id)) {
    return new Response("Invalid id", { status: 400 });
  }
  try {
    const blob = await load(id);
    if (!blob) return new Response("Not found", { status: 404 });
    return new Response(blob, {
      status: 200,
      headers: {
        "Content-Type": blob.type || "image/jpeg",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return new Response("Invalid id", { status: 400 });
  }
}
