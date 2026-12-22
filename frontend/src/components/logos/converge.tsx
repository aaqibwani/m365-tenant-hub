type MarkProps = { className?: string; title?: string };

/** Hub-and-spoke network mark (transparent-friendly SVG). */
export function AppLogo({ className, title }: MarkProps) {
  const nodes: [number, number][] = [
    [48, 17],
    [74, 33],
    [74, 63],
    [48, 79],
    [22, 63],
    [22, 33],
  ];

  return (
    <svg
      className={className}
      viewBox="0 0 96 96"
      fill="none"
      role="img"
      aria-label={title ?? 'M365 Tenant Hub'}
    >
      <g stroke="currentColor" strokeWidth="3.75" strokeLinecap="round">
        {nodes.map(([x, y]) => (
          <line key={`${x}-${y}`} x1="48" y1="48" x2={x} y2={y} />
        ))}
      </g>
      <g fill="currentColor">
        <circle cx="48" cy="48" r="7.25" />
        {nodes.map(([x, y]) => (
          <circle key={`n-${x}-${y}`} cx={x} cy={y} r="5.25" />
        ))}
      </g>
    </svg>
  );
}