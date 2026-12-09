declare const includeRetries: boolean;

type RequestOptions = { retries?: number };

const requestOptions: RequestOptions = {};
if (includeRetries) requestOptions.retries = 2;

export { requestOptions };
