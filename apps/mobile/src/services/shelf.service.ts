import { resolve, Service } from '@rabjs/react';
import type {
  Book,
  BookCategory,
  BookSerialStatus,
  BookSort,
  CategoryCount,
  TagCount,
} from '@folio/dto';
import { client } from '../lib/api';
import { humanError } from '../lib/errors';

const PAGE_SIZE = 24;

export type CategoryFilter = '' | BookCategory | 'uncategorized';

export class ShelfService extends Service {
  books: Book[] = [];
  total = 0;
  tags: TagCount[] = [];
  categories: CategoryCount[] = [];

  loading = false;
  refreshing = false;
  loadingMore = false;
  error: string | null = null;

  query = '';
  sort: BookSort = 'last_read_desc';
  category: CategoryFilter = '';
  serialStatus: '' | BookSerialStatus = '';
  selectedTag = '';

  get hasMore(): boolean {
    return this.books.length < this.total;
  }

  get activeFilterCount(): number {
    let count = 0;
    if (this.category) count += 1;
    if (this.serialStatus) count += 1;
    if (this.selectedTag) count += 1;
    return count;
  }

  private revision = 0;

  async loadInitial(): Promise<void> {
    await this.reload('initial');
  }

  async refresh(silent = false): Promise<void> {
    await this.reload(silent ? 'silent' : 'pull');
  }

  // A filter change supersedes all earlier requests, including pagination.
  private async reload(mode: 'initial' | 'silent' | 'pull'): Promise<void> {
    const revision = ++this.revision;
    this.loading = mode !== 'pull';
    this.refreshing = mode === 'pull';
    this.loadingMore = false;
    this.error = null;
    try {
      const [list, tags, categories] = await Promise.all([
        this.fetchPage(0),
        client.listTags().catch(() => this.tags),
        client.listCategories().catch(() => this.categories),
      ]);
      if (revision !== this.revision) return;
      this.books = list.items;
      this.total = list.total;
      this.tags = tags;
      this.categories = categories;
    } catch (err) {
      if (revision === this.revision && (mode !== 'silent' || !this.books.length)) {
        this.error = humanError(err, '加载书库失败');
      }
    } finally {
      if (revision === this.revision) {
        this.loading = false;
        this.refreshing = false;
      }
    }
  }

  async loadMore(): Promise<void> {
    if (this.loading || this.refreshing || this.loadingMore || !this.hasMore) return;
    const revision = this.revision;
    this.loadingMore = true;
    try {
      const res = await this.fetchPage(this.books.length);
      if (revision !== this.revision) return;
      const seen = new Set(this.books.map((b) => b.id));
      const merged = [...this.books];
      for (const item of res.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
      this.books = merged;
      this.total = res.total;
    } catch {
      // Keep current list on pagination failure.
    } finally {
      if (revision === this.revision) this.loadingMore = false;
    }
  }

  setQuery(q: string): void {
    this.query = q;
  }

  async applyFilters(next: {
    query?: string;
    sort?: BookSort;
    category?: CategoryFilter;
    serialStatus?: '' | BookSerialStatus;
    selectedTag?: string;
  }): Promise<void> {
    if (next.query !== undefined) this.query = next.query;
    if (next.sort !== undefined) this.sort = next.sort;
    if (next.category !== undefined) this.category = next.category;
    if (next.serialStatus !== undefined) this.serialStatus = next.serialStatus;
    if (next.selectedTag !== undefined) this.selectedTag = next.selectedTag;
    this.books = [];
    this.total = 0;
    await this.loadInitial();
  }

  async resetFilters(): Promise<void> {
    this.query = '';
    this.category = '';
    this.serialStatus = '';
    this.selectedTag = '';
    this.books = [];
    this.total = 0;
    await this.loadInitial();
  }

  removeBookLocally(bookId: string): void {
    this.books = this.books.filter((b) => b.id !== bookId);
    this.total = Math.max(0, this.total - 1);
  }

  private fetchPage(offset: number) {
    return client.listBooks({
      q: this.query.trim() || undefined,
      sort: this.sort,
      category: this.category || undefined,
      serialStatus: this.serialStatus || undefined,
      tag: this.selectedTag || undefined,
      limit: PAGE_SIZE,
      offset,
    });
  }
}

export function shelfService(): ShelfService {
  return resolve(ShelfService);
}
