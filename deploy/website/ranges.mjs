// A malformed/unsupported range is ignored; an unsatisfiable byte range yields 416.
export function parseRange(value, size) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^bytes=\d*-\d*$/i.test(trimmed)) return null;
  const [first, last] = trimmed.slice(6).split("-");
  if (!first && !last) return null;
  if (!Number.isSafeInteger(size) || size <= 0) return "invalid";
  const maxEnd = BigInt(size - 1);
  if (!first) {
    const length = BigInt(last);
    if (length <= 0n) return "invalid";
    const start = length >= BigInt(size) ? 0 : size - Number(length);
    return { start, end: size - 1 };
  }
  const start = BigInt(first);
  const end = last ? BigInt(last) : maxEnd;
  if (start >= BigInt(size) || end < start) return "invalid";
  return { start: Number(start), end: Number(end > maxEnd ? maxEnd : end) };
}
