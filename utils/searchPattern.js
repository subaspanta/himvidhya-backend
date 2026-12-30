const MAX_SEARCH_LENGTH = 100;

// Case-insensitive pattern matching the text literally, or null when there
// is nothing to search for.
const buildSearchPattern = (text) => {
  if (typeof text !== "string") return null;

  const trimmed = text.trim().slice(0, MAX_SEARCH_LENGTH);
  if (!trimmed) return null;

  return new RegExp(trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
};

export { buildSearchPattern };
