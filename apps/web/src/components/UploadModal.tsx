import type { Book } from '@folio/dto';
import { AlertCircle, FileText, Image as ImageIcon, Loader2, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { ApiError, api, type OnDuplicatePolicy } from '../lib/api';
import { guessBookMetadataFromFilename } from '../lib/filename-meta';
import { formatFileSize } from '../lib/format';
import { TagInput } from './TagInput';
import { useToast } from './Toast';

interface UploadModalProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (book: Book) => void;
  existingTags?: string[];
}

export function UploadModal({ open, onClose, onUploaded, existingTags = [] }: UploadModalProps) {
  const { notify } = useToast();
  const txtInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [onDuplicate, setOnDuplicate] = useState<OnDuplicatePolicy>('error');
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateHit, setDuplicateHit] = useState(false);

  useEffect(() => {
    if (!cover) {
      setCoverPreview(null);
      return;
    }
    const url = URL.createObjectURL(cover);
    setCoverPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [cover]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const resetForm = () => {
    setFile(null);
    setCover(null);
    setTitle('');
    setAuthor('');
    setDescription('');
    setTags([]);
    setOnDuplicate('error');
    setError(null);
    setDuplicateHit(false);
  };

  const handleClose = () => {
    if (submitting) return;
    resetForm();
    onClose();
  };

  const pickTxtFile = (picked: File | null | undefined) => {
    if (!picked) return;
    setError(null);
    setDuplicateHit(false);
    setFile(picked);
    const guessed = guessBookMetadataFromFilename(picked.name);
    if (guessed.title) setTitle(guessed.title);
    if (guessed.author) setAuthor(guessed.author);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) pickTxtFile(dropped);
  };

  const submitWithPolicy = async (policy: OnDuplicatePolicy) => {
    if (!file) {
      setError('请先选择需要上传的 TXT 小说文件。');
      return;
    }
    setSubmitting(true);
    setError(null);
    setDuplicateHit(false);
    try {
      const book = await api.uploadBook({
        file,
        cover,
        title: title.trim() || undefined,
        author: author.trim(),
        description: description.trim() || undefined,
        tags,
        onDuplicate: policy,
      });
      notify(`《${book.title}》已收入书库`, 'success');
      resetForm();
      onUploaded(book);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.code === 'DUPLICATE_BOOK') {
          setDuplicateHit(true);
        }
      } else {
        setError('上传失败，请稍后重试。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitWithPolicy(onDuplicate);
  };

  return (
    <div className="backdrop" onClick={handleClose} role="dialog" aria-modal="true" aria-label="上传小说">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">上传小说</h2>
          <button type="button" className="btn btn-ghost btn-icon" onClick={handleClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && (
              <div className="alert alert-error">
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ flex: 1 }}>
                  <div>{error}</div>
                  {duplicateHit && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={submitting}
                        onClick={() => void submitWithPolicy('replace')}
                      >
                        覆盖原书
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={submitting}
                        onClick={() => void submitWithPolicy('keep')}
                      >
                        保留副本
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="field">
              <label className="field-label">TXT 正文文件 *</label>
              <div
                className={`dropzone ${dragging ? 'dragging' : ''}`}
                onClick={() => txtInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
              >
                <input
                  ref={txtInputRef}
                  type="file"
                  accept=".txt,text/plain"
                  style={{ display: 'none' }}
                  onChange={(e) => pickTxtFile(e.target.files?.[0])}
                />
                {file ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                    <FileText size={20} color="var(--accent)" />
                    <div style={{ textAlign: 'left' }}>
                      <div style={{ fontWeight: 500 }}>{file.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {formatFileSize(file.size)} · 点击或拖拽以更换文件
                      </div>
                    </div>
                  </div>
                ) : (
                  <div>
                    <Upload size={22} color="var(--accent)" />
                    <div style={{ marginTop: 6, fontWeight: 500 }}>点击选择或将 .txt 文件拖拽至此处</div>
                    <div style={{ marginTop: 3, fontSize: 12, color: 'var(--text-secondary)' }}>
                      自动识别 UTF-8 / GBK / GB18030 编码并切分章节
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="field">
                <label className="field-label" htmlFor="upload-title">
                  书名
                </label>
                <input
                  id="upload-title"
                  className="input"
                  value={title}
                  maxLength={200}
                  placeholder="选填，默认从文件名解析"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="upload-author">
                  作者
                </label>
                <input
                  id="upload-author"
                  className="input"
                  value={author}
                  maxLength={120}
                  placeholder="选填"
                  onChange={(e) => setAuthor(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="upload-desc">
                简介
              </label>
              <textarea
                id="upload-desc"
                className="textarea"
                style={{ minHeight: 72 }}
                value={description}
                maxLength={4000}
                placeholder="选填，简述作品内容或阅读备注"
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="field">
              <label className="field-label">标签（选填）</label>
              <TagInput value={tags} onChange={setTags} suggestions={existingTags} />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'start' }}>
              <div className="field">
                <label className="field-label">封面图片（选填）</label>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => setCover(e.target.files?.[0] ?? null)}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {coverPreview && (
                    <img
                      src={coverPreview}
                      alt="封面预览"
                      style={{
                        width: 44,
                        height: 60,
                        objectFit: 'cover',
                        borderRadius: 4,
                        border: '1px solid var(--border)',
                      }}
                    />
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => coverInputRef.current?.click()}
                  >
                    <ImageIcon size={14} />
                    {cover ? '更换封面' : '选择封面'}
                  </button>
                  {cover && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setCover(null)}
                    >
                      清除
                    </button>
                  )}
                </div>
                <span className="field-hint">支持 JPG / PNG / WebP，10MB 以内</span>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="upload-dup">
                  重复书籍处理
                </label>
                <select
                  id="upload-dup"
                  className="select"
                  value={onDuplicate}
                  onChange={(e) => setOnDuplicate(e.target.value as OnDuplicatePolicy)}
                >
                  <option value="error">遇重复提示</option>
                  <option value="replace">覆盖原书</option>
                  <option value="keep">保留副本</option>
                </select>
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={handleClose} disabled={submitting}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting || !file}>
              {submitting ? <Loader2 size={15} className="spinner" /> : <Upload size={15} />}
              {submitting ? '正在入库…' : '确认上传'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
