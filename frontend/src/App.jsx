import { useCallback, useEffect, useRef, useState } from 'react';
import AuthPage from './pages/AuthPage.jsx';
import DashboardPage from './pages/dashboard/DashboardPage.jsx';
import ToastViewport from './components/ToastViewport.jsx';
import ThemeToggle from './components/ThemeToggle.jsx';
import { request, uuid } from './services/api.js';
import { ACTIVE_TRIP_KEY, SESSION_KEY } from './config/storage.js';

const THEME_KEY = 'appurbe-theme';
const NOTIFICATIONS_KEY = 'appurbe-session-notifications';

export default function App() {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [session, setSession] = useState(null);
  const [sessionReady, setSessionReady] = useState(false);
  const sessionChangedByUser = useRef(false);
  const [toasts, setToasts] = useState([]);
  const [notifications, setNotifications] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(NOTIFICATIONS_KEY) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      sessionStorage.removeItem(NOTIFICATIONS_KEY);
      return [];
    }
  });
  const notify = useCallback((message, kind = 'success') => {
    const id = uuid();
    const item = { id, message, kind, createdAt: new Date().toISOString() };
    setToasts((items) => [...items, item]);
    if (session) setNotifications((items) => {
      const updated = [item, ...items].slice(0, 100);
      try {
        sessionStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(updated));
      } catch {
        // Keep the notification list available in memory for this page session.
      }
      return updated;
    });
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4500);
  }, [session]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // The selected theme still applies for this session if storage is unavailable.
    }
  }, [theme]);

  useEffect(() => {
    let active = true;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore storage access failures.
    }
    request('/api/v1/identidad/sesion')
      .then((result) => {
        if (active && !sessionChangedByUser.current && result?.user) {
          setSession({ user: result.user });
        }
      })
      .catch(() => {
        if (active && !sessionChangedByUser.current) setSession(null);
      })
      .finally(() => {
        if (active) setSessionReady(true);
      });
    return () => { active = false; };
  }, []);

  function login(result) {
    sessionChangedByUser.current = true;
    try {
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(NOTIFICATIONS_KEY);
    } catch {
      // Ignore storage access failures.
    }
    setNotifications([]);
    setSession(result?.user ? { user: result.user } : null);
  }

  function logout() {
    sessionChangedByUser.current = true;
    request('/api/v1/identidad/logout', { method: 'POST' }).catch(() => {});
    try {
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(ACTIVE_TRIP_KEY);
      sessionStorage.removeItem(NOTIFICATIONS_KEY);
    } catch {
      // Ignore storage access failures.
    }
    setNotifications([]);
    setToasts([]);
    setSession(null);
  }

  function dismissNotification(id) {
    setNotifications((items) => {
      const updated = items.filter((item) => item.id !== id);
      try {
        sessionStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(updated));
      } catch {
        // Keep the notification list available in memory for this page session.
      }
      return updated;
    });
  }

  function clearNotifications() {
    sessionStorage.removeItem(NOTIFICATIONS_KEY);
    setNotifications([]);
  }

  return <>
    <ToastViewport items={toasts} dismiss={(id) => setToasts((items) => items.filter((item) => item.id !== id))} />
    {!sessionReady ? null : session
      ? <DashboardPage key={session.user.id} session={session} notify={notify} logout={logout} theme={theme} notifications={notifications} onDismissNotification={dismissNotification} onClearNotifications={clearNotifications} onThemeToggle={() => setTheme((current) => current === 'light' ? 'dark' : 'light')} />
      : <AuthPage notify={notify} onLogin={login} themeToggle={<ThemeToggle theme={theme} onToggle={() => setTheme((current) => current === 'light' ? 'dark' : 'light')} />} />}
  </>;
}
