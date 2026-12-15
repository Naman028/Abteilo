// The Abteilo symbol: two rounded strokes folded into an A, with the shared point between them.
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 64 64" aria-hidden="true">
      <path className="leg left" d="M13 53 32 11" /><path className="leg right" d="M32 11 51 53" />
      <circle className="core" cx="32" cy="48" r="6" />
    </svg>
  );
}

export function Brand() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true"><Mark /></span>Abteilo</div>;
}
