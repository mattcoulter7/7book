import { timezone } from "@7book/contracts";

const zones = Intl.supportedValuesOf("timeZone");
const regions = Map.groupBy(zones, (zone) => zone.split("/")[0]);

export function TimezoneSelect({ value, description }: { value: string; description?: string }) {
  const saved = timezone.safeParse(value).success ? value : "UTC";

  return <select name="timezone" required defaultValue={saved} aria-describedby={description}>
    <option value="UTC">UTC</option>
    {saved !== "UTC" && !zones.includes(saved) && <option value={saved}>{saved.replaceAll("_", " ")}</option>}
    {Array.from(regions, ([region, options]) => <optgroup key={region} label={region}>
      {options.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
    </optgroup>)}
  </select>;
}
