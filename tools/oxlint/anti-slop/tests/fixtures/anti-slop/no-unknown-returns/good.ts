type Snapshot = { readonly stage: string };

declare function decodeSnapshot(text: string): Snapshot;

export function parseSnapshot(text: string): Snapshot {
	return decodeSnapshot(text);
}
