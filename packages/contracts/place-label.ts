export function isAddressLabel(label: string, formattedAddress?: string | null) {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const name = normalize(label);
  if (formattedAddress && name === normalize(formattedAddress)) return true;
  const first = formattedAddress?.split(",")[0];
  return /^\d/u.test(name) && Boolean(first && name === normalize(first));
}
