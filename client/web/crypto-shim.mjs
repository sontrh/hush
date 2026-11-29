// The browser stand-in for node's "crypto" in the bundle: tm2-js-client only needs randomFillSync.
export const randomFillSync = (array) => globalThis.crypto.getRandomValues(array)
export default { randomFillSync }
