// Every brand this deployment can wear. Add a line for a new brand folder,
// then set BRAND in wrangler.jsonc to its name.
import open from "./open";
import lacc from "./lacc";

export const brands = { open, lacc } as const;
