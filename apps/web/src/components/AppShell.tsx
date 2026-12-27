import { Button } from './controls.js';
import type { Book } from '@folio/dto';
import {
  LibraryBig,
  Clock3,
  ListChecks,
  Cloud,
  BookDashed,
  CalendarDays,
  ChevronDown,
  Compass,
  KeyRound,
  LogOut,
  Settings,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../context/AuthContext.js';
import { UploadModal } from './UploadModal.js';

interface AppShellProps {
  children: ReactNode;
  onBookUploaded?: (book: Book) => void;
  existingTags?: string[];
  uploadModalOpen?: boolean;
  onUploadModalChange?: (open: boolean) => void;
}

export function AppShell({
  children,
  onBookUploaded,
  existingTags,
  uploadModalOpen,
  onUploadModalChange,
}: AppShellProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const missing = params.has('missing');
  const recent = params.get('sort') === 'last_read_desc';
  const view = params.get('view');
  const sources = pathname === '/sources';
  const groups = [
    {
      label: '阅读',
      links: [
        {
          to: '/',
          title: '我的书架',
          Icon: LibraryBig,
          active: (pathname === '/' && !missing && !recent) || pathname.startsWith('/books/'),
        },
        {
          to: '/?sort=last_read_desc',
          title: '最近阅读',
          Icon: Clock3,
          active: pathname === '/' && recent && !missing,
        },
        { to: '/?missing=1', title: '缺章书籍', Icon: BookDashed, active: pathname === '/' && missing },
        { to: '/reading', title: '阅读统计', Icon: CalendarDays, active: pathname === '/reading' },
      ],
    },
    {
      label: '书源',
      links: [
        { to: '/sources', title: '找书与导入', Icon: Compass, active: sources && !view },
        {
          to: '/sources?view=jobs',
          title: '任务队列',
          Icon: ListChecks,
          active: sources && view === 'jobs',
        },
        {
          to: '/sources?view=catalog',
          title: '巡航与存储',
          Icon: Cloud,
          active: sources && view === 'catalog',
        },
      ],
    },
  ];
  const [menuOpen, setMenuOpen] = useState(false);
  const [internalUploadOpen, setInternalUploadOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const isUploadOpen = uploadModalOpen ?? internalUploadOpen;
  const setUploadOpen = (next: boolean) => {
    if (onUploadModalChange) {
      onUploadModalChange(next);
    } else {
      setInternalUploadOpen(next);
    }
  };

  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
  }, [pathname, search]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuRef.current?.querySelector('button')?.focus();
      }
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('mousedown', handleClick);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('mousedown', handleClick);
    };
  }, [menuOpen]);

  const displayName = user?.displayName?.trim() || user?.email?.split('@')[0] || '读者';
  const avatarChar = [...displayName][0]?.toUpperCase() || 'F';

  const handleLogout = async () => {
    setMenuOpen(false);
    await logout();
    navigate('/login', { replace: true });
  };

  const handleUploaded = (book: Book) => {
    setUploadOpen(false);
    if (onBookUploaded) {
      onBookUploaded(book);
    } else {
      navigate(`/books/${book.id}`);
    }
  };

  return (
    <div className="workspace">
      <aside className="sidebar">
        <Link to="/" className="brand" aria-label="Folio">
          <img src="/folio.svg" width={36} height={36} alt="" />
          Folio
        </Link>
        <nav aria-label="主导航">
          {groups.map(({ label, links }) => (
            <section key={label}>
              <h2>{label}</h2>
              {links.map(({ to, title, Icon, active }) => (
                <Link key={to} to={to} className="nav-link" aria-current={active ? 'page' : undefined}>
                  <Icon size={18} />
                  {title}
                </Link>
              ))}
            </section>
          ))}
        </nav>
        <div className="side-foot">
          <Button
            type="button"
            className="btn btn-primary side-upload"
            onClick={() => setUploadOpen(true)}
          >
            <Upload size={16} />
            上传小说
          </Button>
          <Link
            className="nav-link"
            to="/settings"
            aria-current={pathname === '/settings' ? 'page' : undefined}
          >
            <Settings size={18} />
            个人设置
          </Link>
          <div className="user-menu" ref={menuRef}>
            <Button
              type="button"
              className="user-trigger"
              aria-label="账号菜单"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
            >
              <span className="user-avatar">{avatarChar}</span>
              <span className="user-name">{displayName}</span>
              <ChevronDown size={14} color="var(--text-secondary)" />
            </Button>

            {menuOpen && (
              <div className="dropdown-menu" aria-label="账号">
                <div className="dropdown-header">
                  <div style={{ fontWeight: 500 }}>{displayName}</div>
                  <div className="dropdown-email">{user?.email}</div>
                </div>
                <Link to="/settings" className="dropdown-item" onClick={() => setMenuOpen(false)}>
                  <Settings size={15} />
                  <span>个人设置</span>
                </Link>
                <Link
                  to="/settings?section=keys"
                  className="dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  <KeyRound size={15} />
                  <span>APP Key</span>
                </Link>
                <Button
                  type="button"
                  className="dropdown-item danger"
                  onClick={() => void handleLogout()}
                >
                  <LogOut size={15} />
                  <span>退出登录</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </aside>

      <main className="page-main">
        <div className="container">{children}</div>
      </main>

      <UploadModal
        open={isUploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={handleUploaded}
        existingTags={existingTags}
      />
    </div>
  );
}
