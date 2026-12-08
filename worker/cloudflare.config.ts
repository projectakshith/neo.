import { bindings, defineConfig, exports as cfExports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "neo-gateway",
		compatibilityDate: "2026-12-01",
		entrypoint,
		exports: {
			CredentialVault: cfExports.durableObject({ storage: "sqlite" }),
		},
		env: {
			NEO_CLIENT_API_KEY: bindings.secret(),
			NEO_ADMIN_API_KEY: bindings.secret(),
			NEO_VAULT_ENCRYPTION_KEY: bindings.secret(),
		},
		observability: {
			enabled: true,
			traces: { enabled: true, headSamplingRate: 0.1 },
		},
	},
});
