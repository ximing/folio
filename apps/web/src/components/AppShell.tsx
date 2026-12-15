import type { Book } from '@folio/dto';
import {
  BookMarked,
  BookOpen,
  ChevronDown,
  Compass,
  KeyRound,
  LogOut,
  Settings,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { UploadModal } from './UploadModal';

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
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClick);
    return () => window.removeEventListener('mousedown', handleClick);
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
    <div>
      <header className="topbar">
        <div className="container topbar-inner">
          <div className="topbar-left">
            <Link to="/" className="brand" aria-label="Folio">
              <span className="brand-mark">
                <BookMarked size={16} />
              </span>
              <span>Folio</span>
            </Link>

            <nav className="nav-links" aria-label="主导航">
              <NavLink aria-label="书库" title="书库" to="/" end className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <BookOpen size={15} />
                <span>书库</span>
              </NavLink>
              <NavLink aria-label="书源同步" title="书源同步" to="/sources" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <Compass size={15} />
                <span>书源同步</span>
              </NavLink>
              <NavLink aria-label="设置" title="设置" to="/settings" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <Settings size={15} />
                <span>设置</span>
              </NavLink>
            </nav>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              aria-label="上传小说" title="上传小说"
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={14} />
              <span>上传小说</span>
            </button>

            <div className="user-menu" ref={menuRef}>
              <button
                type="button"
                className="user-trigger"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-expanded={menuOpen}
              >
                <span className="user-avatar">{avatarChar}</span>
                <span className="user-name">{displayName}</span>
                <ChevronDown size={14} color="var(--text-secondary)" />
              </button>

              {menuOpen && (
                <div className="dropdown-menu" role="menu">
                  <div className="dropdown-header">
                    <div style={{ fontWeight: 500 }}>{displayName}</div>
                    <div className="dropdown-email">{user?.email}</div>
                  </div>
                  <Link
                    to="/settings"
                    className="dropdown-item"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                  >
                    <Settings size={15} />
                    <span>个人设置</span>
                  </Link>
                  <Link
                    to="/settings?section=keys"
                    className="dropdown-item"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                  >
                    <KeyRound size={15} />
                    <span>APP Key</span>
                  </Link>
                  <button
                    type="button"
                    className="dropdown-item danger"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                  >
                    <LogOut size={15} />
                    <span>退出登录</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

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
