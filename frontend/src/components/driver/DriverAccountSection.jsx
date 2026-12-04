import Field from '../Field.jsx';

export default function DriverAccountSection({
  status,
  session,
  onCreateProfile,
  onAddVehicle
}) {
  const enabled = status.enabled === true;
  const ready = Boolean(status.vehicleRegistered);
  return <section className="card card-pad">
      <div className="card-header"><div><span className="step-label">TU CUENTA</span><h2 className="card-title" style={{ marginTop: 7 }}>Preparación del chofer</h2><p className="card-subtitle">Un paso por cada requisito.</p></div></div>
      <div className="checklist">
        <CheckRow done={status.profileExists === true} label="Perfil de chofer" />
        <CheckRow done={ready} label="Vehículo registrado" />
        <CheckRow done={enabled} label="Habilitación administrativa" />
      </div>
      {status.profileExists === false && <form className="form-grid" onSubmit={onCreateProfile}>
        <Field label="Número de licencia"><input name="licenseNumber" required placeholder="LIC-000000" /></Field>
        <Field label="Vencimiento de licencia"><input name="licenseExpiresAt" type="date" required /></Field>
        <button className="button button-primary field-full" type="submit">Crear perfil</button>
      </form>}
      {status.profileExists && !ready && <form className="form-grid" onSubmit={onAddVehicle}>
        <Field label="Patente"><input name="plate" required placeholder="AB 123 CD" /></Field>
        <Field label="Marca"><input name="brand" required placeholder="Toyota" /></Field>
        <Field label="Modelo"><input name="model" required placeholder="Etios" /></Field>
        <Field label="Año"><input name="year" type="number" min="1950" max="2200" defaultValue="2022" required /></Field>
        <button className="button button-primary field-full" type="submit">Registrar vehículo</button>
      </form>}
      {!enabled && ready && <div className="banner"><span>i</span><div>Pedile al administrador que habilite tu perfil con tu ID: <strong>{session.user.id}</strong></div></div>}
  </section>;
}

function CheckRow({ done, label }) {
  return <div className={`check-row${done ? ' is-complete' : ''}`}><span className="check-mark">{done ? '✓' : '·'}</span>{label} {done ? 'completo' : 'pendiente'}</div>;
}
