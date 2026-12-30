// Number of proxies in front of the server, from TRUST_PROXY_HOPS.
// Express uses it to find the client's real address, which rate limits need.
// Only a count is accepted: trusting every proxy would let a client choose
// its own address by sending X-Forwarded-For.
const parseTrustProxy = (value) => {
  if (!value) return 0;
  if (!/^\d+$/.test(value)) {
    throw new Error("TRUST_PROXY_HOPS must be a whole number, such as 1");
  }
  return Number(value);
};

export { parseTrustProxy };
