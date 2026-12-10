import Link from "next/link";
import { SignOut } from "./SignOut";

export function AccountHeader({ signedIn, showProfile = signedIn }: { signedIn: boolean; showProfile?: boolean }) {
  return <header className={showProfile ? "site-header rail" : "site-header"}>
    <div className="identity"><Link className="wordmark" href="/">7book</Link>{showProfile && <span className="pill">Free beta</span>}</div>
    {showProfile && <nav aria-label="Account">
      <Link href="/">My books</Link>
      <Link href="/profile">Profile</Link>
      <a href="https://github.com/mattcoulter7/7book/issues" target="_blank" rel="noreferrer">Report an issue ↗</a>
    </nav>}
    {signedIn && <SignOut />}
  </header>;
}
