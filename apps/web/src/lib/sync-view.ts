import type { BookDetail, CreateSyncJobInput, SyncJob } from '@folio/dto';
import { formatDateTime } from './format.js';

type Job = Pick<SyncJob, 'repairMissing' | 'autoRefresh' | 'status' | 'failedChapters' | 'nextRetryAt'>;

export function jobKind(job: Job) {
  if (job.repairMissing) return job.autoRefresh ? '自动补章' : '智能补章';
  return job.autoRefresh ? '自动追更' : '书源同步';
}

export function isJobActive(job: Job) {
  return job.status === 'running' || job.status === 'pending';
}

export function jobLabel(job: Job) {
  switch (job.status) {
    case 'pending': return job.nextRetryAt ? '待重试' : '排队中';
    case 'running': return job.repairMissing ? '补章中' : '同步中';
    case 'partial_completed': return job.repairMissing ? '仍有缺章' : '部分缺章';
    case 'completed': return '已完成';
    case 'skipped': return '已跳过';
    case 'failed': return '失败';
    case 'cancelled': return '已取消';
  }
}

export function jobMessage(job: SyncJob) {
  const parts = [jobKind(job), jobLabel(job)];
  if (job.repairMissing && (job.status === 'partial_completed' || job.status === 'completed')) {
    parts.push(`已补 ${job.fetchedChapters} 章`);
  }
  if (job.status === 'running' && job.totalChapters) {
    parts.push(`${job.fetchedChapters} / ${job.totalChapters} 章`);
  }
  if (job.failedChapters > 0 && (job.status === 'pending' || job.status === 'partial_completed')) {
    parts.push(`剩余 ${job.failedChapters} 章`);
  }
  if (job.status === 'pending' && job.nextRetryAt) {
    parts.push(`${formatDateTime(job.nextRetryAt)} 自动重试`);
  }
  if (job.status === 'skipped' && job.skippedReason) parts.push(job.skippedReason);
  if (job.status === 'failed' && job.errorMessage) parts.push(job.errorMessage);
  return parts.join(' · ');
}

type RepairBook = Pick<BookDetail, 'id' | 'sourceUrl' | 'sourceId' | 'missingChapterCount'>;

export function repairRequest(book: RepairBook): CreateSyncJobInput | null {
  if (!book.missingChapterCount || !book.sourceId || !book.sourceUrl ||
      !/^https?:\/\//i.test(book.sourceUrl)) return null;
  return {
    bookId: book.id, url: book.sourceUrl, sourceId: book.sourceId, repairMissing: true,
  };
}
