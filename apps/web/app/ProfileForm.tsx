import { completeProfile } from "./actions";

export function ProfileForm({ name, settings = false, status }: {
  name: string; settings?: boolean; status?: string | string[];
}) {
  return <form action={completeProfile}>
    {settings && <input type="hidden" name="settings" value="profile" />}
    <label>Display name<input name="displayName" required defaultValue={name} autoComplete="nickname" /></label>
    {status === "invalid" && <p role="alert">Enter a display name.</p>}
    {status === "saved" && <p role="status">Profile saved.</p>}
    <button className="button">Save profile</button>
  </form>;
}
