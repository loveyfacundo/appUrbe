export default function DriverAvailabilityBanner({
  status,
  hasActiveTrip,
  availabilityLocationBusy,
  availabilityLocationError,
  sharingAvailabilityLocation
}) {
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

  return <div className={banner.className}><span>{banner.icon}</span><div><strong>{banner.title}</strong>{banner.message}</div></div>;
}
