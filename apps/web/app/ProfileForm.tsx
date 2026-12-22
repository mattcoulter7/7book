import { completeProfile } from "./actions";

export function ProfileForm({ name, settings = false, status, returnPath }: {
  name: string; settings?: boolean; status?: string | string[]; returnPath?: string;
}) {
  return <form action={completeProfile}>
    {settings && <input type="hidden" name="settings" value="profile" />}
    {settings && returnPath && <input type="hidden" name="return" value={returnPath} />}
    <label>Display name<input name="displayName" required defaultValue={name} autoComplete="nickname" /></label>
    {status === "invalid" && <p role="alert">Enter a display name.</p>}
    {status === "saved" && <p role="status">Profile saved.</p>}
    <button className={`button ${settings ? "coral" : ""}`}>Save profile</button>
  </form>;
}
