const SKIRT_A =
  'M 60 15 C 79 15, 90 30, 90 52 C 90 70, 88 90, 82 101 Q 76 95, 70 103 Q 60 96, 50 103 Q 44 95, 38 101 C 32 90, 30 70, 30 52 C 30 30, 41 15, 60 15 Z';
const SKIRT_B =
  'M 60 15 C 79 15, 90 30, 90 52 C 90 70, 88 90, 82 104 Q 76 100, 70 99 Q 60 93, 50 105 Q 44 100, 38 97 C 32 90, 30 70, 30 52 C 30 30, 41 15, 60 15 Z';
const SKIRT_C =
  'M 60 15 C 79 15, 90 30, 90 52 C 90 70, 88 90, 82 97 Q 76 92, 70 105 Q 60 100, 50 99 Q 44 92, 38 104 C 32 90, 30 70, 30 52 C 30 30, 41 15, 60 15 Z';

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Fantôme d'accueil animé (flottement, clignement et sourcils en CSS, drap en SMIL).
 * `id` doit être unique dans la page : il nomme le dégradé de cette instance.
 */
export function renderGhostSvg(id: string): string {
  const skirt = prefersReducedMotion()
    ? ''
    : `<animate attributeName="d" dur="1.3s" repeatCount="indefinite" calcMode="spline"
        keyTimes="0;0.33;0.66;1" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1"
        values="${SKIRT_A};${SKIRT_B};${SKIRT_C};${SKIRT_A}" />`;
  return `
    <svg class="ghost-svg" viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <linearGradient id="${id}" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#c084fc" />
          <stop offset="60%" stop-color="#818cf8" />
          <stop offset="100%" stop-color="#4338ca" stop-opacity="0.92" />
        </linearGradient>
      </defs>
      <ellipse class="ghost-shadow" cx="60" cy="113" rx="23" ry="4" fill="#000" />
      <g class="ghost-float">
        <path d="${SKIRT_A}" fill="url(#${id})">${skirt}</path>
        <path d="M 56 22 C 64 24, 72 30, 75 40 C 70 36, 63 32, 54 33 C 47 34, 42 39, 39 45 C 41 34, 47 25, 56 22 Z" fill="#fff" opacity="0.22" />
        <g class="ghost-face">
          <g opacity="0.55" fill="#f472b6">
            <ellipse cx="42" cy="59" rx="5.5" ry="3.2" />
            <ellipse cx="78" cy="59" rx="5.5" ry="3.2" />
          </g>
          <g class="ghost-eyes">
            <ellipse cx="48" cy="51" rx="6.5" ry="7.8" fill="#1e1b4b" />
            <ellipse cx="72" cy="51" rx="6.5" ry="7.8" fill="#1e1b4b" />
            <circle cx="50" cy="48.5" r="2.8" fill="#fff" />
            <circle cx="74" cy="48.5" r="2.8" fill="#fff" />
            <circle cx="46.2" cy="53.8" r="1.2" fill="#e0f2fe" opacity="0.85" />
            <circle cx="70.2" cy="53.8" r="1.2" fill="#e0f2fe" opacity="0.85" />
          </g>
          <g class="ghost-brows" fill="none" stroke="#1e1b4b" stroke-width="3.2" stroke-linecap="round">
            <path d="M 41 42 L 54 47" />
            <path d="M 79 42 L 66 47" />
          </g>
          <path d="M 54 65 Q 60 59.5 66 65" fill="none" stroke="#1e1b4b" stroke-width="2.6" stroke-linecap="round" />
        </g>
      </g>
    </svg>`;
}
