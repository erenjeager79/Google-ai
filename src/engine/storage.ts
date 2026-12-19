import type { ChunkSlice, DownloadTask, SegmentRecord, StorageStats } from '../types.ts';

const DB_NAME = 'conduit-download-engine';
const DB_VERSION = 1;

const STORE_TASKS = 'tasks';
const STORE_SEGMENTS = 'segments';
const STORE_CHUNKS = 'chunks';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains(STORE_TASKS)) {
        db.createObjectStore(STORE_TASKS, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORE_SEGMENTS)) {
        const segStore = db.createObjectStore(STORE_SEGMENTS, { keyPath: 'id' });
        segStore.createIndex('by_task', 'taskId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const chunkStore = db.createObjectStore(STORE_CHUNKS, { keyPath: 'id' });
        chunkStore.createIndex('by_task', 'taskId', { unique: false });
        chunkStore.createIndex('by_task_segment', ['taskId', 'segmentIndex'], { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open IndexedDB storage.'));
    };
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

export async function getAllTasks(): Promise<DownloadTask[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_TASKS, 'readonly');
  const tasks = await reqPromise<DownloadTask[]>(tx.objectStore(STORE_TASKS).getAll());
  return tasks || [];
}

export async function saveTask(task: DownloadTask): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_TASKS, 'readwrite');
  tx.objectStore(STORE_TASKS).put(task);
  await txDone(tx);
}

export async function getSegmentsForTask(taskId: string): Promise<SegmentRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_SEGMENTS, 'readonly');
  const idx = tx.objectStore(STORE_SEGMENTS).index('by_task');
  const rows = await reqPromise<SegmentRecord[]>(idx.getAll(taskId));
  return (rows || []).sort((a, b) => a.index - b.index);
}

export async function saveSegments(segments: SegmentRecord[]): Promise<void> {
  if (segments.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORE_SEGMENTS, 'readwrite');
  const store = tx.objectStore(STORE_SEGMENTS);
  for (const seg of segments) {
    store.put(seg);
  }
  await txDone(tx);
}

export async function saveChunkSlice(slice: ChunkSlice): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CHUNKS, 'readwrite');
  tx.objectStore(STORE_CHUNKS).put(slice);
  await txDone(tx);
}

export async function getNextChunkSeq(taskId: string, segmentIndex: number): Promise<number> {
  const db = await openDb();
  const tx = db.transaction(STORE_CHUNKS, 'readonly');
  const idx = tx.objectStore(STORE_CHUNKS).index('by_task_segment');
  const keys = await reqPromise<IDBValidKey[]>(idx.getAllKeys([taskId, segmentIndex]));
  return keys.length;
}

export async function iterateTaskChunks(
  taskId: string,
  segmentCount: number,
  onChunk: (slice: ChunkSlice) => void | Promise<void>
): Promise<void> {
  const db = await openDb();

  for (let segIdx = 0; segIdx < segmentCount; segIdx++) {
    const tx = db.transaction(STORE_CHUNKS, 'readonly');
    const idx = tx.objectStore(STORE_CHUNKS).index('by_task_segment');
    const slices = await reqPromise<ChunkSlice[]>(idx.getAll([taskId, segIdx]));
    slices.sort((a, b) => a.seq - b.seq);
    for (const s of slices) {
      await onChunk(s);
    }
  }
}

export async function assembleTaskBlob(
  taskId: string,
  segmentIndexes: number[],
  mimeType: string
): Promise<Blob> {
  const db = await openDb();
  const parts: BlobPart[] = [];

  for (const segIdx of segmentIndexes) {
    const tx = db.transaction(STORE_CHUNKS, 'readonly');
    const idx = tx.objectStore(STORE_CHUNKS).index('by_task_segment');
    const slices = await reqPromise<ChunkSlice[]>(idx.getAll([taskId, segIdx]));
    slices.sort((a, b) => a.seq - b.seq);
    for (const slice of slices) {
      parts.push(slice.data);
    }
  }

  return new Blob(parts, { type: mimeType || 'application/octet-stream' });
}

export async function deleteChunksForTask(taskId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CHUNKS, 'readwrite');
  const idx = tx.objectStore(STORE_CHUNKS).index('by_task');
  const keys = await reqPromise<IDBValidKey[]>(idx.getAllKeys(taskId));
  const store = tx.objectStore(STORE_CHUNKS);
  for (const k of keys) {
    store.delete(k);
  }
  await txDone(tx);
}

export async function deleteSegmentsForTask(taskId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SEGMENTS, 'readwrite');
  const idx = tx.objectStore(STORE_SEGMENTS).index('by_task');
  const keys = await reqPromise<IDBValidKey[]>(idx.getAllKeys(taskId));
  const store = tx.objectStore(STORE_SEGMENTS);
  for (const k of keys) {
    store.delete(k);
  }
  await txDone(tx);
}

export async function deleteTaskCompletely(taskId: string): Promise<void> {
  await deleteChunksForTask(taskId);
  await deleteSegmentsForTask(taskId);
  const db = await openDb();
  const tx = db.transaction(STORE_TASKS, 'readwrite');
  tx.objectStore(STORE_TASKS).delete(taskId);
  await txDone(tx);
}

export async function getStorageStats(): Promise<StorageStats> {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return {
        usageBytes: est.usage || 0,
        quotaBytes: est.quota || 0,
        available: true,
      };
    } catch {
      // Fallback below
    }
  }
  return { usageBytes: 0, quotaBytes: 0, available: false };
}
