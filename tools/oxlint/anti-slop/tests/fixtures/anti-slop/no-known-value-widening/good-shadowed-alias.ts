type Snapshot = object;

export function capture(): string {
	type Snapshot = { readonly stage: string };

	const captured: Snapshot = { stage: "active" };
	return captured.stage;
}
