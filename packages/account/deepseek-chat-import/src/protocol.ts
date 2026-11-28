/** Route constants shared by the Host routes and the browser requests. */

/** Absolute route below `/api` that receives one export archive. */
export const UPLOAD_PATH = '/api/deepseek-chat-import/archive'

/**
 * Browser-relative form of {@link UPLOAD_PATH}; the page resolves it against
 * its document base so a path-prefixing proxy keeps working.
 */
export const UPLOAD_ROUTE = UPLOAD_PATH.slice(1)

/** Absolute route below `/api` that imports the signed-in DeepSeek account's chat history. */
export const ACCOUNT_PATH = '/api/deepseek-chat-import/account'

/** Browser-relative form of {@link ACCOUNT_PATH}. */
export const ACCOUNT_ROUTE = ACCOUNT_PATH.slice(1)
