type CaseRecord = { readonly id: string };

export function describeRecord(record: CaseRecord): string {
	return record.id;
}
