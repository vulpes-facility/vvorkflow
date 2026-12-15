import type { lanes } from '../../model/graph'
export function Graph({ row }: { row: ReturnType<typeof lanes>[number] }) {
  const x = (lane: number) => 6 + lane * 11
  return (
    <span
      className="relative shrink-0 self-stretch"
      style={{ width: row.width * 11 + 1 }}
      aria-hidden
    >
      <svg
        width="100%"
        height="100%"
        className="absolute inset-0 overflow-visible text-muted-foreground"
        viewBox={'0 0 ' + (row.width * 11 + 1) + ' 48'}
        preserveAspectRatio="none"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        {row.incoming && <path d={'M' + x(row.lane) + ' -5V24'} />}
        {row.edges.map(([from, to]) => (
          <path
            key={from + '-' + to}
            d={
              'M' +
              x(from) +
              ' ' +
              (from === row.lane ? 24 : -5) +
              'V24Q' +
              x(from) +
              ' 34 ' +
              x(to) +
              ' 42V53'
            }
          />
        ))}
      </svg>
      <span
        className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground"
        style={{ left: x(row.lane) }}
      />
    </span>
  )
}
