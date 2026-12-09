// oxlint-disable-next-line anti-slop/no-unknown-type-aliases -- the shadowed top-level alias is what this fixture exercises
type Draft = unknown;

export function render(): string {
	type Draft = { readonly body: string };

	function describe(): Draft {
		return { body: "case" };
	}

	return describe().body;
}
