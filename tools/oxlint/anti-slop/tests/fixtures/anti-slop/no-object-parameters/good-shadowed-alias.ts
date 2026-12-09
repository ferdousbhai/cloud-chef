type Settings = object;

export function render(): string {
	type Settings = { readonly label: string };

	function describe(settings: Settings): string {
		return settings.label;
	}

	return describe({ label: "case" });
}
