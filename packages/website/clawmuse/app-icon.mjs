import { readFileSync } from "node:fs";

const { appIcon } = JSON.parse(readFileSync(new URL("./identity.json", import.meta.url), "utf8"));
const { viewBox, paths } = appIcon;
const size = Number(viewBox.split(" ")[2]);
// Corner radii and status badges use the original 96-unit icon grid.
const unit = size / 96;
export const iconBackground = appIcon.background;
export const symbol = { viewBox, paths };
const { "letter-c": c, "letter-m": m } = Object.fromEntries(paths.map(({ id, d }) => [id, d]));

// The two diagonals of the M share one mint face.
const artwork = `
  <defs>
    <linearGradient id="mint" gradientUnits="userSpaceOnUse" x1="256" y1="417" x2="465" y2="863">
      <stop stop-color="#a0f8d1"/><stop offset=".35" stop-color="#68dfb9"/><stop offset=".7" stop-color="#35c4a0"/><stop offset="1" stop-color="#009773"/>
    </linearGradient>
    <linearGradient id="shade-left" gradientUnits="userSpaceOnUse" x1="715" y1="606" x2="654" y2="646">
      <stop stop-color="#003e35" stop-opacity=".42"/><stop offset=".34" stop-color="#003e35" stop-opacity=".16"/><stop offset="1" stop-color="#003e35" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="shade-right" gradientUnits="userSpaceOnUse" x1="970" y1="606" x2="1031" y2="646">
      <stop stop-color="#002f2b" stop-opacity=".4"/><stop offset=".35" stop-color="#002f2b" stop-opacity=".14"/><stop offset="1" stop-color="#002f2b" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="M-outline"><path d="${m}"/></clipPath>
  </defs>
  <g id="M" clip-path="url(#M-outline)">
    <g id="left-stem"><rect x="596" y="390" width="119" height="490" fill="#04ac8b"/><rect x="596" y="390" width="119" height="490" fill="url(#shade-left)"/></g>
    <g id="right-stem"><rect x="970" y="390" width="122" height="490" fill="#008970"/><rect x="970" y="390" width="122" height="490" fill="url(#shade-right)"/></g>
    <path id="mint-chevron" fill="#90ebc5" d="M590 390H1100L970 606V810H715V606Z"/>
  </g>
  <path id="C" fill="url(#mint)" d="${c}"/>`;

export function silhouette(color) {
  return paths.map(({ d }) => `<path d="${d}" fill="${color}"/>`).join("");
}

export function icon({
  background = iconBackground,
  color,
  radius = 24,
  scale = 1,
  badge = "",
} = {}) {
  const inset = (size * (1 - scale)) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="ClawMuse">
  <rect width="${size}" height="${size}" rx="${unit * radius}" fill="${background}"/>
  <g transform="translate(${inset} ${inset}) scale(${scale})">${color ? silhouette(color) : artwork}</g>
${badge ? `<g transform="scale(${unit})">${badge}</g>` : ""}
</svg>\n`;
}
