type Update = { readonly kind: "label" | "count" };

export function isLabel(update: Update): boolean {
	return update.kind === "label";
}
