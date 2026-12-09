export function wrapFailure(cause: unknown): Error {
	return new Error("case update failed", { cause });
}
