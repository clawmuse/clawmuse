import Svg, { Path } from "react-native-svg";
import { brandSymbol } from "./brand-symbol.generated";
import { ClawMuseLogo } from "./clawmuse-logo";

export interface PaseoLogoProps {
  size?: number;
  color?: string;
  /** Accepted for upstream call-site compatibility; ClawMuse's mark is already cropped to its viewBox. */
  cropped?: boolean;
}

export interface PaseoLockupProps {
  height?: number;
  color?: string;
}

function ExplicitColorClawMuseLogo({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox={brandSymbol.viewBox} fill={color}>
      {brandSymbol.paths.map(({ id, d }) => (
        <Path key={id} d={d} />
      ))}
    </Svg>
  );
}

/**
 * Compatibility shim for upstream call sites (such as `startup-splash-logo`) that import
 * `PaseoLogo`; renders the ClawMuse brand mark.
 */
export function PaseoLogo({ size = 64, color }: PaseoLogoProps) {
  if (color !== undefined) {
    return <ExplicitColorClawMuseLogo size={size} color={color} />;
  }
  return <ClawMuseLogo size={size} />;
}

export function PaseoLockup({ height = 22, color }: PaseoLockupProps) {
  return <PaseoLogo size={height} color={color} />;
}
