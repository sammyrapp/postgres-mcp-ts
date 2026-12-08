// A plain monogram, kept as hand-authored SVG (scalable, no build step or
// image library needed) rather than a generated PNG/ICO. Served at both
// /favicon.ico and /favicon.svg — browsers resolve by Content-Type, not the
// URL's extension, so one asset covers both conventional lookup paths.
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#2563eb"/>
  <text x="32" y="45" font-family="Helvetica, Arial, sans-serif" font-size="34" font-weight="700" fill="#ffffff" text-anchor="middle">S</text>
</svg>
`;
