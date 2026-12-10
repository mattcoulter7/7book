import { completeProfile } from "./actions";
import { TimezoneSelect } from "./TimezoneSelect";

export function ProfileForm({ name, timezone, settings = false, status }: {
  name: string; timezone: string; settings?: boolean; status?: string | string[];
}) {
  return <form action={completeProfile}>
    {settings && <input type="hidden" name="settings" value="profile" />}
    <label>Display name<input name="displayName" required defaultValue={name} autoComplete="nickname" /></label>
    <label>Default timezone<TimezoneSelect value={timezone} description="timezone-help" /></label>
    <p id="timezone-help" className="field-help">New books use this timezone for photos without a camera offset.</p>
    {status === "invalid" && <p role="alert">Enter a display name and select a timezone.</p>}
    {status === "saved" && <p role="status">Profile saved.</p>}
    <button className="button">Save profile</button>
  </form>;
}
