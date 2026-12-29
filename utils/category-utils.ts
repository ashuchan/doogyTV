export function parseChannelCategories(rawCategory?: string | null): string[] {
  if (typeof rawCategory !== "string") {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of rawCategory.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }

  return result;
}

export function formatChannelCategories(
  rawCategory?: string | null,
  fallback: string = ""
): string {
  const categories = parseChannelCategories(rawCategory);
  return categories.length > 0 ? categories.join(" • ") : fallback;
}
