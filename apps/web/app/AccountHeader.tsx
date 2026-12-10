import Link from "next/link";
import { SignOut } from "./SignOut";

export function AccountHeader({ signedIn, showProfile = signedIn }: { signedIn: boolean; showProfile?: boolean }) {
  return <header>
    <Link className="wordmark" href="/">7book</Link>
    {signedIn && <div className="account-links">
      {showProfile && <Link href="/profile">Profile</Link>}
      <SignOut />
    </div>}
  </header>;
}
