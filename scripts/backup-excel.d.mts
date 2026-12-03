export function getOrderTotalAmount(o: Record<string, unknown>): number;
export function getOrderDispatchedAmount(o: Record<string, unknown>, coCode?: string): number;
export function computeStockForState(
	st: Record<string, unknown>,
): Array<Record<string, unknown> & { totalStock: number; bookedStock: number; available: number }>;
export function computePartiesForState(
	st: Record<string, unknown>,
	coCode?: string,
): Array<Record<string, unknown> & { netBalance: number }>;
export function buildBackupWorkbook(backupPayload: Record<string, unknown>): Uint8Array;
