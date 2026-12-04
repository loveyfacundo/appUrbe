import { useEffect, useRef } from 'react';

export default function NotificationCenter({ items, open, onToggle, onClose, onDismiss, onClear }) {
  const containerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        onClose();
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  return <div className="notification-center" ref={containerRef}>
    <button
      className={`icon-button notification-bell${open ? ' is-active' : ''}`}
      type="button"
      aria-label="Notificaciones"
      title="Notificaciones"
      aria-expanded={open}
      aria-controls="notification-panel"
      onClick={onToggle}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12h4" />
      </svg>
      {items.length > 0 && <span className="notification-badge">{items.length > 99 ? '99+' : items.length}</span>}
    </button>
    {open && <section className="notification-panel" id="notification-panel" aria-label="Notificaciones de esta sesión">
      <div className="notification-panel-heading"><strong>Notificaciones</strong><button type="button" className="inline-action" disabled={!items.length} onClick={onClear}>Borrar todas</button></div>
      {items.length === 0
        ? <p className="notification-empty">No hay notificaciones guardadas.</p>
        : <ul className="notification-list">{items.map((item) => <li className={`notification-item${item.kind === 'error' ? ' is-error' : ''}`} key={item.id}>
          <div><p>{item.message}</p><time dateTime={item.createdAt}>{new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit' }).format(new Date(item.createdAt))}</time></div>
          <button type="button" className="notification-dismiss" aria-label="Borrar notificación" onClick={() => onDismiss(item.id)}>×</button>
        </li>)}</ul>}
    </section>}
  </div>;
}
