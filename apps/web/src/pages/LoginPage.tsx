import { Button, Input } from '../components/controls.js';
import { AlertCircle, KeyRound, Loader2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../context/AuthContext.js';
import { ApiError, api } from '../lib/api.js';
import { buildOidcStartUrl, getOidcErrorMessage, sanitizeReturnPath } from '../lib/oidc.js';

type AuthModeTab = 'login' | 'register';

export function LoginPage() {
  const { user, loading, setUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const returnTo = sanitizeReturnPath(searchParams.get('return'));
  const oidcErrorCode = searchParams.get('oidc_error');
  const oidcErrorMessage = getOidcErrorMessage(oidcErrorCode);

  const [tab, setTab] = useState<AuthModeTab>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await api.getOidcStatus();
        if (!cancelled) {
          setOidcEnabled(Boolean(status.enabled));
          setRegistrationEnabled(status.registrationEnabled !== false);
        }
      } catch {
        if (!cancelled) setOidcEnabled(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!loading && user) {
    return <Navigate to={returnTo} replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('请输入邮箱地址。');
      return;
    }
    if (tab === 'register' && password.length < 8) {
      setError('密码至少需要 8 位字符。');
      return;
    }
    if (!password) {
      setError('请输入密码。');
      return;
    }

    setSubmitting(true);
    try {
      const authed =
        tab === 'login'
          ? await api.login({ email: cleanEmail, password })
          : await api.register({
              email: cleanEmail,
              password,
              displayName: displayName.trim() || undefined,
            });
      setUser(authed);
      navigate(returnTo, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(tab === 'login' ? '登录失败，请稍后重试。' : '注册失败，请稍后重试。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOidcLogin = () => {
    window.location.assign(buildOidcStartUrl('login', returnTo));
  };

  return (
    <div className="auth-page">
      <section className="auth-pane">
        <div className="brand">
          <img src="/folio.svg" width={44} height={44} alt="" />
          Folio
        </div>
        <div className="auth-title">山间一卷书</div>
        <p>云端藏书 · 随处续读</p>
      </section>
      <div className="auth-card">
        <h1>{tab === 'login' ? '欢迎回来' : '创建账号'}</h1>
        {registrationEnabled && (
          <div className="tabs" role="tablist" aria-label="登录或注册">
            <Button
              type="button"
              role="tab"
              aria-selected={tab === 'login'}
              className={`tab-btn ${tab === 'login' ? 'active' : ''}`}
              onClick={() => {
                setTab('login');
                setError(null);
              }}
            >
              登录
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={tab === 'register'}
              className={`tab-btn ${tab === 'register' ? 'active' : ''}`}
              onClick={() => {
                setTab('register');
                setError(null);
              }}
            >
              注册
            </Button>
          </div>
        )}

        {(error || oidcErrorMessage) && (
          <div className="alert alert-error" style={{ marginBottom: 16 }}>
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{error ?? oidcErrorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {tab === 'register' && (
            <div className="field">
              <label className="field-label" htmlFor="auth-display-name">
                昵称（选填）
              </label>
              <Input
                id="auth-display-name"
                type="text"
                className="input"
                maxLength={64}
                autoComplete="nickname"
                placeholder="用于书库内展示"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="auth-email">
              邮箱
            </label>
            <Input
              id="auth-email"
              type="email"
              className="input"
              required
              autoComplete="email"
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="auth-password">
              密码
            </label>
            <Input
              id="auth-password"
              type="password"
              className="input"
              required
              minLength={tab === 'register' ? 8 : 1}
              autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              placeholder={tab === 'register' ? '至少 8 位字符' : '请输入密码'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <Button
            type="submit"
            className="btn btn-primary btn-lg"
            style={{ marginTop: 4, width: '100%' }}
            disabled={submitting}
          >
            {submitting && <Loader2 size={16} className="spinner" />}
            {tab === 'login' ? '登录书库' : '创建账号并进入'}
          </Button>
        </form>

        {oidcEnabled && (
          <div>
            <div className="divider-line">或</div>
            <Button
              type="button"
              className="btn btn-secondary btn-lg"
              style={{ width: '100%' }}
              onClick={handleOidcLogin}
            >
              <KeyRound size={16} />
              <span>使用统一账号登录</span>
            </Button>
            <p className="oidc-note">{registrationEnabled ? '使用统一账号登录书库。' : '当前书库仅允许已绑定的统一账号登录。'}</p>
          </div>
        )}
      </div>
    </div>
  );
}
