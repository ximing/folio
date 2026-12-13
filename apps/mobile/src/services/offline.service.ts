import { resolve, Service } from '@rabjs/react';
import { toast } from '../components/toast';
import { humanError } from '../lib/errors';
import {
  clearAllOfflineCache,
  downloadOfflineBook,
  getOfflineCacheStats,
  removeOfflineBook,
  type OfflineBookMeta,
} from '../lib/offline-storage';

export class OfflineService extends Service {
  books: Record<string, OfflineBookMeta> = {};
  totalBytes = 0;
  downloading: Record<string, 'chapters' | 'downloading' | 'saving'> = {};
  loaded = false;

  get bookCount(): number {
    return Object.keys(this.books).length;
  }

  isCached(bookId: string): boolean {
    return Boolean(this.books[bookId]);
  }

  getMeta(bookId: string): OfflineBookMeta | null {
    return this.books[bookId] ?? null;
  }

  async refresh(): Promise<void> {
    try {
      const stats = await getOfflineCacheStats();
      const map: Record<string, OfflineBookMeta> = {};
      for (const item of stats.books) {
        map[item.bookId] = item;
      }
      this.books = map;
      this.totalBytes = stats.totalBytes;
      this.loaded = true;
    } catch {
      this.loaded = true;
    }
  }

  async download(bookId: string, title: string): Promise<OfflineBookMeta | null> {
    if (this.downloading[bookId]) return null;
    this.downloading = { ...this.downloading, [bookId]: 'chapters' };
    try {
      const meta = await downloadOfflineBook({
        bookId,
        title,
        onProgress: (stage) => {
          this.downloading = { ...this.downloading, [bookId]: stage };
        },
      });
      await this.refresh();
      toast(`《${title}》已离线缓存`);
      return meta;
    } catch (err) {
      toast(humanError(err, '离线缓存失败'));
      return null;
    } finally {
      const next = { ...this.downloading };
      delete next[bookId];
      this.downloading = next;
    }
  }

  async remove(bookId: string): Promise<void> {
    await removeOfflineBook(bookId);
    await this.refresh();
    toast('已清理本书离线缓存');
  }

  async clearAll(): Promise<void> {
    await clearAllOfflineCache();
    this.books = {};
    this.totalBytes = 0;
    toast('已清空全部离线缓存');
  }
}

export function offlineService(): OfflineService {
  return resolve(OfflineService);
}
