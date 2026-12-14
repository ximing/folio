import type { CatalogSummary } from '@folio/dto';
import { Cloud, HardDrive, RefreshCw, Wrench } from 'lucide-react';
import { Link } from 'react-router';

function size(bytes: number | null | undefined) {
  if (bytes == null || !Number.isFinite(bytes)) return '未知';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} GiB`;
}

function count(value: number) {
  return (value ?? 0).toLocaleString('zh-CN');
}

export function LibraryStorage({ summary }: { summary: CatalogSummary }) {
  const remote = summary.storageDriver === 's3';
  const hasArchive = remote || summary.s3BookCount > 0;
  const saved = summary.s3LogicalBytes - summary.storageUsedBytes;
  const ratio = summary.s3LogicalBytes > 0 ? Math.abs(saved / summary.s3LogicalBytes) : 0;
  const limit = summary.storageLimitBytes;
  return (
    <section className="library-storage" aria-label="我的书库存储与自动同步">
      <div className="library-storage-main">
        <div className="storage-volume">
          <div className="storage-label">
            {hasArchive ? <Cloud size={15} /> : <HardDrive size={15} />}
            {hasArchive ? '我的 OSS 用量' : '我的本地正文'}
            {hasArchive && <span className="badge">Zstd 9</span>}
          </div>
          <div className="storage-amount">
            <strong>{size(hasArchive ? summary.storageUsedBytes : summary.libraryLogicalBytes)}</strong>
            {hasArchive && <span>{count(summary.s3BookCount)} 本</span>}
          </div>
          {hasArchive && (
            <div className="storage-line">
              <span>原文 {size(summary.s3LogicalBytes)}</span>
              {summary.s3LogicalBytes > 0 && (
                <span className={saved > 0 ? 'storage-saved' : undefined}>
                  {saved < 0 ? '增加' : '节省'} {size(Math.abs(saved))}（{(ratio * 100).toFixed(1)}%）
                </span>
              )}
            </div>
          )}
          {hasArchive && summary.libraryLogicalBytes > summary.s3LogicalBytes && (
            <span>另有本地正文 {size(summary.libraryLogicalBytes - summary.s3LogicalBytes)}</span>
          )}
        </div>
        <div className="storage-automation">
          <div className="storage-line">
            <RefreshCw size={14} />
            <span>自动追更</span>
            <span className={summary.autoRefreshEnabled ? 'badge badge-success' : 'badge'}>
              {summary.autoRefreshEnabled ? '已开启' : '已关闭'}
            </span>
            <span>{count(summary.activeRefreshes)} 项排队或执行中</span>
          </div>
          <div className="storage-line">
            <Wrench size={14} />
            <span>智能补章</span>
            <span className={summary.autoRepairEnabled ? 'badge badge-success' : 'badge'}>
              {summary.autoRepairEnabled ? '自动执行' : '仅手动'}
            </span>
            <span>{count(summary.activeRepairs)} 项排队或执行中</span>
          </div>
          {summary.missingChapters > 0 ? (
            <div className="storage-line storage-missing">
              <span>{count(summary.missingBooks)} 本书共缺 {count(summary.missingChapters)} 章</span>
              <Link to="/?missing=1" style={{ textDecoration: 'underline' }}>查看缺章书籍</Link>
            </div>
          ) : <span>书库暂无缺章</span>}
        </div>
      </div>
      <div className="storage-limits">
        {hasArchive && (
          <span className={summary.storageBudgetPaused ? 'storage-paused' : undefined}>
            全站 OSS 上限 {limit == null ? '未设置' : size(limit)}
            {summary.storageBudgetPaused ? ' · 已达上限，暂停自动入库' : limit != null ? ' · 未达上限' : ''}
          </span>
        )}
        {!remote && hasArchive && <span>新书存入本地</span>}
        {hasArchive && summary.cacheMaxBytes > 0 && <span>热缓存上限 {size(summary.cacheMaxBytes)}</span>}
        <span className={summary.diskSafetyPaused ? 'storage-paused' : undefined}>
          本地磁盘剩余 {size(summary.diskFreeBytes)} · 保护阈值 {size(summary.diskMinFreeBytes)}
          {summary.diskSafetyPaused && ' · 暂停自动入库'}
        </span>
      </div>
    </section>
  );
}
