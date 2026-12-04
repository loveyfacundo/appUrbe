import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Footer from '../../layout/footer/Footer.jsx';
import Header from '../../layout/header/Header.jsx';
import { request, uuid } from '../../services/api.js';
import { ACTIVE_TRIP_KEY } from '../../config/storage.js';
import AdminPage from '../admin/AdminPage.jsx';
import DriverPage from '../driver/DriverPage.jsx';
import HistoryPage from '../history/HistoryPage.jsx';
import PenaltiesPage from '../PenaltiesPage.jsx';
import PassengerPage from '../passenger/PassengerPage.jsx';
import NotificationCenter from '../../components/NotificationCenter.jsx';
import ThemeToggle from '../../components/ThemeToggle.jsx';
import { money, TERMINAL_STATUSES } from '../../utils/trips.js';

const PASSENGER_STATUS_NOTIFICATIONS = {
  ASSIGNED: ['¡Chofer asignado! Tu viaje ya tiene un conductor.', 'success'],
  DRIVER_ARRIVING: ['Tu chofer está en camino hacia el punto de recogida.', 'info'],
  DRIVER_ARRIVED: ['Tu chofer llegó al punto de recogida.', 'info'],
  IN_PROGRESS: ['Viaje en curso. ¡Buen viaje!', 'success'],
  COMPLETED: ['Viaje finalizado. Ya está disponible en tu historial.', 'success'],
  NO_DRIVERS_AVAILABLE: ['No pudimos asignarte un chofer a este viaje. Podés volver a intentarlo en unos minutos.', 'error'],
  CANCELLED_BY_DRIVER: ['El chofer canceló el viaje.', 'error'],
  CANCELLED_BY_OPERATOR: ['Un operador canceló el viaje.', 'error'],
  CANCELLED: ['El viaje fue cancelado.', 'error']
};

