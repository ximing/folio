import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ShelfService } from '../../src/services/shelf.service';
import { DiscoverService } from '../../src/services/discover.service';

const api = vi.hoisted(() => ({
  listTags: vi.fn().mockResolvedValue([]),
  listCategories: vi.fn().mockResolvedValue([]),
  listBooks: vi.fn(),
  listSyncJobs: vi.fn(),
  createSyncJob: vi.fn(),
}));

vi.mock('../../src/lib/api', () => ({ client: api }));
vi.mock('../../src/components/toast', () => ({ toast: vi.fn() }));
vi.mock('@rabjs/react', () => ({ Service: class {}, resolve: vi.fn() }));

function pendingPage() {
  let finish!: (data: unknown) => void;
  const promise = new Promise((resolve) => { finish = resolve; });
  return { promise, finish };
}

beforeEach(() => vi.clearAllMocks());

describe('mobile library', () => {
  it('ignores a late response after changing filters', async () => {
    const shelf = new ShelfService();
    const old = pendingPage();
    api.listBooks.mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ items: [{ id: 'new' }], total: 1 });
    const first = shelf.loadInitial();
    await shelf.applyFilters({ serialStatus: 'completed' });
    old.finish({ items: [{ id: 'old' }], total: 20 });
    await first;
    expect(shelf.books.map((book) => book.id)).toEqual(['new']);
    expect(shelf.total).toBe(1);
    expect(shelf.loading).toBe(false);
  });

  it('keeps queue filters and page in sync when requests overlap', async () => {
    const service = new DiscoverService();
    const old = pendingPage();
    api.listSyncJobs.mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ items: [{ id: 'failed' }], total: 27 });
    const first = service.loadJobs();
    await service.selectJobs('failed', 2);
    old.finish({ items: [], total: 0 });
    await first;
    expect(api.listSyncJobs).toHaveBeenLastCalledWith({ page: 2, pageSize: 20, status: 'failed' });
    expect(service.jobs[0]?.id).toBe('failed');
    expect(service.jobsTotal).toBe(27);
  });

  it('returns to the last available page when the filtered queue shrinks', async () => {
    const service = new DiscoverService();
    api.listSyncJobs.mockResolvedValueOnce({ items: [], total: 20 })
      .mockResolvedValueOnce({ items: [{ id: 'remaining' }], total: 20 });
    await service.selectJobs('pending', 2);
    expect(service.jobPage).toBe(1);
    expect(service.jobs[0]?.id).toBe('remaining');
    expect(service.jobsLoading).toBe(false);
  });

  it('submits a trimmed URL once and returns to the latest tasks', async () => {
    const service = new DiscoverService();
    service.jobStatus = 'failed';
    service.jobPage = 3;
    api.createSyncJob.mockResolvedValueOnce({ id: 'new' });
    const item = { url: ' https://example.org/book/1 ' };
    await Promise.all([service.enqueueSync(item), service.enqueueSync(item)]);
    expect(api.createSyncJob).toHaveBeenCalledExactlyOnceWith({ url: item.url.trim() });
    expect(service.jobStatus).toBeUndefined();
    expect(service.jobPage).toBe(1);
    expect(service.jobs[0]?.id).toBe('new');
  });
});
