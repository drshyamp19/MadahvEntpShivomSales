// Cloudflare Workers dual-brand ERP deployment configuration (Madhav Enterprises & Shivom Sales)
import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const erpDoHost = defineWorker({
	name: "madhav-enterprises",
	compatibilityDate: "2026-11-23",
	entrypoint,
	exports: {
		ErpLedgerDO: exports.durableObject({ storage: "sqlite" }),
	},
});

export default defineConfig(({ mode }) => {
	const isShivom = mode === "shivom";

	return {
		worker: {
			name: isShivom ? "shivom-sales" : "madhav-enterprises",
			compatibilityDate: "2026-11-23",
			compatibilityFlags: ["nodejs_compat"],
			entrypoint,
			assets: {
				htmlHandling: "auto-trailing-slash",
				notFoundHandling: "none",
				runWorkerFirst: ["/", "/index.html", "/manifest.json", "/sw.js", "/api/*"],
			},
			observability: {
				enabled: true,
				logs: { enabled: true, headSamplingRate: 1 },
				traces: { enabled: true, headSamplingRate: 0.1 },
			},
			env: {
				DEFAULT_BRAND: bindings.text(isShivom ? "SHIVOM" : "MADHAV"),
				ASSETS: bindings.assets(),
				ERP_DO: bindings.durableObject({
					worker: erpDoHost,
					exportName: "ErpLedgerDO",
				}),
				AUTH_SECRET: bindings.secret(),
			},
			...(isShivom
				? {}
				: {
						triggers: [
							// 07:00 AM IST (UTC+05:30) = 01:30 UTC (Morning Opening Brief)
							triggers.scheduled({ schedule: "30 1 * * *" }),
							// 08:00 AM IST (UTC+05:30) = 02:30 UTC (Flush overnight / next-day queued SMS)
							triggers.scheduled({ schedule: "30 2 * * *" }),
							// 08:40 AM IST (UTC+05:30) = 03:10 UTC (10 mins after Morning Opening Brief: Cheque Due/Overdue Alert)
							triggers.scheduled({ schedule: "10 3 * * *" }),
							// 05:00 PM IST (UTC+05:30) = 11:30 UTC (Evening-before alert for tomorrow's undeposited cheques)
							triggers.scheduled({ schedule: "30 11 * * *" }),
							// 07:30 PM IST (UTC+05:30) = 14:00 UTC (Evening Closing Cash Balance)
							triggers.scheduled({ schedule: "0 14 * * *" }),
							// 09:30 PM IST (UTC+05:30) = 16:00 UTC
							triggers.scheduled({ schedule: "0 16 * * *" }),
						],
						exports: {
							ErpLedgerDO: exports.durableObject({ storage: "sqlite" }),
						},
					}),
		},
	};
});
