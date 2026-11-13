const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Path/query ids must be checked before they reach a uuid column, or PostgreSQL answers 500. */
export const isUuid = (value: string) => uuid.test(value);
