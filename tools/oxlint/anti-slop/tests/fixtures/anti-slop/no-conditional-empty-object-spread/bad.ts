declare const includeRetries: boolean;

export const requestOptions = {
	...(includeRetries ? { retries: 2 } : {}),
};
