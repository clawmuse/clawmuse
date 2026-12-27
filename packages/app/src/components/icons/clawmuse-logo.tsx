import Svg, { Path } from "react-native-svg";
import { withUnistyles } from "react-native-unistyles";
import { brandSymbol } from "./brand-symbol.generated";

interface ClawMuseLogoProps {
  size?: number;
  color?: string;
  /** Use size as the mark's height, without the square app icon's padding. */
  cropped?: boolean;
}

// CM spans x=152..1090 and y=386.5..873 in the icon. Leave a small inset for antialiasing.
const mark = { x: 144, y: 378, width: 954, height: 504 };
const markViewBox = `${mark.x} ${mark.y} ${mark.width} ${mark.height}`;

function Logo({ size = 64, color, cropped = false }: ClawMuseLogoProps) {
  const width = cropped ? Math.round((size * mark.width) / mark.height) : size;
  return (
    <Svg
      width={width}
      height={size}
      viewBox={cropped ? markViewBox : brandSymbol.viewBox}
      fill={color}
    >
      {brandSymbol.paths.map(({ id, d }) => (
        <Path key={id} d={d} />
      ))}
    </Svg>
  );
}

export const ClawMuseLogo = withUnistyles(Logo, (theme) => ({ color: theme.colors.foreground }));
