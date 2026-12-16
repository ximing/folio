import { Button, Input, NumberField } from '../components/controls.js';
import type { AccessTokenItem, CreateAccessTokenResponse, OidcAccount } from '@folio/dto';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Languages,
  Link as LinkIcon,
  Loader2,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { TranslationSettingsPanel } from '../components/TranslationSettingsPanel.js';
import { AppShell } from '../components/AppShell.js';
import { useToast } from '../components/Toast.js';
import { useAuth } from '../context/AuthContext.js';
import { ApiError, api } from '../lib/api.js';
import { formatDateTime } from '../lib/format.js';
import { buildOidcStartUrl, getOidcErrorMessage } from '../lib/oidc.js';

export function SettingsPage() {
  const { user, setUser } = useAuth();
  const { notify } = useToast();
  const [searchParams] = useSearchParams();

  const oidcErrorMessage = getOidcErrorMessage(searchParams.get('oidc_error'));

  const requested = searchParams.get('section');
  const section = requested === 'keys' || requested === 'security' || requested === 'translation'
    ? requested : oidcErrorMessage ? 'security' : 'profile';

  // Profile form
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // OIDC account state
  const [oidcAccount, setOidcAccount] = useState<OidcAccount | null>(null);

  // APP Keys (PAT)
  const [tokens, setTokens] = useState<AccessTokenItem[]>([]);
  const [tokensLoading, setTokensLoading] = useState(true);
  const [tokenName, setTokenName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [creatingToken, setCreatingToken] = useState(false);
  const [createdToken, setCreatedToken] = useState<CreateAccessTokenResponse | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'token' | 'cmd' | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setDisplayName(user.displayName ?? '');
      setEmail(user.email);
    }
  }, [user]);

  const loadAccountInfo = useCallback(async () => {
    setTokensLoading(true);
    try {
      const [oidc, tokenList] = await Promise.all([
        api.getOidcAccount().catch(() => null),
        api.listAccessTokens(),
      ]);
      setOidcAccount(oidc);
      setTokens(tokenList);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '加载设置信息失败', 'error');
    } finally {
      setTokensLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAccountInfo();
  }, [loadAccountInfo]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const updated = await api.updateProfile({
        displayName: displayName.trim() || null,
        email: email.trim().toLowerCase(),
      });
      setUser(updated);
      // Refresh OIDC account flags (e.g. emailSynthetic may now be false)
      const oidc = await api.getOidcAccount().catch(() => null);
      if (oidc) setOidcAccount(oidc);
      notify('个人资料已更新', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '保存个人资料失败', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      notify('新密码至少需要 8 位字符', 'error');
      return;
    }
    setSavingPassword(true);
    try {
      const updated = await api.changePassword({ currentPassword, newPassword });
      setUser(updated);
      setCurrentPassword('');
      setNewPassword('');
      // Changing password revokes existing APP keys on the server
      const freshTokens = await api.listAccessTokens().catch(() => []);
      setTokens(freshTokens);
      notify('密码已修改（原有 APP Key 已自动吊销）', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '修改密码失败', 'error');
    } finally {
      setSavingPassword(false);
    }
  };

  const handleCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) {
      notify('请填写 APP Key 名称', 'error');
      return;
    }
    setCreatingToken(true);
    try {
      const days = expiresInDays.trim() ? Number(expiresInDays.trim()) : null;
      const created = await api.createAccessToken({
        name: tokenName.trim(),
        expiresInDays: days && Number.isFinite(days) && days > 0 ? days : null,
      });
      setCreatedToken(created);
      setTokens((prev) => [created.item, ...prev]);
      setTokenName('');
      setExpiresInDays('');
      notify('APP Key 已创建，请妥善保存', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '创建 APP Key 失败', 'error');
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string) => {
    setRevokingId(id);
    try {
      await api.deleteAccessToken(id);
      setTokens((prev) => prev.filter((item) => item.id !== id));
      setConfirmRevokeId(null);
      notify('已吊销 APP Key', 'success');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '吊销失败', 'error');
    } finally {
      setRevokingId(null);
    }
  };

  const copyText = async (text: string, target: 'token' | 'cmd') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      notify('已复制到剪贴板', 'success');
      window.setTimeout(() => setCopiedTarget(null), 2000);
    } catch {
      notify('无法自动复制，请手动选择复制', 'error');
    }
  };

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3026';
  const cliCommand = createdToken
    ? `folio config set --url ${originUrl} --key ${createdToken.token}`
    : '';

  return (
    <AppShell>
      <div className="workspace-heading">
        <h1 className="page-title">个人设置</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分区">
          <Link to="/settings" aria-current={section === 'profile' ? 'page' : undefined}>
            <UserIcon size={17} />个人资料
          </Link>
          <Link to="?section=translation" aria-current={section === 'translation' ? 'page' : undefined}>
            <Languages size={17} />阅读翻译
          </Link>
          <Link to="?section=security" aria-current={section === 'security' ? 'page' : undefined}>
            <ShieldCheck size={17} />登录与安全
          </Link>
          <Link to="?section=keys" aria-current={section === 'keys' ? 'page' : undefined}>
            <KeyRound size={17} />APP Key
          </Link>
        </nav>
        <div className="settings-grid">
          {section === 'translation' && <TranslationSettingsPanel />}
          {oidcErrorMessage && (
            <div className="alert alert-error">
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{oidcErrorMessage}</span>
            </div>
          )}

          <section hidden={section !== 'profile'} className="card">
            <div className="card-body">
              <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <UserIcon size={18} color="var(--accent)" />
                <span>个人资料</span>
              </h2>

              {oidcAccount?.emailSynthetic && (
                <div className="alert alert-warning" style={{ marginBottom: 16 }}>
                  <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>
                    当前账号使用的是系统生成的占位邮箱，建议补充你的常用邮箱以便识别与管理。
                  </span>
                </div>
              )}

              <form onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="field-grid">
                  <div className="field">
                    <label className="field-label" htmlFor="settings-name">
                      显示名称
                    </label>
                    <Input
                      id="settings-name"
                      className="input"
                      maxLength={64}
                      placeholder="选填"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                    />
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="settings-email">
                      邮箱地址
                    </label>
                    <Input
                      id="settings-email"
                      type="email"
                      required
                      className="input"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <Button type="submit" className="btn btn-primary" disabled={savingProfile}>
                    {savingProfile && <Loader2 size={15} className="spinner" />}
                    <span>保存资料</span>
                  </Button>
                </div>
              </form>
            </div>
          </section>

          <section hidden={section !== 'security'} className="card">
            <div className="card-body">
              <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Lock size={18} color="var(--accent)" />
                <span>修改密码</span>
              </h2>

              {oidcAccount && !oidcAccount.hasPassword ? (
                <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13.5 }}>
                  此账号没有本地密码。
                </p>
              ) : (
                <form
                  onSubmit={handleChangePassword}
                  style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
                >
                  <div className="field-grid">
                    <div className="field">
                      <label className="field-label" htmlFor="settings-cur-pw">
                        当前密码
                      </label>
                      <Input
                        id="settings-cur-pw"
                        type="password"
                        required
                        autoComplete="current-password"
                        className="input"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                      />
                    </div>

                    <div className="field">
                      <label className="field-label" htmlFor="settings-new-pw">
                        新密码
                      </label>
                      <Input
                        id="settings-new-pw"
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="至少 8 位字符"
                        className="input"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                      />
                    </div>
                  </div>

                  <div>
                    <Button type="submit" className="btn btn-secondary" disabled={savingPassword}>
                      {savingPassword && <Loader2 size={15} className="spinner" />}
                      <span>更新密码</span>
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </section>

          {/* Unified Account / OIDC */}
          {section === 'security' && oidcAccount?.enabled && (
            <section className="card">
              <div className="card-body">
                <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ShieldCheck size={18} color="var(--accent)" />
                  <span>统一账号</span>
                </h2>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div>
                    {oidcAccount.linked ? (
                      <span className="badge badge-success">
                        <CheckCircle2 size={13} />
                        <span>已绑定统一账号</span>
                      </span>
                    ) : (
                      <span className="field-hint">
                        绑定后可直接使用统一账号免密登录当前书库。
                      </span>
                    )}
                  </div>

                  {!oidcAccount.linked && (
                    <Button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => window.location.assign(buildOidcStartUrl('bind', '/settings?section=security'))}
                    >
                      <LinkIcon size={15} />
                      <span>绑定统一账号</span>
                    </Button>
                  )}
                </div>
              </div>
            </section>
          )}

          <section hidden={section !== 'keys'} className="card">
            <div className="card-body">
              <h2 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <KeyRound size={18} color="var(--accent)" />
                <span>APP Key（CLI 访问令牌）</span>
              </h2>
              <p style={{ margin: '-6px 0 18px', fontSize: 13, color: 'var(--text-secondary)' }}>
                用于 Folio 命令行工具上传、下载、检索与同步小说。密钥仅在创建时展示一次，请妥善保管。
              </p>

              <form
                className="key-form"
                onSubmit={handleCreateToken}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 10,
                  alignItems: 'flex-end',
                  marginBottom: 18,
                }}
              >
                <div className="field" style={{ flex: 2, minWidth: 180 }}>
                  <label className="field-label" htmlFor="pat-name">
                    令牌名称 *
                  </label>
                  <Input
                    id="pat-name"
                    className="input input-sm"
                    required
                    maxLength={64}
                    placeholder="例如：MacBook CLI"
                    value={tokenName}
                    onChange={(e) => setTokenName(e.target.value)}
                  />
                </div>

                <div className="field" style={{ flex: 1, minWidth: 130 }}>
                  <label className="field-label" htmlFor="pat-days">
                    有效期（天，选填）
                  </label>
                  <NumberField
                    id="pat-days"
                    min={1}
                    max={3650}
                    className="input input-sm"
                    placeholder="留空永不过期"
                    value={expiresInDays}
                    onChange={(e) => setExpiresInDays(e.target.value)}
                  />
                </div>

                <Button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  style={{ height: 34 }}
                  disabled={creatingToken || !tokenName.trim()}
                >
                  {creatingToken ? <Loader2 size={14} className="spinner" /> : <Plus size={14} />}
                  <span>生成新 Key</span>
                </Button>
              </form>

              {createdToken && (
                <div className="token-reveal" style={{ marginBottom: 20 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <strong style={{ color: 'var(--accent)', fontSize: 13.5 }}>
                      已生成「{createdToken.item.name}」— 此密钥仅展示一次，关闭页面后无法再次查看
                    </strong>
                    <Button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setCreatedToken(null)}
                    >
                      已知晓
                    </Button>
                  </div>

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <div className="code-block" style={{ flex: 1 }}>
                      {createdToken.token}
                    </div>
                    <Button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void copyText(createdToken.token, 'token')}
                    >
                      {copiedTarget === 'token' ? <Check size={14} /> : <Copy size={14} />}
                      <span>复制 Key</span>
                    </Button>
                  </div>

                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                    CLI 快速配置示例：
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <div className="code-block" style={{ flex: 1 }}>
                      {cliCommand}
                    </div>
                    <Button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void copyText(cliCommand, 'cmd')}
                    >
                      {copiedTarget === 'cmd' ? <Check size={14} /> : <Copy size={14} />}
                      <span>复制命令</span>
                    </Button>
                  </div>
                </div>
              )}

              {tokensLoading ? (
                <div style={{ padding: '20px 0', color: 'var(--text-secondary)', textAlign: 'center' }}>
                  <Loader2 size={18} className="spinner" />
                </div>
              ) : tokens.length === 0 ? (
                <div style={{ padding: '20px 0', color: 'var(--text-secondary)', fontSize: 13 }}>
                  尚未创建任何 APP Key。
                </div>
              ) : (
                <table className="token-table">
                  <thead>
                    <tr>
                      <th>名称</th>
                      <th>前缀</th>
                      <th>最近使用</th>
                      <th>过期时间</th>
                      <th style={{ textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((item) => (
                      <tr key={item.id}>
                        <td data-label="名称" style={{ fontWeight: 500 }}>{item.name}</td>
                        <td data-label="前缀">
                          <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
                            {item.tokenPrefix}…
                          </code>
                        </td>
                        <td data-label="最近使用" style={{ color: 'var(--text-secondary)' }}>
                          {item.lastUsedAt ? formatDateTime(item.lastUsedAt) : '未使用'}
                        </td>
                        <td data-label="过期时间" style={{ color: 'var(--text-secondary)' }}>
                          {item.expiresAt ? formatDateTime(item.expiresAt) : '永久有效'}
                        </td>
                        <td data-label="操作" style={{ textAlign: 'right' }}>
                          {confirmRevokeId === item.id ? (
                            <span style={{ display: 'inline-flex', gap: 6 }}>
                              <Button
                                type="button"
                                className="btn btn-danger btn-sm"
                                disabled={revokingId === item.id}
                                onClick={() => void handleRevokeToken(item.id)}
                              >
                                确认吊销
                              </Button>
                              <Button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => setConfirmRevokeId(null)}
                              >
                                取消
                              </Button>
                            </span>
                          ) : (
                            <Button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              onClick={() => setConfirmRevokeId(item.id)}
                            >
                              <Trash2 size={13} />
                              <span>吊销</span>
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
