import identity from "./identity.json";

type Shape = typeof identity.wordmark;
function Letterforms({ shape, className = "" }: { shape: Shape; className?: string }) {
  return (
    <svg
      className={className}
      viewBox={shape.viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth={shape.strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shape.paths.map(({ id, d }) => (
        <path key={id} data-letter={id} d={d} />
      ))}
    </svg>
  );
}

/** Shared geometry keeps the website and editable SVG downloads identical. */
export function Mark({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`cm-symbol ${className}`}
      viewBox={identity.symbol.viewBox}
      fill="currentColor"
      aria-hidden="true"
    >
      <g transform={identity.symbol.transform}>
        {identity.appIcon.paths.map(({ id, d }) => (
          <path key={id} data-letter={id} d={d} />
        ))}
      </g>
    </svg>
  );
}

export function AppMark({ className = "" }: { className?: string }) {
  return (
    <img
      className={`cm-symbol cm-app-mark ${className}`}
      src="/brand/clawmuse-mark.svg?v=cm2"
      alt=""
      width="36"
      height="36"
    />
  );
}

export function Wordmark({ className = "" }: { className?: string }) {
  return <Letterforms shape={identity.wordmark} className={`cm-wordmark ${className}`} />;
}
