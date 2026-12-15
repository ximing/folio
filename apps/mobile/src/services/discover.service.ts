import { resolve, Service } from '@rabjs/react';
import type {
  CreateSyncJobInput,
  SyncJobStatus,
  SourceSearchError,
  SourceSearchResult,
  SyncJob,
} from '@folio/dto';
import { toast } from '../components/toast';
import { client } from '../lib/api';
import { humanError } from '../lib/errors';

export class DiscoverService extends Service {
  // Search state
  keyword = '';
  searching = false;
  hasSearched = false;
  results: SourceSearchResult[] = [];
  searchErrors: SourceSearchError[] = [];
  searchErrorMsg: string | null = null;
  syncingUrls: Record<string, boolean> = {};

  // Sync jobs state
  jobs: SyncJob[] = [];
  jobsTotal = 0;
  jobStatus: SyncJobStatus | undefined = undefined;
  jobPage = 1;
  readonly pageSize = 20;
  private jobRevision = 0;
  private polling = false;
  jobsLoading = false;
  jobsRefreshing = false;
  jobsError: string | null = null;
  busyJobIds: Record<string, boolean> = {};

  setKeyword(value: string): void {
    this.keyword = value;
  }

  async search(rawKeyword?: string): Promise<void> {
    if (this.searching) return;
    const q = (rawKeyword ?? this.keyword).trim();
    if (!q) {
      toast('请输入书名或作者');
      return;
    }
    this.keyword = q;
    this.searching = true;
    this.results = [];
    this.searchErrors = [];
    this.searchErrorMsg = null;
    try {
      const res = await client.searchSources(q);
      this.results = res.results;
      this.searchErrors = res.errors;
      this.hasSearched = true;
    } catch (err) {
      this.searchErrorMsg = humanError(err, '搜索书源失败');
      toast(this.searchErrorMsg);
    } finally {
      this.searching = false;
    }
  }

  async enqueueSync(item: SourceSearchResult | { url: string }): Promise<SyncJob | null> {
    const url = item.url.trim();
    if (this.syncingUrls[url]) return null;
    const input: CreateSyncJobInput = 'sourceId' in item
      ? { url, sourceId: item.sourceId, title: item.title, author: item.author || undefined }
      : { url };
    this.syncingUrls = { ...this.syncingUrls, [url]: true };
    try {
      const job = await client.createSyncJob(input);
      toast(input.title ? `已加入同步队列：《${input.title}》` : '已加入同步队列');
      if (this.jobStatus || this.jobPage !== 1) this.jobs = [];
      this.jobStatus = undefined;
      this.jobPage = 1;
      this.jobs = [job, ...this.jobs.filter((j) => j.id !== job.id)];
      return job;
    } catch (err) {
      toast(humanError(err, '创建同步任务失败'));
      return null;
    } finally {
      const next = { ...this.syncingUrls };
      delete next[url];
      this.syncingUrls = next;
    }
  }

  async loadJobs(refresh = false, quiet = false): Promise<void> {
    if (quiet && (this.polling || this.jobsLoading || this.jobsRefreshing)) return;
    const revision = ++this.jobRevision;
    this.polling = quiet;
    this.jobsRefreshing = refresh && !quiet;
    this.jobsLoading = !refresh && !quiet;
    if (!quiet) this.jobsError = null;
    try {
      const res = await client.listSyncJobs({
        status: this.jobStatus,
        page: this.jobPage,
        pageSize: this.pageSize,
      });
      if (revision !== this.jobRevision) return;
      const lastPage = Math.max(1, Math.ceil(res.total / this.pageSize));
      if (this.jobPage > lastPage) {
        this.jobPage = lastPage;
        await this.loadJobs();
        return;
      }
      this.jobs = res.items;
      this.jobsTotal = res.total;
      this.jobsError = null;
    } catch (err) {
      if (revision === this.jobRevision && !quiet) {
        this.jobsError = humanError(err, '加载同步任务失败');
      }
    } finally {
      if (revision === this.jobRevision) {
        this.jobsLoading = false;
        this.jobsRefreshing = false;
        this.polling = false;
      }
    }
  }

  async selectJobs(status?: SyncJobStatus, page = 1): Promise<void> {
    this.jobStatus = status;
    this.jobPage = page;
    this.jobs = [];
    this.jobsTotal = 0;
    await this.loadJobs();
  }

  async cancelJob(jobId: string): Promise<void> {
    if (this.busyJobIds[jobId]) return;
    this.busyJobIds = { ...this.busyJobIds, [jobId]: true };
    try {
      const updated = await client.cancelSyncJob(jobId);
      this.jobs = this.jobs.map((j) => (j.id === jobId ? updated : j));
      void this.loadJobs(true);
      toast('同步任务已取消');
    } catch (err) {
      toast(humanError(err, '取消任务失败'));
    } finally {
      const next = { ...this.busyJobIds };
      delete next[jobId];
      this.busyJobIds = next;
    }
  }

  async retryJob(jobId: string, mode: 'resume' | 'failed_chapters_only' | 'full' = 'resume'): Promise<void> {
    if (this.busyJobIds[jobId]) return;
    this.busyJobIds = { ...this.busyJobIds, [jobId]: true };
    try {
      const updated = await client.retrySyncJob(jobId, { mode });
      this.jobs = this.jobs.map((j) => (j.id === jobId ? updated : j));
      void this.loadJobs(true);
      toast('已重新提交同步任务');
    } catch (err) {
      toast(humanError(err, '重试任务失败'));
    } finally {
      const next = { ...this.busyJobIds };
      delete next[jobId];
      this.busyJobIds = next;
    }
  }
}

export function discoverService(): DiscoverService {
  return resolve(DiscoverService);
}
