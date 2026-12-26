export type RelayNodeId = "guangzhou" | "singapore";

export interface HostedRelayBrandConfig {
  relayEndpoint: string;
  relayEndpoints: readonly string[];
  regionalRelayEndpoints: readonly string[];
  relayPublicEndpoints: Readonly<Record<string, string>>;
}

export interface RelayNodePreset {
  id: RelayNodeId;
  endpoint: string;
  publicEndpoint: string;
  aliases: readonly string[];
}

function isGuangzhouRelayEndpoint(endpoint: string): boolean {
  return endpoint.toLowerCase().includes("-cn.");
}

export function resolveHostedRelayPresets(brandConfig: HostedRelayBrandConfig): RelayNodePreset[] {
  const presets: RelayNodePreset[] = [];
  for (const endpoint of brandConfig.regionalRelayEndpoints) {
    const id: RelayNodeId = isGuangzhouRelayEndpoint(endpoint) ? "guangzhou" : "singapore";
    if (presets.some((preset) => preset.id === id)) continue;
    const publicEndpoint = brandConfig.relayPublicEndpoints[endpoint] ?? endpoint;
    const aliases = new Set<string>([endpoint, publicEndpoint]);
    for (const candidate of brandConfig.relayEndpoints) {
      if (isGuangzhouRelayEndpoint(candidate) === (id === "guangzhou")) {
        aliases.add(candidate);
      }
    }
    presets.push({
      id,
      endpoint,
      publicEndpoint,
      aliases: Array.from(aliases),
    });
  }
  return presets.sort((a, b) => {
    if (a.id === b.id) return 0;
    return a.id === "guangzhou" ? -1 : 1;
  });
}
