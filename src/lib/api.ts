// Session token held strictly in memory (never stored in localStorage/sessionStorage)
let sessionToken: string | null = null;

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function getSessionToken(): string | null {
  return sessionToken;
}

export async function apiRequest<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (sessionToken) {
    headers['Authorization'] = `Bearer ${sessionToken}`;
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || 'Unexpected server response.' };
  }
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status})`));
  }
  return data as T;
}

export async function uploadFileResumable(params: {
  file: File;
  category: 'audio_master' | 'artwork' | 'payment_proof' | 'deliverable' | 'inspiration' | 'document' | 'avatar';
  releaseId?: string;
  artworkRequestId?: string;
  onProgress?: (percent: number) => void;
}): Promise<{ fileId: string; originalName: string; sizeBytes: number; sha256: string; duplicateWarning: string | null; previewUrl: string }> {
  const CHUNK_SIZE = 512 * 1024; // 512 KB chunks for resilient mobile/slow-network uploads
  const totalChunks = Math.max(1, Math.ceil(params.file.size / CHUNK_SIZE));

  const init = await apiRequest<{ uploadId: string }>('/api/uploads/init', {
    method: 'POST',
    body: JSON.stringify({
      filename: params.file.name,
      mimeType: params.file.type || 'application/octet-stream',
      totalSize: params.file.size,
      totalChunks,
      category: params.category,
      releaseId: params.releaseId || '',
    }),
  });

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE;
    const end = Math.min(params.file.size, start + CHUNK_SIZE);
    const slice = params.file.slice(start, end);
    const arrayBuffer = await slice.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    for (let j = 0; j < bytes.byteLength; j++) {
      binary += String.fromCharCode(bytes[j]);
    }
    const dataBase64 = btoa(binary);

    // Retry each chunk up to 2 times on transient failure
    let sent = false;
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await apiRequest(`/api/uploads/${init.uploadId}/chunk`, {
          method: 'POST',
          body: JSON.stringify({ chunkIndex: i, dataBase64 }),
        });
        sent = true;
        break;
      } catch (e) {
        lastError = e instanceof Error ? e : new Error('Chunk upload failed');
      }
    }
    if (!sent) throw lastError || new Error('Upload interrupted. Please retry.');
    params.onProgress?.(Math.round(((i + 1) / totalChunks) * 95));
  }

  const completed = await apiRequest<{
    fileId: string;
    originalName: string;
    sizeBytes: number;
    sha256: string;
    duplicateWarning: string | null;
    previewUrl: string;
  }>(`/api/uploads/${init.uploadId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ artworkRequestId: params.artworkRequestId || '' }),
  });

  params.onProgress?.(100);
  return completed;
}

export async function downloadAuthenticatedBlob(url: string, filename: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (sessionToken) headers['Authorization'] = `Bearer ${sessionToken}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Download failed.' }));
    throw new Error(err.error || 'Download failed.');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}
