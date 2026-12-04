import { useEffect } from 'react';

export default function DriverAvailabilityBanner({
  status,
  hasActiveTrip,
  availabilityLocationBusy,
  availabilityLocationError,
  sharingAvailabilityLocation,
  notify
}) {
  const isSharingLocation = status.available && sharingAvailabilityLocation && !hasActiveTrip;

  const enabled = status.enabled === true;
  const ready = Boolean(status.vehicleRegistered);
  const configurationComplete = status.profileExists === true && ready && enabled;
  let banner;
  if (!configurationComplete) {
    banner = {
      className: 'banner',
      icon: '!',
      title: 'Completá la configuración de chofer',
      message: 'Necesitás completar tu perfil, registrar el vehículo y que un administrador habilite la cuenta.'
    };
  } else if (hasActiveTrip) {
    banner = {
      className: 'banner banner-info',
      icon: 'i',
      title: 'Estás realizando un viaje',
      message: 'La ubicación se comparte durante el recorrido. Al finalizar, podés volver a recibir ofertas.'
    };
  } else if (status.available && availabilityLocationBusy) {
    banner = {
      className: 'banner banner-info',
      icon: 'i',
      title: 'Obteniendo tu ubicación',
      message: 'Activá el permiso de ubicación para recibir ofertas cercanas.'
    };
  } else if (status.available && availabilityLocationError) {
    banner = {
      className: 'banner',
      icon: '!',
      title: 'No se pudo compartir la ubicación',
      message: availabilityLocationError
    };
  } else if (status.available && sharingAvailabilityLocation) {
    banner = {
      className: 'banner banner-success',
      icon: '✓',
      title: 'Disponible para recibir ofertas',
      message: 'Compartimos tu ubicación actualizada para encontrar viajes cercanos.'
    };
  } else if (status.available) {
    banner = {
      className: 'banner banner-info',
      icon: 'i',
      title: 'Disponibilidad activada; esperando ubicación',
      message: 'Para aparecer en la búsqueda de viajes cercanos, permití el acceso al GPS.'
    };
  } else {
    banner = {
      className: 'banner banner-info',
      icon: 'i',
      title: 'Tu cuenta está lista',
      message: 'Activá tu disponibilidad y compartí tu ubicación para recibir solicitudes.'
    };
  }

  const kind = banner.className.includes('banner-success') ? 'success' : banner.className.includes('banner-info') ? 'info' : 'error';
  const isAuthenticationMessage = /bearer|token|autenticaci[oó]|\b401\b|\b403\b/i.test(banner.message);
  const isLocationStartup = status.available && !availabilityLocationError &&
    (availabilityLocationBusy || !sharingAvailabilityLocation);
  useEffect(() => {
    if (isAuthenticationMessage || isLocationStartup) return;
    notify(`${banner.title}: ${banner.message}`, kind);
  }, [banner.title, banner.message, kind, isAuthenticationMessage, isLocationStartup, notify]);

  if (isAuthenticationMessage) return <div className={banner.className} role="alert"><span>{banner.icon}</span><div><strong>{banner.title}</strong>{banner.message}</div></div>;
  return null;
}
