// Packages with independent semver lifecycles stay on their own version until
// folded into the main Paseo release train. Both the version sync and the
// release source check must agree on this list.
export const INDEPENDENT_VERSION_WORKSPACES = new Set(["@getpaseo/workflows"]);
