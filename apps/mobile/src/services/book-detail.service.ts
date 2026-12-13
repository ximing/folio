import { resolve, Service } from '@rabjs/react';
import type { BookDetail, SyncJobChapterFailure, UpdateBookInput } from '@folio/dto';
import { toast } from '../components/toast';
import { client } from '../lib/api';
import { humanError } from '../lib/errors';
import { offlineService } from './offline.service';
import { shelfService } from './shelf.service';

export class BookDetailService extends Service {
  book: BookDetail | null = null;
  missingChapters: SyncJobChapterFailure[] = [];
  loading = false;
  saving = false;
  deleting = false;
  error: string | null = null;

  async load(bookId: string): Promise<void> {
    this.loading = true;
    this.error = null;
    try {
      const detail = await client.getBook(bookId);
      this.book = detail;
      if (detail.missingChapterCount > 0) {
        this.missingChapters = await client.listMissingChapters(bookId).catch(() => []);
      } else {
        this.missingChapters = [];
      }
    } catch (err) {
      this.error = humanError(err, '加载书籍详情失败');
    } finally {
      this.loading = false;
    }
  }

  async update(bookId: string, input: UpdateBookInput): Promise<boolean> {
    this.saving = true;
    try {
      const updated = await client.updateBook(bookId, input);
      if (this.book && this.book.id === bookId) {
        this.book = { ...this.book, ...updated };
      }
      toast('书籍信息已更新');
      void shelfService().refresh(true);
      return true;
    } catch (err) {
      toast(humanError(err, '保存修改失败'));
      return false;
    } finally {
      this.saving = false;
    }
  }

  async delete(bookId: string): Promise<boolean> {
    this.deleting = true;
    try {
      await client.deleteBook(bookId);
      await offlineService().remove(bookId).catch(() => undefined);
      shelfService().removeBookLocally(bookId);
      if (this.book?.id === bookId) {
        this.book = null;
      }
      toast('书籍已删除');
      return true;
    } catch (err) {
      toast(humanError(err, '删除书籍失败'));
      return false;
    } finally {
      this.deleting = false;
    }
  }
}

export function bookDetailService(): BookDetailService {
  return resolve(BookDetailService);
}