function AppShell({ session, notify, logout, theme, onThemeToggle, notifications, onDismissNotification, onClearNotifications }) {
  const [section, setSection] = useState('overview');
  const [trip, setTrip] = useState(null);
  const [tripId, setTripId] = useState(sessionStorage.getItem(ACTIVE_TRIP_KEY) || '');
  const [driverTrip, setDriverTrip] = useState(null);
  const [driverStatus, setDriverStatus] = useState(null);
  const [history, setHistory] = useState([]);
  const [selectedHistoryTrip, setSelectedHistoryTrip] = useState(null);
  const [cancellationPolicy, setCancellationPolicy] = useState(null);
  const [cancellationPolicyError, setCancellationPolicyError] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [streamOnline, setStreamOnline] = useState(false);
  const [locationMode, setLocationMode] = useState('');
  const [quote, setQuote] = useState(null);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const driverAvailabilityMessages = useRef(new Set());
  const lastNotifiedPassengerTrip = useRef({ tripId: null, status: null });
  const role = session.user.role;
  const trackedTripId = role === 'pasajero' ? tripId : driverTrip?.id;
  const notifyDriverAvailability = useCallback((message, kind) => {
    if (driverAvailabilityMessages.current.has(message)) return;
    driverAvailabilityMessages.current.add(message);
    notify(message, kind);
  }, [notify]);
  const resetDriverAvailabilityMessages = useCallback(() => {
    driverAvailabilityMessages.current.clear();
  }, []);

  useEffect(() => {
    if (role !== 'pasajero' || !tripId) {
      lastNotifiedPassengerTrip.current = { tripId: null, status: null };
    } else if (trip && trip.id === tripId) {
      const anterior = lastNotifiedPassengerTrip.current;
      const cambioDeEstado = anterior.tripId === trip.id && anterior.status !== trip.status;
      const esTerminal = TERMINAL_STATUSES.has(trip.status);

      if ((cambioDeEstado || (anterior.tripId !== trip.id && esTerminal)) &&
          PASSENGER_STATUS_NOTIFICATIONS[trip.status]) {
        const [message, kind] = PASSENGER_STATUS_NOTIFICATIONS[trip.status];
        notify(message, kind);
      }
      lastNotifiedPassengerTrip.current = { tripId: trip.id, status: trip.status };

      if (esTerminal) {
        setTrip(null);
        setTripId('');
        setQuote(null);
        setStreamOnline(false);
        sessionStorage.removeItem(ACTIVE_TRIP_KEY);
      }
    }
    if (role === 'chofer' && driverTrip && TERMINAL_STATUSES.has(driverTrip.status)) {
      if (driverTrip.status === 'CANCELLED_BY_PASSENGER') {
        notify('El pasajero canceló el viaje.', 'error');
      } else if (driverTrip.status === 'CANCELLED_BY_OPERATOR') {
        notify('Un operador canceló el viaje.', 'error');
      } else if (driverTrip.status === 'CANCELLED') {
        notify('El viaje fue cancelado.', 'error');
      }
      setDriverTrip(null);
      setStreamOnline(false);
    }
  }, [role, tripId, trip, driverTrip, notify]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    if (!['chofer', 'conductor'].includes(role)) return;
    let active = true;
    request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/habilitacion`, { token: session.accessToken })
      .then((result) => { if (active) setDriverStatus({ ...result, profileExists: true }); })
      .catch((error) => {
        if (active && error.status === 404) setDriverStatus({ profileExists: false, enabled: false, available: false, vehicleRegistered: false });
        else if (active) notify(error.message, 'error');
      });
    return () => { active = false; };
  }, [role, session.accessToken, session.user.id, notify]);

  useEffect(() => {
    if (!['pasajero', 'chofer'].includes(role)) return undefined;
    let active = true;
    setCancellationPolicyError(false);
    request('/api/v1/viajes/politica-cancelaciones', { token: session.accessToken })
      .then((policy) => {
        if (active) setCancellationPolicy(policy);
      })
      .catch((error) => {
        if (active) {
          setCancellationPolicyError(true);
          notify(error.message, 'error');
        }
      });
    return () => { active = false; };
  }, [role, session.accessToken, notify]);

  useEffect(() => {
    if (!['pasajero', 'chofer', 'conductor'].includes(role) ||
        !trackedTripId || !session?.user?.id) return undefined;
    const setTrackedTrip = role === 'pasajero' ? setTrip : setDriverTrip;
    const controller = new AbortController();
    let reconnectDelay = 1000;
    const connect = async () => {
      while (!controller.signal.aborted) {
        try {
          const currentTrip = await request(`/api/v1/viajes/${encodeURIComponent(trackedTripId)}`, {
            token: session.accessToken
          });
          setTrackedTrip(currentTrip);
          const response = await fetch(`/api/v1/viajes/${encodeURIComponent(trackedTripId)}/seguimiento/eventos`, {
            credentials: 'include',
            headers: {
              ...(session.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {}),
              'X-Correlation-Id': uuid(),
              Accept: 'text/event-stream'
            },
            signal: controller.signal
          });
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.message || `Seguimiento no disponible (HTTP ${response.status})`);
          }
          setStreamOnline(true);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let finished = false;
          while (!finished && !controller.signal.aborted) {
            const result = await reader.read();
            if (result.done) break;
            buffer += decoder.decode(result.value, { stream: true }).replace(/\r\n/g, '\n');
            let frameEnd;
            while ((frameEnd = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, frameEnd);
              buffer = buffer.slice(frameEnd + 2);
              const eventName = frame.match(/^event:\s*(.+)$/m)?.[1]?.trim();
              const data = frame.match(/^data:\s*(.+)$/m)?.[1];
              if (!data) continue;
              const snapshot = JSON.parse(data);
              if (eventName === 'error') throw new Error(snapshot.message || 'El seguimiento dejó de estar disponible.');
              setTrackedTrip((current) => current ? {
                ...current,
                status: snapshot.status,
                driverId: snapshot.driverId,
                location: snapshot.location,
                updatedAt: snapshot.updatedAt
              } : current);
              if (TERMINAL_STATUSES.has(snapshot.status)) finished = true;
            }
          }
          if (finished || controller.signal.aborted) return;
          setStreamOnline(false);
        } catch (error) {
          if (controller.signal.aborted) return;
          setStreamOnline(false);
          if (error.status === 401 || error.status === 403 || error.status === 404) {
            notify(error.message, 'error');
            return;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, reconnectDelay));
        reconnectDelay = Math.min(reconnectDelay * 2, 10000);
      }
    };
    connect();
    return () => controller.abort();
  }, [role, trackedTripId, session.accessToken, notify]);

  const nav = useMemo(() => {
    const items = [{ id: 'overview', icon: 'home', label: role === 'chofer' ? 'Mi actividad' : 'Inicio' }];
    if (role === 'pasajero' || role === 'chofer') items.push({ id: 'history', icon: 'history', label: 'Mis viajes' });
    if (role === 'pasajero') items.push({ id: 'penalties', icon: 'wallet', label: 'Penalidades' });
    if (role === 'administrador') items.push({ id: 'admin', icon: 'settings', label: 'Administración' });
    return items;
  }, [role]);

  function navigate(next) {
    if (next !== 'history') setSelectedHistoryTrip(null);
    setNotificationsOpen(false);
    setSection(next);
  }

  function setActiveTrip(next) {
    setTrip(next);
    setTripId(next.id);
    sessionStorage.setItem(ACTIVE_TRIP_KEY, next.id);
  }

  async function loadTrip(id) {
    try {
      const result = await request(`/api/v1/viajes/${encodeURIComponent(id)}`, { token: session.accessToken });
      setSelectedHistoryTrip(result);
      setSection('history');
      await loadHistory();
      notify('Viaje cargado.');
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function loadHistory() {
    const path = role === 'chofer' ? '/api/v1/viajes/historial/conductor' : '/api/v1/viajes/historial/pasajero';
    try {
      setHistory(await request(path, { token: session.accessToken }));
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  function handleTripCancelled(cancelledTrip) {
    setSelectedHistoryTrip(cancelledTrip);
    setSection('history');
    setTrip(null);
    setTripId('');
    setDriverTrip(null);
    setQuote(null);
    setStreamOnline(false);
    sessionStorage.removeItem(ACTIVE_TRIP_KEY);
    loadHistory();
    const cancellation = cancelledTrip.cancellation;
    if (!cancellation || !Number.isFinite(cancellation.penaltyAmount)) {
      notify('El viaje se canceló, pero el servidor no devolvió el importe de la penalidad.', 'error');
    } else {
      notify(cancellation.penaltyAmount > 0
        ? `Viaje cancelado. Penalidad aplicada: ${money(cancellation.penaltyAmount, cancellation.currency)}.`
        : 'Viaje cancelado. No se aplicó penalidad económica.');
    }
  }

  async function loadDriverStatus() {
    try {
      const result = await request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/habilitacion`, { token: session.accessToken });
      setDriverStatus({ ...result, profileExists: true });
    } catch (error) {
      if (error.status === 404) setDriverStatus({ profileExists: false, enabled: false, available: false, vehicleRegistered: false });
      else notify(error.message, 'error');
    }
  }

  const commonProps = {
    session,
    notify,
    trip,
    setTrip,
    setActiveTrip,
    loadTrip,
    quote,
    setQuote,
    cancellationPolicy,
    cancellationPolicyError,
    onTripCancelled: handleTripCancelled
  };
  const driverProps = { ...commonProps, notifyAvailability: notifyDriverAvailability, resetAvailabilityNotices: resetDriverAvailabilityMessages, driverStatus, setDriverStatus, driverTrip, setDriverTrip, loadDriverStatus };
  let page;
  if (section === 'history') page = <HistoryPage {...{ session, history, loadHistory, loadTrip, selectedTrip: selectedHistoryTrip, onCloseSelectedTrip: () => setSelectedHistoryTrip(null) }} />;
  else if (section === 'penalties' && role === 'pasajero') page = <PenaltiesPage session={session} notify={notify} />;
  else if (role === 'chofer') page = <DriverPage {...driverProps} />;
  else if (section === 'admin' || role === 'administrador') page = <AdminPage {...commonProps} />;
  else page = <PassengerPage {...commonProps} />;

  const title = section === 'history'
    ? ['TU ACTIVIDAD', 'Mis viajes', 'Todos tus recorridos, en un solo lugar.']
    : section === 'penalties' && role === 'pasajero'
      ? ['TU CUENTA', 'Penalidades', 'Consultá y registrá el pago simulado de tus penalidades.']
    : role === 'chofer'
      ? ['ESPACIO DEL CHOFER', 'Tu próxima oportunidad.', 'Prepará tu cuenta y recibí ofertas de viaje automáticamente.']
      : role === 'administrador'
        ? ['GESTIÓN DE FLOTA', 'Habilitá a tus choferes.', 'Un administrador debe aprobar perfil y vehículo.']
        : ['TU MOVILIDAD, MÁS SIMPLE', `Buen día, ${session.user.name.split(' ')[0]}.`, '¿A dónde vamos hoy?'];
  const connectionText = !online
    ? 'Sin conexión'
    : trackedTripId && (role === 'chofer' ? driverTrip : trip) &&
        !TERMINAL_STATUSES.has((role === 'chofer' ? driverTrip : trip)?.status)
      ? streamOnline ? 'Seguimiento en vivo' : 'Reconectando…'
      : 'API conectada';
  const trackedTrip = role === 'chofer' ? driverTrip : trip;

  const isDriverOverview = role === 'chofer' && section === 'overview';

  return (
    <div className="app-screen">
      <Header
        right={
          <NotificationCenter
            items={notifications}
            open={notificationsOpen}
            onToggle={() => setNotificationsOpen((current) => !current)}
            onClose={() => setNotificationsOpen(false)}
            onDismiss={onDismissNotification}
            onClear={onClearNotifications}
          />
        }
      />
      <main className="dashboard">
        <aside className="sidebar">
          <div className="sidebar-label">ESPACIO DE TRABAJO</div>
          <nav className="main-nav" aria-label="Secciones">
            {nav.map((item) => <button key={item.id} className={`nav-item${(section === item.id || (role === 'chofer' && section === 'overview' && item.id === 'overview')) ? ' is-active' : ''}`} type="button" onClick={() => navigate(item.id)}><span className="nav-icon"><SectionIcon name={item.icon} /></span>{item.label}</button>)}
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-account">
              <div className="sidebar-user-chip">
                <span className="avatar">{session.user.name.trim().charAt(0).toUpperCase()}</span>
                <div className="sidebar-user-copy"><strong>{session.user.name}</strong><span className="role-badge">{roleLabel(session.user.role)}</span></div>
              </div>
              <span className={`connection-pill${online && (!trackedTripId || streamOnline || TERMINAL_STATUSES.has(trackedTrip?.status)) ? '' : ' is-offline'}`}>
                <i className="connection-dot" />{connectionText}
              </span>
            </div>
            <div className="sidebar-controls">
              <ThemeToggle theme={theme} onToggle={onThemeToggle} />
              <button className="icon-button" type="button" aria-label="Cerrar sesión" title="Cerrar sesión" onClick={logout}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3m9-8h6a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" /></svg>
              </button>
            </div>
          </div>
        </aside>
        <section className="content">
          {!isDriverOverview && <div className="page-heading"><div><div className="eyebrow">{title[0]}</div><h1>{title[1]}</h1><p>{title[2]}</p></div></div>}
          {page}
          {role === 'chofer' && section === 'history' && <DriverPage {...driverProps} isHome={false} />}
        </section>
      </main>
      <Footer />
    </div>
  );
}

function roleLabel(role) {
  return ({ pasajero: 'Pasajero', chofer: 'Chofer', conductor: 'Chofer', administrador: 'Admin', operador: 'Operador' })[role] || role;
}

function SectionIcon({ name }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    {name === 'home' && <>
      <path d="m3 10 9-7 9 7" />
      <path d="M5 9v12h14V9M9 21v-6h6v6" />
    </>}
    {name === 'history' && <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5m4-1v5l3 2" />
    </>}
    {name === 'wallet' && <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 9h18m-5 5h2" />
    </>}
    {name === 'settings' && <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3m0 14v3M4.93 4.93l2.12 2.12m9.9 9.9 2.12 2.12M2 12h3m14 0h3m-17.07 7.07 2.12-2.12m9.9-9.9 2.12-2.12" />
    </>}
  </svg>;
}

export default AppShell;
