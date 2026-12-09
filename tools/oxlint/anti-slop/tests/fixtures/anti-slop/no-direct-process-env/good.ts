interface WorkerBindings {
	readonly API_TOKEN: string;
}

export function apiToken(env: WorkerBindings): string {
	return env.API_TOKEN;
}

export const commandArguments = process.argv.slice(2);
