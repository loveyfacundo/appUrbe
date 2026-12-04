import Brand from '../Brand.jsx';

export default function Header({ right }) {
  return (
    <header className="topbar">
      <Brand />
      {right ? <div className="topbar-right">{right}</div> : null}
    </header>
  );
}
