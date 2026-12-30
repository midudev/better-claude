// Plain static files, no build: publish with `cf deploy .` from this folder.
// Type-only import, so the config loads without a package.json or a local `cf`.
import type { CloudflareConfig } from "cf/config";

export default {
	worker: {
		name: "better-claude",
		compatibilityDate: "2026-10-01",
		// Serve only on betterclaude.dev, so Google never indexes a duplicate copy
		workersDev: false,
		previewUrls: false,
		assets: {
			notFoundHandling: "none",
		},
		domains: ["betterclaude.dev"],
	},
} satisfies CloudflareConfig;
