import { resolve, Service } from '@rabjs/react';
import type {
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
  jobsLoading = false;
  jobsRefreshing = false;
  jobsError: string | null = null;
  busyJobIds: Record<string, boolean> = {};

  setKeyword(value: string): void {
    this.keyword = value;
  }

  async search(rawKeyword?: string): Promise<void> {
    const q = (rawKeyword ?? this.keyword).trim();
    if (!q) {
      toast('请输入书名或作者');
      return;
    }
    this.keyword = q;
    this.searching = true;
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

  async enqueueSync(item: SourceSearchResult): Promise<SyncJob | null> {
    if (this.syncingUrls[item.url]) return null;
    this.syncingUrls = { ...this.syncingUrls, [item.url]: true };
    try {
      const job = await client.createSyncJob({
        sourceId: item.sourceId,
        url: item.url,
        title: item.title,
        author: item.author || undefined,
      });
      toast(`已加入同步队列：《${item.title}》`);
      this.jobs = [job, ...this.jobs.filter((j) => j.id !== job.id)];
      return job;
    } catch (err) {
      toast(humanError(err, '创建同步任务失败'));
      return null;
    } finally {
      const next = { ...this.syncingUrls };
      delete next[item.url];
      this.syncingUrls = next;
    }
  }

  async loadJobs(refresh = false): Promise<void> {
    if (refresh) this.jobsRefreshing = true;
    else this.jobsLoading = true;
    this.jobsError = null;
    try {
      const res = await client.listSyncJobs({ page: 1, pageSize: 50 });
      this.jobs = res.items;
      this.jobsTotal = res.total;
    } catch (err) {
      this.jobsError = humanError(err, '加载同步任务失败');
    } finally {
      this.jobsLoading = false;
      this.jobsRefreshing = false;
    }
  }

  async cancelJob(jobId: string): Promise<void> {
    if (this.busyJobIds[jobId]) return;
    this.busyJobIds = { ...this.busyJobIds, [jobId]: true };
    try {
      const updated = await client.cancelSyncJob(jobId);
      this.jobs = this.jobs.map((j) => (j.id === jobId ? updated : j));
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
